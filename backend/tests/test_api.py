import httpx
import pytest

from app.config import settings
from app.models import ReviewFile, ReviewFinding
from app.routes import reviews as reviews_route
from app.services.github_client import (
    GitHubAuthError,
    GitHubNotFoundError,
    GitHubRateLimitError,
    InvalidGitHubUrlError,
    fetch_pull_request,
    parse_github_pr_url,
)

SAMPLE_DIFF = """diff --git a/app/auth.py b/app/auth.py
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/app/auth.py
@@ -0,0 +1,4 @@
+def login(expr):
+    db_password = "HardcodedProdPassword42!"
+    print("logging in")
+    return eval(expr)
"""

CLEAN_DIFF = """diff --git a/app/math_utils.py b/app/math_utils.py
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/app/math_utils.py
@@ -0,0 +1,2 @@
+def add(a: int, b: int) -> int:
+    return a + b
"""


def test_health_endpoint(client) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["service"] == settings.app_name


def test_create_list_get_delete_diff_review(client, db_session) -> None:
    create_resp = client.post(
        "/api/v1/reviews/diff",
        json={"title": "Auth Prototype_100%", "diff_text": SAMPLE_DIFF},
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["source_type"] == "diff"
    assert created["title"] == "Auth Prototype_100%"
    assert created["total_files"] == 1
    assert created["total_additions"] == 4
    assert created["total_deletions"] == 0
    assert created["critical_count"] == 2  # SCR004 + SEC001
    assert created["warning_count"] == 1   # HYG001
    assert created["risk_score"] == 58     # 25 + 25 + 8
    assert created["risk_rating"] == "Medium"
    assert len(created["files"]) == 1
    assert len(created["files"][0]["hunks"]) == 1
    assert len(created["findings"]) == 3
    assert all(f["file_id"] == created["files"][0]["id"] for f in created["findings"])

    # Create a second clean review (default title)
    clean_resp = client.post("/api/v1/reviews/diff", json={"diff_text": CLEAN_DIFF})
    assert clean_resp.status_code == 201
    clean = clean_resp.json()
    assert clean["title"] == "Pasted Unified Diff"
    assert clean["risk_score"] == 0

    # List newest first
    list_resp = client.get("/api/v1/reviews")
    assert list_resp.status_code == 200
    items = list_resp.json()
    assert [item["id"] for item in items] == [clean["id"], created["id"]]
    assert "raw_diff" not in items[0]

    # Filter by min_risk
    high_resp = client.get("/api/v1/reviews", params={"min_risk": 50})
    assert high_resp.status_code == 200
    assert [item["id"] for item in high_resp.json()] == [created["id"]]

    # Literal search escaping (% and _)
    search_resp = client.get("/api/v1/reviews", params={"search": "_100%"})
    assert search_resp.status_code == 200
    assert [item["id"] for item in search_resp.json()] == [created["id"]]

    miss_resp = client.get("/api/v1/reviews", params={"search": "nonexistent"})
    assert miss_resp.status_code == 200
    assert miss_resp.json() == []

    # Get detail
    detail_resp = client.get(f"/api/v1/reviews/{created['id']}")
    assert detail_resp.status_code == 200
    assert detail_resp.json()["id"] == created["id"]

    # Delete cascades child rows in SQLite
    del_resp = client.delete(f"/api/v1/reviews/{created['id']}")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "id": created["id"]}
    assert db_session.query(ReviewFile).filter_by(review_id=created["id"]).count() == 0
    assert db_session.query(ReviewFinding).filter_by(review_id=created["id"]).count() == 0

    assert client.get(f"/api/v1/reviews/{created['id']}").status_code == 404
    assert client.delete(f"/api/v1/reviews/{created['id']}").status_code == 404


def test_diff_validation_errors(client, monkeypatch) -> None:
    assert client.post("/api/v1/reviews/diff", json={"diff_text": "   "}).status_code == 422
    assert (
        client.post("/api/v1/reviews/diff", json={"diff_text": "hello world"}).status_code == 400
    )

    monkeypatch.setattr(settings, "max_diff_size_bytes", 20)
    assert client.post("/api/v1/reviews/diff", json={"diff_text": SAMPLE_DIFF}).status_code == 413


def test_github_review_endpoint_mocked(client, monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/acme/pulllint/contents/.pulllint.yml":
            return httpx.Response(404, json={"message": "Not Found"})
        assert request.url.path == "/repos/acme/pulllint/pulls/42"
        accept = request.headers.get("accept", "")
        if "v3.diff" in accept:
            return httpx.Response(200, text=SAMPLE_DIFF)
        return httpx.Response(
            200,
            json={
                "title": "Add quick login helper",
                "state": "open",
                "body": "Prototype authentication flow.",
                "html_url": "https://github.com/acme/pulllint/pull/42",
                "user": {"login": "octocat"},
                "base": {"ref": "main"},
                "head": {"ref": "feat/auth"},
            },
        )

    transport = httpx.MockTransport(handler)
    original_fetch = reviews_route.fetch_pull_request

    async def mocked_fetch(pr_url: str, **kwargs):
        return await original_fetch(pr_url, token="test-token", transport=transport, **kwargs)

    monkeypatch.setattr(reviews_route, "fetch_pull_request", mocked_fetch)

    resp = client.post(
        "/api/v1/reviews/github",
        json={"pr_url": "https://github.com/acme/pulllint/pull/42"},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["source_type"] == "github"
    assert data["title"] == "Add quick login helper"
    assert data["repo_owner"] == "acme"
    assert data["repo_name"] == "pulllint"
    assert data["pr_number"] == 42
    assert data["pr_author"] == "octocat"
    assert data["pr_base_branch"] == "main"
    assert data["pr_head_branch"] == "feat/auth"
    assert data["critical_count"] == 2
    assert data["warning_count"] == 1

    # Search matches GitHub repo metadata
    found = client.get("/api/v1/reviews", params={"search": "octocat"})
    assert found.status_code == 200
    assert len(found.json()) == 1


def test_github_review_error_mapping(client, monkeypatch) -> None:
    resp = client.post(
        "/api/v1/reviews/github",
        json={"pr_url": "https://gitlab.com/acme/repo/merge_requests/1"},
    )
    assert resp.status_code == 400

    async def raise_not_found(_url: str, **_kwargs):
        raise GitHubNotFoundError("PR not found")

    monkeypatch.setattr(reviews_route, "fetch_pull_request", raise_not_found)
    assert (
        client.post(
            "/api/v1/reviews/github",
            json={"pr_url": "https://github.com/acme/private/pull/9"},
        ).status_code
        == 404
    )

    async def raise_rate_limit(_url: str, **_kwargs):
        raise GitHubRateLimitError("Rate limited")

    monkeypatch.setattr(reviews_route, "fetch_pull_request", raise_rate_limit)
    assert (
        client.post(
            "/api/v1/reviews/github",
            json={"pr_url": "https://github.com/acme/repo/pull/9"},
        ).status_code
        == 429
    )


def test_parse_github_pr_url_variants() -> None:
    assert parse_github_pr_url("https://github.com/owner/repo/pull/123") == ("owner", "repo", 123)
    assert parse_github_pr_url("https://github.com/owner/repo/pull/123/files?diff=split") == (
        "owner",
        "repo",
        123,
    )
    for bad in [
        "http://github.com/owner/repo/pull/1",
        "https://github.com/owner/repo/issues/1",
        "https://example.com/owner/repo/pull/1",
        "https://github.com/../repo/pull/1",
        "https://github.com/owner/repo/pull/0",
    ]:
        with pytest.raises(InvalidGitHubUrlError):
            parse_github_pr_url(bad)


@pytest.mark.asyncio
async def test_fetch_pull_request_http_error_handling() -> None:
    url = "https://github.com/acme/repo/pull/7"

    with pytest.raises(GitHubNotFoundError):
        await fetch_pull_request(
            url,
            transport=httpx.MockTransport(lambda _r: httpx.Response(404, text="Not Found")),
        )

    with pytest.raises(GitHubAuthError):
        await fetch_pull_request(
            url,
            transport=httpx.MockTransport(lambda _r: httpx.Response(401, text="Bad credentials")),
        )

    with pytest.raises(GitHubRateLimitError):
        await fetch_pull_request(
            url,
            transport=httpx.MockTransport(
                lambda _r: httpx.Response(
                    403,
                    headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": "1700000000"},
                    text="API rate limit exceeded",
                )
            ),
        )

    with pytest.raises(GitHubAuthError):
        await fetch_pull_request(
            url,
            transport=httpx.MockTransport(lambda _r: httpx.Response(403, text="Forbidden")),
        )
