from dataclasses import dataclass
import re

import httpx

from app.config import settings

_GITHUB_PR_URL_RE = re.compile(
    r"^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/(\d+)"
    r"(?:/(?:files|commits|checks))?(?:/)?(?:[?#].*)?$"
)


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


def _build_headers(accept: str, token: str | None) -> dict[str, str]:
    headers = {
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "PullLint/1.0",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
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
        hint = (
            f" Rate limit resets at unix timestamp {reset_at}."
            if reset_at
            else ""
        )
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


async def fetch_pull_request(
    pr_url: str,
    *,
    token: str | None = None,
    api_base_url: str | None = None,
    timeout: float | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> GitHubPRData:
    """Fetch PR metadata and unified diff from the GitHub REST API."""
    owner, repo, pr_number = parse_github_pr_url(pr_url)
    effective_token = settings.github_token if token is None else token
    base_url = (api_base_url or settings.github_api_base_url).rstrip("/")
    effective_timeout = settings.github_timeout_seconds if timeout is None else timeout

    endpoint = f"{base_url}/repos/{owner}/{repo}/pulls/{pr_number}"

    try:
        async with httpx.AsyncClient(
            timeout=effective_timeout,
            follow_redirects=True,
            transport=transport,
        ) as client:
            meta_response = await client.get(
                endpoint,
                headers=_build_headers("application/vnd.github+json", effective_token),
            )
            _raise_for_github_status(meta_response, owner, repo, pr_number)

            diff_response = await client.get(
                endpoint,
                headers=_build_headers("application/vnd.github.v3.diff", effective_token),
            )
            _raise_for_github_status(diff_response, owner, repo, pr_number)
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

    if len(diff_response.content) > settings.max_diff_size_bytes:
        raise GitHubDiffTooLargeError(
            f"Pull request diff exceeds maximum allowed size of "
            f"{settings.max_diff_size_bytes // (1024 * 1024)} MB."
        )

    try:
        meta = meta_response.json()
    except ValueError as exc:
        raise GitHubUpstreamError(
            "GitHub API returned invalid JSON metadata for the pull request.",
            status_code=502,
        ) from exc

    user_obj = meta.get("user") or {}
    base_obj = meta.get("base") or {}
    head_obj = meta.get("head") or {}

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
        diff_text=diff_response.text,
    )
