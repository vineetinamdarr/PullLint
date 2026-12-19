from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json

import httpx
import pytest

from app.config import settings
from app.models import GitHubCacheEntry, ReviewJob
from app.routes import webhooks as webhooks_route
from app.services import jobs as jobs_service
from app.services.github_client import (
    clear_github_cache,
    fetch_pull_request,
)

SAMPLE_DIFF = """diff --git a/app/service.py b/app/service.py
new file mode 100644
--- /dev/null
+++ b/app/service.py
@@ -0,0 +1,2 @@
+def run(x):
+    return eval(x)
"""


def _sign_webhook(secret: str, raw_body: bytes) -> str:
    return "sha256=" + hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()


@pytest.mark.asyncio
async def test_github_etag_ttl_and_db_backed_cache(db_session) -> None:
    clear_github_cache()
    calls: list[tuple[str, str | None]] = []

    meta_payload = {
        "title": "Cached PR",
        "state": "open",
        "html_url": "https://github.com/acme/cache/pull/10",
        "user": {"login": "alice"},
        "base": {"ref": "main", "sha": "base1"},
        "head": {"ref": "feat", "sha": "head1"},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/contents/.pulllint.yml"):
            return httpx.Response(404)
        accept = request.headers.get("accept", "")
        if_none_match = request.headers.get("if-none-match")
        kind = "diff" if "v3.diff" in accept else "meta"
        calls.append((kind, if_none_match))
        if kind == "meta":
            if if_none_match == '"etag-meta-1"':
                return httpx.Response(304, headers={"ETag": '"etag-meta-1"'})
            return httpx.Response(200, headers={"ETag": '"etag-meta-1"'}, json=meta_payload)
        if if_none_match == '"etag-diff-1"':
            return httpx.Response(304, headers={"ETag": '"etag-diff-1"'})
        return httpx.Response(200, headers={"ETag": '"etag-diff-1"'}, text=SAMPLE_DIFF)

    transport = httpx.MockTransport(handler)
    url = "https://github.com/acme/cache/pull/10"

    # 1. Cold fetch populates memory + DB cache
    first = await fetch_pull_request(url, transport=transport, cache_db=db_session, cache_ttl_seconds=300)
    assert first.cache_hit is False
    assert first.title == "Cached PR"
    assert calls == [("meta", None), ("diff", None)]
    assert db_session.query(GitHubCacheEntry).count() == 2

    # 2. Second fetch inside TTL hits memory cache (0 HTTP calls)
    calls.clear()
    second = await fetch_pull_request(url, transport=transport, cache_db=db_session, cache_ttl_seconds=300)
    assert second.cache_hit is True
    assert calls == []

    # 3. Clearing memory cache falls back to DB cache cleanly (0 HTTP calls)
    clear_github_cache()
    third = await fetch_pull_request(url, transport=transport, cache_db=db_session, cache_ttl_seconds=300)
    assert third.cache_hit is True
    assert calls == []

    # 4. Stale cache sends If-None-Match and accepts 304 Not Modified
    stale_time = datetime.now(timezone.utc) - timedelta(hours=1)
    for row in db_session.query(GitHubCacheEntry).all():
        row.fetched_at = stale_time
    db_session.commit()
    clear_github_cache()

    fourth = await fetch_pull_request(url, transport=transport, cache_db=db_session, cache_ttl_seconds=60)
    assert fourth.cache_hit is True
    assert fourth.diff_text == SAMPLE_DIFF
    assert calls == [("meta", '"etag-meta-1"'), ("diff", '"etag-diff-1"')]
    clear_github_cache()


@pytest.mark.asyncio
async def test_github_paginated_files_fallback_on_406() -> None:
    clear_github_cache()
    seen_pages: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/contents/.pulllint.yml"):
            return httpx.Response(404)
        if request.url.path == "/repos/acme/big/pulls/99/files":
            page = request.url.params.get("page")
            seen_pages.append(str(page))
            if page == "1":
                return httpx.Response(
                    200,
                    headers={
                        "Link": '<https://api.github.com/repos/acme/big/pulls/99/files?per_page=100&page=2>; rel="next"'
                    },
                    json=[
                        {
                            "filename": "a.py",
                            "status": "added",
                            "patch": "@@ -0,0 +1,1 @@\n+x = 1",
                        }
                    ],
                )
            return httpx.Response(
                200,
                json=[
                    {
                        "filename": "b_new.py",
                        "previous_filename": "b_old.py",
                        "status": "renamed",
                        "patch": "@@ -1 +1 @@\n-old = 1\n+new = eval(y)",
                    }
                ],
            )
        accept = request.headers.get("accept", "")
        if "v3.diff" in accept:
            return httpx.Response(406, text="Diff too large")
        return httpx.Response(
            200,
            json={
                "title": "Large PR",
                "state": "open",
                "html_url": "https://github.com/acme/big/pull/99",
                "user": {"login": "bob"},
                "base": {"ref": "main"},
                "head": {"ref": "feat/big"},
            },
        )

    pr_data = await fetch_pull_request(
        "https://github.com/acme/big/pull/99",
        transport=httpx.MockTransport(handler),
    )
    assert pr_data.used_paginated_files is True
    assert seen_pages == ["1", "2"]
    assert "diff --git a/a.py b/a.py" in pr_data.diff_text
    assert "rename from b_old.py" in pr_data.diff_text
    assert "eval(y)" in pr_data.diff_text
    clear_github_cache()


def test_review_jobs_lifecycle_sse_and_failure(client) -> None:
    # Missing inputs -> 400
    assert client.post("/api/v1/reviews/jobs", json={}).status_code == 400

    # Valid raw-diff job completes cleanly via BackgroundTasks
    enqueue_resp = client.post(
        "/api/v1/reviews/jobs",
        json={"title": "Async Diff Job", "diff_text": SAMPLE_DIFF},
    )
    assert enqueue_resp.status_code == 202
    job_id = enqueue_resp.json()["id"]

    status_resp = client.get(f"/api/v1/reviews/jobs/{job_id}")
    assert status_resp.status_code == 200
    job_data = status_resp.json()
    assert job_data["status"] == "completed"
    assert job_data["progress"] == 100
    assert job_data["stage"] == "completed"
    assert job_data["review_id"] is not None

    # SSE stream emits completed event with JSON payload and closes cleanly
    stream_resp = client.get(f"/api/v1/reviews/jobs/{job_id}/stream")
    assert stream_resp.status_code == 200
    assert "text/event-stream" in stream_resp.headers["content-type"]
    assert "event: completed" in stream_resp.text
    data_line = next(line for line in stream_resp.text.splitlines() if line.startswith("data: "))
    event_payload = json.loads(data_line[len("data: ") :])
    assert event_payload["id"] == job_id
    assert event_payload["review_id"] == job_data["review_id"]

    # Invalid diff transitions job to failed without crashing
    bad_job_resp = client.post(
        "/api/v1/reviews/jobs",
        json={"title": "Broken Diff", "diff_text": "not a unified diff"},
    )
    assert bad_job_resp.status_code == 202
    bad_id = bad_job_resp.json()["id"]
    bad_status = client.get(f"/api/v1/reviews/jobs/{bad_id}").json()
    assert bad_status["status"] == "failed"
    assert "No valid unified diff" in bad_status["error_message"]

    assert client.get("/api/v1/reviews/jobs/does-not-exist").status_code == 404
    assert client.get("/api/v1/reviews/jobs/does-not-exist/stream").status_code == 404


def test_github_webhook_hmac_idempotency_and_events(client, db_session, monkeypatch) -> None:
    secret = "whsec_test_secret_123"
    payload = {
        "action": "opened",
        "sender": {"login": "octocat"},
        "pull_request": {
            "title": "Webhook PR",
            "html_url": "https://github.com/acme/hook/pull/5",
        },
    }
    raw_body = json.dumps(payload).encode("utf-8")

    # 1. Secret not configured -> 503
    monkeypatch.setattr(settings, "github_webhook_secret", None)
    assert (
        client.post(
            "/api/v1/webhooks/github",
            content=raw_body,
            headers={"Content-Type": "application/json", "X-GitHub-Event": "pull_request"},
        ).status_code
        == 503
    )

    monkeypatch.setattr(settings, "github_webhook_secret", secret)

    # 2. Invalid signature -> 401
    assert (
        client.post(
            "/api/v1/webhooks/github",
            content=raw_body,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "pull_request",
                "X-Hub-Signature-256": "sha256=deadbeef",
            },
        ).status_code
        == 401
    )

    sig = _sign_webhook(secret, raw_body)

    # 3. Ping event -> 200 pong
    ping_resp = client.post(
        "/api/v1/webhooks/github",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "ping",
            "X-GitHub-Delivery": "deliv-ping",
            "X-Hub-Signature-256": sig,
        },
    )
    assert ping_resp.status_code == 200
    assert ping_resp.json()["status"] == "pong"

    # 4. Unsupported PR action -> 202 ignored
    closed_body = json.dumps({**payload, "action": "closed"}).encode("utf-8")
    ignored_resp = client.post(
        "/api/v1/webhooks/github",
        content=closed_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-GitHub-Delivery": "deliv-closed",
            "X-Hub-Signature-256": _sign_webhook(secret, closed_body),
        },
    )
    assert ignored_resp.status_code == 202
    assert ignored_resp.json()["status"] == "ignored"

    # 5. Valid pull_request opened enqueues job (mock fetch_pull_request on jobs_service)
    async def noop_job_exec(job_id: str, _session_factory=None) -> None:
        assert job_id

    monkeypatch.setattr(webhooks_route, "execute_review_job_async", noop_job_exec)

    ok_resp = client.post(
        "/api/v1/webhooks/github",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-GitHub-Delivery": "deliv-100",
            "X-Hub-Signature-256": sig,
        },
    )
    assert ok_resp.status_code == 202
    first_job_id = ok_resp.json()["job_id"]
    assert ok_resp.json()["status"] == "accepted"
    assert db_session.query(ReviewJob).count() == 1

    # 6. Duplicate X-GitHub-Delivery is idempotent -> 200 duplicate, no new job
    dup_resp = client.post(
        "/api/v1/webhooks/github",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "pull_request",
            "X-GitHub-Delivery": "deliv-100",
            "X-Hub-Signature-256": sig,
        },
    )
    assert dup_resp.status_code == 200
    assert dup_resp.json()["status"] == "duplicate"
    assert dup_resp.json()["job_id"] == first_job_id
    assert db_session.query(ReviewJob).count() == 1

    # Keep reference tidy
    assert jobs_service.execute_review_job_async is not None


def test_api_key_auth_toggle_and_audit_trail(client, monkeypatch) -> None:
    # Auth enabled without API_KEY -> 500
    monkeypatch.setattr(settings, "require_auth", True)
    monkeypatch.setattr(settings, "api_key", None)
    assert client.get("/health").status_code == 200
    assert client.get("/api/v1/reviews").status_code == 500

    # Auth enabled with API_KEY
    monkeypatch.setattr(settings, "api_key", "pl_test_key_99")
    assert client.get("/health").status_code == 200
    assert client.get("/api/v1/reviews").status_code == 401
    assert (
        client.get("/api/v1/reviews", headers={"X-PullLint-Key": "wrong"}).status_code == 401
    )

    auth_headers = {"X-PullLint-Key": "pl_test_key_99"}
    created = client.post(
        "/api/v1/reviews/diff",
        headers=auth_headers,
        json={"title": "Audited Diff", "diff_text": SAMPLE_DIFF},
    )
    assert created.status_code == 201
    review = created.json()
    finding_id = review["findings"][0]["id"]

    sup = client.patch(
        f"/api/v1/findings/{finding_id}/suppress",
        headers=auth_headers,
        json={"is_suppressed": True, "suppression_reason": "Reviewed"},
    )
    assert sup.status_code == 200

    deleted = client.delete(f"/api/v1/reviews/{review['id']}", headers=auth_headers)
    assert deleted.status_code == 200

    audit_resp = client.get("/api/v1/audit", headers=auth_headers)
    assert audit_resp.status_code == 200
    actions = [entry["action"] for entry in audit_resp.json()]
    assert "review.created" in actions
    assert "finding.suppressed" in actions
    assert "review.deleted" in actions
    assert all(entry["actor"] == "api-key" for entry in audit_resp.json())
