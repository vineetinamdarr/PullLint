import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import re
import threading
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.models import GitHubCacheEntry

_GITHUB_PR_URL_RE = re.compile(
    r"^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/(\d+)"
    r"(?:/(?:files|commits|checks))?(?:/)?(?:[?#].*)?$"
)
_NEXT_LINK_RE = re.compile(r'<([^>]+)>;\s*rel="next"')
_MAX_FILE_PAGES = 30
_LARGE_PR_FILES_THRESHOLD = 300


class GitHubClientError(Exception):
    """Base error mapped to a clean HTTP response by route handlers."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class InvalidGitHubUrlError(GitHubClientError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=400)


class GitHubNotFoundError(GitHubClientError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=404)


class GitHubRateLimitError(GitHubClientError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=429)


class GitHubAuthError(GitHubClientError):
    def __init__(self, message: str, status_code: int = 403) -> None:
        super().__init__(message, status_code=status_code)


class GitHubDiffTooLargeError(GitHubClientError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=413)


class GitHubUpstreamError(GitHubClientError):
    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message, status_code=status_code)


@dataclass
class GitHubPRData:
    owner: str
    repo: str
    pr_number: int
    title: str
    author: str | None
    state: str | None
    base_branch: str | None
    head_branch: str | None
    body: str | None
    html_url: str
    diff_text: str
    policy_yaml: str | None = None
    cache_hit: bool = False
    used_paginated_files: bool = False


@dataclass
class _CachedResponse:
    etag: str | None
    body_text: str
    content_type: str | None
    fetched_at: datetime


_cache_lock = threading.Lock()
_memory_cache: dict[str, _CachedResponse] = {}


def clear_github_cache() -> None:
    """Clear the in-memory GitHub response cache (useful for tests or manual resets)."""
    with _cache_lock:
        _memory_cache.clear()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _read_cache(cache_key: str, cache_db: Session | None) -> _CachedResponse | None:
    with _cache_lock:
        cached = _memory_cache.get(cache_key)
    if cached is not None:
        return cached

    if cache_db is None:
        return None

    row = (
        cache_db.query(GitHubCacheEntry)
        .filter(GitHubCacheEntry.cache_key == cache_key)
        .first()
    )
    if row is None:
        return None

    entry = _CachedResponse(
        etag=row.etag,
        body_text=row.body_text,
        content_type=row.content_type,
        fetched_at=_as_utc(row.fetched_at),
    )
    with _cache_lock:
        _memory_cache[cache_key] = entry
    return entry


def _write_cache(cache_key: str, entry: _CachedResponse, cache_db: Session | None) -> None:
    with _cache_lock:
        _memory_cache[cache_key] = entry

    if cache_db is None:
        return

    row = (
        cache_db.query(GitHubCacheEntry)
        .filter(GitHubCacheEntry.cache_key == cache_key)
        .first()
    )
    if row is None:
        row = GitHubCacheEntry(
            cache_key=cache_key,
            etag=entry.etag,
            body_text=entry.body_text,
            content_type=entry.content_type,
            fetched_at=entry.fetched_at,
        )
        cache_db.add(row)
    else:
        row.etag = entry.etag
        row.body_text = entry.body_text
        row.content_type = entry.content_type
        row.fetched_at = entry.fetched_at
    cache_db.commit()


def parse_github_pr_url(pr_url: str) -> tuple[str, str, int]:
    """Validate and extract (owner, repo, pr_number) from a GitHub PR URL."""
    cleaned = pr_url.strip()
    match = _GITHUB_PR_URL_RE.match(cleaned)
    if not match:
        raise InvalidGitHubUrlError(
            "Invalid GitHub Pull Request URL. Expected format: "
            "https://github.com/<owner>/<repo>/pull/<number>"
        )

    owner, repo, number_str = match.group(1), match.group(2), match.group(3)
    if owner in {".", ".."} or repo in {".", ".."}:
        raise InvalidGitHubUrlError("Invalid repository owner or name in GitHub URL.")

    pr_number = int(number_str)
    if pr_number <= 0:
        raise InvalidGitHubUrlError("Pull request number must be a positive integer.")

    return owner, repo, pr_number


def _build_headers(accept: str, token: str | None, etag: str | None = None) -> dict[str, str]:
    headers = {
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "PullLint/1.1",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if etag:
        headers["If-None-Match"] = etag
    return headers


def _raise_for_github_status(response: httpx.Response, owner: str, repo: str, pr_number: int) -> None:
    status = response.status_code
    if 200 <= status < 300:
        return

    body_lower = response.text.lower()
    remaining = response.headers.get("x-ratelimit-remaining")
    reset_at = response.headers.get("x-ratelimit-reset")

    if status == 404:
        raise GitHubNotFoundError(
            f"Pull request {owner}/{repo}#{pr_number} was not found. "
            "If the repository is private, configure GITHUB_TOKEN on the server."
        )

    if status == 401:
        raise GitHubAuthError(
            "GitHub authentication failed. Verify that GITHUB_TOKEN is valid and not expired.",
            status_code=401,
        )

    if status == 429 or (status == 403 and (remaining == "0" or "rate limit" in body_lower)):
        hint = f" Rate limit resets at unix timestamp {reset_at}." if reset_at else ""
        raise GitHubRateLimitError(
            "GitHub API rate limit exceeded. Configure GITHUB_TOKEN for higher limits "
            f"or try again later.{hint}"
        )

    if status == 403:
        raise GitHubAuthError(
            f"Access denied to {owner}/{repo}#{pr_number}. "
            "The repository may be private or require additional token permissions.",
            status_code=403,
        )

    if status == 406:
        raise GitHubUpstreamError(
            f"GitHub rejected the diff request for {owner}/{repo}#{pr_number} "
            "(the PR diff may exceed GitHub's size limit).",
            status_code=422,
        )

    raise GitHubUpstreamError(
        f"GitHub API returned unexpected HTTP {status} for {owner}/{repo}#{pr_number}.",
        status_code=502,
    )


def _synthesize_diff_from_files(files: list[dict[str, Any]]) -> str:
    """Reconstruct a unified git diff from paginated /pulls/{n}/files payloads."""
    chunks: list[str] = []
    for item in files:
        filename = item.get("filename")
        if not isinstance(filename, str) or not filename:
            continue
        status = str(item.get("status") or "modified").lower()
        previous = item.get("previous_filename") or filename
        patch = item.get("patch")

        chunks.append(f"diff --git a/{previous} b/{filename}")
        if status == "added":
            chunks.append("new file mode 100644")
            chunks.append("--- /dev/null")
            chunks.append(f"+++ b/{filename}")
        elif status == "removed":
            chunks.append("deleted file mode 100644")
            chunks.append(f"--- a/{previous}")
            chunks.append("+++ /dev/null")
        elif status == "renamed":
            chunks.append(f"rename from {previous}")
            chunks.append(f"rename to {filename}")
            chunks.append(f"--- a/{previous}")
            chunks.append(f"+++ b/{filename}")
        else:
            chunks.append(f"--- a/{previous}")
            chunks.append(f"+++ b/{filename}")

        if isinstance(patch, str) and patch:
            chunks.append(patch.rstrip("\n"))
        else:
            chunks.append(f"Binary files a/{previous} and b/{filename} differ")

    return ("\n".join(chunks) + "\n") if chunks else ""


async def _fetch_paginated_pr_files(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    owner: str,
    repo: str,
    pr_number: int,
    token: str | None,
) -> list[dict[str, Any]]:
    """Fetch all pages of PR file patches (up to _MAX_FILE_PAGES * 100 files)."""
    all_files: list[dict[str, Any]] = []
    next_url: str | None = f"{base_url}/repos/{owner}/{repo}/pulls/{pr_number}/files?per_page=100&page=1"
    pages_fetched = 0

    while next_url and pages_fetched < _MAX_FILE_PAGES:
        pages_fetched += 1
        response = await client.get(
            next_url,
            headers=_build_headers("application/vnd.github+json", token),
        )
        _raise_for_github_status(response, owner, repo, pr_number)
        page_items = response.json()
        if not isinstance(page_items, list) or not page_items:
            break
        all_files.extend(item for item in page_items if isinstance(item, dict))

        link_header = response.headers.get("link", "")
        next_match = _NEXT_LINK_RE.search(link_header)
        if next_match:
            next_url = next_match.group(1)
        elif len(page_items) == 100:
            next_url = (
                f"{base_url}/repos/{owner}/{repo}/pulls/{pr_number}/files"
                f"?per_page=100&page={pages_fetched + 1}"
            )
        else:
            next_url = None

    return all_files


async def _cached_get(
    client: httpx.AsyncClient,
    *,
    cache_key: str,
    url: str,
    accept: str,
    token: str | None,
    owner: str,
    repo: str,
    pr_number: int,
    cache_db: Session | None,
    ttl_seconds: int,
    force_refresh: bool,
    allow_406_fallback: bool = False,
) -> tuple[str | None, bool, int]:
    """Perform a TTL + ETag conditional GET.

    Returns (body_text_or_None_on_406, from_cache, http_status).
    """
    cached = _read_cache(cache_key, cache_db)
    now = _utcnow()

    if cached is not None and not force_refresh and ttl_seconds > 0:
        age = (now - _as_utc(cached.fetched_at)).total_seconds()
        if age < ttl_seconds:
            return cached.body_text, True, 200

    conditional_etag = cached.etag if cached is not None else None
    response = await client.get(
        url,
        headers=_build_headers(accept, token, etag=conditional_etag),
    )

    if response.status_code == 304 and cached is not None:
        refreshed = _CachedResponse(
            etag=response.headers.get("etag") or cached.etag,
            body_text=cached.body_text,
            content_type=cached.content_type,
            fetched_at=now,
        )
        _write_cache(cache_key, refreshed, cache_db)
        return cached.body_text, True, 304

    if allow_406_fallback and response.status_code in {406, 422}:
        return None, False, response.status_code

    _raise_for_github_status(response, owner, repo, pr_number)

    entry = _CachedResponse(
        etag=response.headers.get("etag"),
        body_text=response.text,
        content_type=response.headers.get("content-type"),
        fetched_at=now,
    )
    _write_cache(cache_key, entry, cache_db)
    return response.text, False, response.status_code


async def fetch_pull_request(
    pr_url: str,
    *,
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    cache_db: Session | None = None,
    cache_ttl_seconds: int | None = None,
    force_refresh: bool = False,
) -> GitHubPRData:
    """Fetch PR metadata and unified diff (with ETag cache & paginated fallback)."""
    owner, repo, pr_number = parse_github_pr_url(pr_url)
    effective_token = settings.github_token if token is None else token
    base_url = (api_base_url or settings.github_api_base_url).rstrip("/")
    effective_timeout = settings.github_timeout_seconds if timeout is None else timeout
    effective_ttl = (
        settings.github_cache_ttl_seconds if cache_ttl_seconds is None else cache_ttl_seconds
    )

    endpoint = f"{base_url}/repos/{owner}/{repo}/pulls/{pr_number}"
    meta_cache_key = f"meta:{base_url}:{owner}/{repo}#{pr_number}"
    diff_cache_key = f"diff:{base_url}:{owner}/{repo}#{pr_number}"
    used_paginated_files = False

    try:
        async with httpx.AsyncClient(
            timeout=effective_timeout,
            follow_redirects=True,
            transport=transport,
        ) as client:
            meta_text, meta_cached, _meta_status = await _cached_get(
                client,
                cache_key=meta_cache_key,
                url=endpoint,
                accept="application/vnd.github+json",
                token=effective_token,
                owner=owner,
                repo=repo,
                pr_number=pr_number,
                cache_db=cache_db,
                ttl_seconds=effective_ttl,
                force_refresh=force_refresh,
            )
            assert meta_text is not None

            try:
                meta = json.loads(meta_text)
            except ValueError as exc:
                raise GitHubUpstreamError(
                    "GitHub API returned invalid JSON metadata for the pull request.",
                    status_code=502,
                ) from exc

            changed_files = meta.get("changed_files")
            if isinstance(changed_files, int) and changed_files > _LARGE_PR_FILES_THRESHOLD:
                page_files = await _fetch_paginated_pr_files(
                    client,
                    base_url=base_url,
                    owner=owner,
                    repo=repo,
                    pr_number=pr_number,
                    token=effective_token,
                )
                diff_text = _synthesize_diff_from_files(page_files)
                diff_cached = False
                used_paginated_files = True
            else:
                fetched_diff, diff_cached, diff_status = await _cached_get(
                    client,
                    cache_key=diff_cache_key,
                    url=endpoint,
                    accept="application/vnd.github.v3.diff",
                    token=effective_token,
                    owner=owner,
                    repo=repo,
                    pr_number=pr_number,
                    cache_db=cache_db,
                    ttl_seconds=effective_ttl,
                    force_refresh=force_refresh,
                    allow_406_fallback=True,
                )
                if fetched_diff is None and diff_status in {406, 422}:
                    page_files = await _fetch_paginated_pr_files(
                        client,
                        base_url=base_url,
                        owner=owner,
                        repo=repo,
                        pr_number=pr_number,
                        token=effective_token,
                    )
                    diff_text = _synthesize_diff_from_files(page_files)
                    used_paginated_files = True
                else:
                    assert fetched_diff is not None
                    diff_text = fetched_diff
    except httpx.TimeoutException as exc:
        raise GitHubUpstreamError(
            f"Timed out while contacting GitHub API for {owner}/{repo}#{pr_number}.",
            status_code=504,
        ) from exc
    except httpx.RequestError as exc:
        raise GitHubUpstreamError(
            f"Network error while contacting GitHub API: {exc}",
            status_code=502,
        ) from exc

    if len(diff_text.encode("utf-8")) > settings.max_diff_size_bytes:
        raise GitHubDiffTooLargeError(
            f"Pull request diff exceeds maximum allowed size of "
            f"{settings.max_diff_size_bytes // (1024 * 1024)} MB."
        )

    user_obj = meta.get("user") or {}
    base_obj = meta.get("base") or {}
    head_obj = meta.get("head") or {}

    policy_yaml = await _try_fetch_policy_file(
        owner=owner,
        repo=repo,
        ref=base_obj.get("sha") or base_obj.get("ref"),
        token=effective_token,
        base_url=base_url,
        timeout=effective_timeout,
        transport=transport,
    )

    return GitHubPRData(
        owner=owner,
        repo=repo,
        pr_number=pr_number,
        title=meta.get("title") or f"{owner}/{repo} PR #{pr_number}",
        author=user_obj.get("login"),
        state=meta.get("state"),
        base_branch=base_obj.get("ref"),
        head_branch=head_obj.get("ref"),
        body=meta.get("body"),
        html_url=meta.get("html_url") or f"https://github.com/{owner}/{repo}/pull/{pr_number}",
        diff_text=diff_text,
        policy_yaml=policy_yaml,
        cache_hit=meta_cached and diff_cached,
        used_paginated_files=used_paginated_files,
    )


async def _try_fetch_policy_file(
    *,
    owner: str,
    repo: str,
    ref: str | None,
    token: str | None,
    base_url: str,
    timeout: float,
    transport: httpx.AsyncBaseTransport | None,
) -> str | None:
    """Attempt to load .pulllint.yml from the PR base ref; return None if absent."""
    endpoint = f"{base_url}/repos/{owner}/{repo}/contents/.pulllint.yml"
    params = {"ref": ref} if ref else None
    try:
        async with httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=True,
            transport=transport,
        ) as client:
            response = await client.get(
                endpoint,
                params=params,
                headers=_build_headers("application/vnd.github.raw+json", token),
            )
    except httpx.HTTPError:
        return None

    if response.status_code != 200:
        return None

    content_type = response.headers.get("content-type", "").lower()
    if "application/json" in content_type:
        try:
            payload = response.json()
        except ValueError:
            return None
        encoded = payload.get("content")
        if isinstance(encoded, str) and payload.get("encoding") == "base64":
            try:
                return base64.b64decode(encoded).decode("utf-8")
            except (ValueError, UnicodeDecodeError):
                return None
        return None

    text = response.text
    return text if text.strip() else None
