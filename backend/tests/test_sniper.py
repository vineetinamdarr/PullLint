from datetime import datetime, timedelta, timezone

from cryptography.fernet import Fernet
import httpx
import pytest

from app.config import settings
from app.models import PullLintReview, TrackedIssue, Watchlist
from app.routes import sniper as sniper_route
from app.routes.auth import create_access_token, upsert_github_user
from app.routes.sniper import (
    _truncate_file_tree,
    clear_sniper_cache,
    compute_gsoc_score,
    compute_maintainer_responsiveness,
    evaluate_noise_flags,
    fetch_repo_sniper_bundle,
    generate_gemini_briefing,
    is_claim_comment,
)


@pytest.fixture()
def sniper_env(monkeypatch):
    clear_sniper_cache()
    fernet_key = Fernet.generate_key().decode("utf-8")
    monkeypatch.setattr(settings, "jwt_secret", "sniper-test-jwt-secret-key-with-entropy-987654")
    monkeypatch.setattr(settings, "token_encryption_key", fernet_key)
    monkeypatch.setattr(settings, "sniper_cache_ttl_seconds", 1200)
    monkeypatch.setattr(settings, "gemini_api_key", None)
    yield
    clear_sniper_cache()


def _make_user_headers(db_session, *, github_id: int, username: str, gh_token: str = "gho_user_token"):
    user = upsert_github_user(
        db_session,
        github_id=github_id,
        username=username,
        avatar_url=f"https://avatars.githubusercontent.com/u/{github_id}",
        access_token=gh_token,
    )
    db_session.commit()
    db_session.refresh(user)
    return user, {"Authorization": f"Bearer {create_access_token(user)}"}


def test_user_scoped_reviews_history_crud_and_isolation(client, db_session, sniper_env, monkeypatch) -> None:
    alice, alice_hdrs = _make_user_headers(db_session, github_id=10, username="alice")
    bob, bob_hdrs = _make_user_headers(db_session, github_id=20, username="bob")

    # Unauthenticated -> 401
    assert client.get("/api/reviews").status_code == 401
    assert client.post("/api/reviews", json={"pr_url_or_diff_hash": "h", "title": "t"}).status_code == 401
    assert client.get("/api/reviews/1").status_code == 401
    assert client.delete("/api/reviews/1").status_code == 401

    # Alice saves a review (attempts to spoof user_id=bob.id -> ignored)
    create_1 = client.post(
        "/api/reviews",
        headers=alice_hdrs,
        json={
            "user_id": bob.id,
            "pr_url_or_diff_hash": "https://github.com/acme/api/pull/1",
            "title": "Auth Fix_100%",
            "summary": "Critical finding fixed",
            "review_output": {"risk_score": 25, "findings": []},
        },
    )
    assert create_1.status_code == 201
    r1 = create_1.json()
    assert r1["user_id"] == alice.id

    # Duplicate POST for Alice deduplicates and returns 200 with existing row
    dup_1 = client.post(
        "/api/reviews",
        headers=alice_hdrs,
        json={
            "pr_url_or_diff_hash": "https://github.com/acme/api/pull/1",
            "title": "Ignored Duplicate Title",
            "review_output": {"risk_score": 99},
        },
    )
    assert dup_1.status_code == 200
    assert dup_1.json()["id"] == r1["id"]
    assert dup_1.json()["title"] == "Auth Fix_100%"

    # Alice saves a second review
    create_2 = client.post(
        "/api/reviews",
        headers=alice_hdrs,
        json={
            "pr_url_or_diff_hash": "sha256:diff-2",
            "title": "Docs Cleanup",
            "summary": "Low risk",
            "review_output": {"risk_score": 0},
        },
    )
    assert create_2.status_code == 201
    r2 = create_2.json()

    # Bob saves the SAME hash -> independent row with 201
    bob_create = client.post(
        "/api/reviews",
        headers=bob_hdrs,
        json={
            "pr_url_or_diff_hash": "https://github.com/acme/api/pull/1",
            "title": "Bob Copy",
            "review_output": {"risk_score": 10},
        },
    )
    assert bob_create.status_code == 201
    rb = bob_create.json()
    assert rb["user_id"] == bob.id
    assert rb["id"] != r1["id"]

    # List isolation, ordering, search escaping (% and _), pagination
    alice_list = client.get("/api/reviews", headers=alice_hdrs).json()
    assert [row["id"] for row in alice_list] == [r2["id"], r1["id"]]

    alice_page = client.get("/api/reviews", headers=alice_hdrs, params={"limit": 1, "offset": 1}).json()
    assert [row["id"] for row in alice_page] == [r1["id"]]

    alice_search = client.get("/api/reviews", headers=alice_hdrs, params={"q": "_100%"}).json()
    assert [row["id"] for row in alice_search] == [r1["id"]]

    bob_list = client.get("/api/reviews", headers=bob_hdrs).json()
    assert [row["id"] for row in bob_list] == [rb["id"]]

    # Cross-user GET / DELETE strictly return 404
    assert client.get(f"/api/reviews/{rb['id']}", headers=alice_hdrs).status_code == 404
    assert client.delete(f"/api/reviews/{rb['id']}", headers=alice_hdrs).status_code == 404
    assert client.get(f"/api/reviews/{r1['id']}", headers=bob_hdrs).status_code == 404
    assert client.delete(f"/api/reviews/{r1['id']}", headers=bob_hdrs).status_code == 404

    # Oversized review_output -> 413
    monkeypatch.setattr(settings, "max_claim_item_bytes", 64)
    assert (
        client.post(
            "/api/reviews",
            headers=alice_hdrs,
            json={"pr_url_or_diff_hash": "big", "title": "Big", "review_output": {"x": "a" * 100}},
        ).status_code
        == 413
    )

    # Alice can delete her own review
    del_resp = client.delete(f"/api/reviews/{r1['id']}", headers=alice_hdrs)
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "id": r1["id"]}
    assert db_session.query(PullLintReview).filter_by(user_id=bob.id).count() == 1

    # Existing POST /api/reviews/claim still works seamlessly
    claim_resp = client.post(
        "/api/reviews/claim",
        headers=alice_hdrs,
        json=[{"pr_url_or_diff_hash": "sha256:claimed-1", "title": "Claimed", "review_output": {}}],
    )
    assert claim_resp.status_code == 200
    assert len(claim_resp.json()) == 1
    assert claim_resp.json()[0]["user_id"] == alice.id


def test_watchlist_crud_validation_and_isolation(client, db_session, sniper_env) -> None:
    alice, alice_hdrs = _make_user_headers(db_session, github_id=30, username="alice")
    _bob, bob_hdrs = _make_user_headers(db_session, github_id=40, username="bob")

    assert client.get("/api/watchlists").status_code == 401
    assert client.post("/api/watchlists", json={"repo_full_name": "a/b"}).status_code == 401

    # Invalid repo_full_name rejected
    for bad in ["", "onlyowner", "a/b/c", "../repo", "owner/..", "https://github.com/a/b"]:
        resp = client.post("/api/watchlists", headers=alice_hdrs, json={"repo_full_name": bad})
        assert resp.status_code == 422, f"Expected 422 for {bad!r}"

    # Create normalizes case and deduplicates labels
    created = client.post(
        "/api/watchlists",
        headers=alice_hdrs,
        json={"repo_full_name": " FastAPI/FastAPI/ ", "labels": ["good first issue", "Good First Issue", "bug"]},
    )
    assert created.status_code == 201
    wl = created.json()
    assert wl["user_id"] == alice.id
    assert wl["repo_full_name"] == "fastapi/fastapi"
    assert wl["labels"] == ["good first issue", "bug"]

    # Duplicate per user returns 200 with existing row
    dup = client.post(
        "/api/watchlists",
        headers=alice_hdrs,
        json={"repo_full_name": "fastapi/fastapi"},
    )
    assert dup.status_code == 200
    assert dup.json()["id"] == wl["id"]

    # Bob cannot see or delete Alice's watchlist
    assert client.get("/api/watchlists", headers=bob_hdrs).json() == []
    assert client.delete(f"/api/watchlists/{wl['id']}", headers=bob_hdrs).status_code == 404

    # Bob cannot filter Sniper issues by Alice's watchlist or track into it
    assert (
        client.get("/api/sniper/issues", headers=bob_hdrs, params={"watchlist_id": wl["id"]}).status_code
        == 404
    )
    assert (
        client.post(
            "/api/sniper/issues/track",
            headers=bob_hdrs,
            json={
                "watchlist_id": wl["id"],
                "issue_url": "https://github.com/fastapi/fastapi/issues/10",
                "title": "Sneaky track",
            },
        ).status_code
        == 404
    )

    # Alice deletes her watchlist cleanly
    assert client.delete(f"/api/watchlists/{wl['id']}", headers=alice_hdrs).status_code == 200
    assert db_session.query(Watchlist).count() == 0


def test_noise_filter_helpers() -> None:
    assert is_claim_comment("Hi! I want to work on this issue.") is True
    assert is_claim_comment("Can I take this?") is True
    assert is_claim_comment("Please assign me to this") is True
    assert is_claim_comment("I\u2019d like to work on it") is True
    assert is_claim_comment("I reproduced this on Python 3.12 and got a KeyError.") is False

    # Assigned
    assert evaluate_noise_flags({"assignee": {"login": "dev"}}, [], []) == (True, False, False)
    assert evaluate_noise_flags({"assignees": [{"login": "dev"}]}, [], []) == (True, False, False)

    # Linked open or merged PR vs closed-unmerged PR
    open_pr_event = [
        {"event": "cross-referenced", "source": {"issue": {"state": "open", "pull_request": {"merged_at": None}}}}
    ]
    assert evaluate_noise_flags({}, open_pr_event, []) == (False, True, False)

    merged_pr_event = [
        {
            "event": "cross-referenced",
            "source": {"issue": {"state": "closed", "pull_request": {"merged_at": "2026-12-01T00:00:00Z"}}},
        }
    ]
    assert evaluate_noise_flags({}, merged_pr_event, []) == (False, True, False)

    closed_unmerged_pr = [
        {"event": "cross-referenced", "source": {"issue": {"state": "closed", "pull_request": {"merged_at": None}}}}
    ]
    assert evaluate_noise_flags({}, closed_unmerged_pr, []) == (False, False, False)

    # Connected event
    assert evaluate_noise_flags({}, [{"event": "connected"}], []) == (False, True, False)

    # Bot claim comment ignored; human claim comment flagged
    bot_comments = [{"user": {"login": "triage[bot]", "type": "Bot"}, "body": "Please assign me"}]
    assert evaluate_noise_flags({}, [], bot_comments) == (False, False, False)

    human_comments = [{"user": {"login": "contributor", "type": "User"}, "body": "Can I take this?"}]
    assert evaluate_noise_flags({}, [], human_comments) == (False, False, True)


def test_maintainer_responsiveness_and_gsoc_score(client, db_session, sniper_env) -> None:
    now = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)
    merged_prs = [
        {
            "number": 1,
            "user": {"login": "alice"},
            "created_at": (now - timedelta(days=5, hours=10)).isoformat(),
            "merged_at": (now - timedelta(days=2)).isoformat(),
        },
        {
            "number": 2,
            "user": {"login": "bob"},
            "created_at": (now - timedelta(days=12, hours=20)).isoformat(),
            "merged_at": (now - timedelta(days=10)).isoformat(),
        },
        {
            "number": 3,
            "user": {"login": "carol"},
            "created_at": (now - timedelta(days=45, hours=30)).isoformat(),
            "merged_at": (now - timedelta(days=40)).isoformat(),
        },
    ]
    reviews_by_pr = {
        # Self-review ignored; maintainer review took 6h
        1: [
            {"user": {"login": "alice"}, "state": "COMMENTED", "submitted_at": (now - timedelta(days=5, hours=9)).isoformat()},
            {"user": {"login": "maint"}, "state": "APPROVED", "submitted_at": (now - timedelta(days=5, hours=4)).isoformat()},
        ],
        # Pending ignored; maintainer review took 18h
        2: [
            {"user": {"login": "maint"}, "state": "PENDING", "submitted_at": (now - timedelta(days=12, hours=19)).isoformat()},
            {"user": {"login": "maint"}, "state": "CHANGES_REQUESTED", "submitted_at": (now - timedelta(days=12, hours=2)).isoformat()},
        ],
        # Maintainer review took 24h -> sorted [6, 18, 24], median = 18.0h
        3: [
            {"user": {"login": "maint"}, "state": "APPROVED", "submitted_at": (now - timedelta(days=44, hours=30)).isoformat()},
        ],
    }
    metrics = compute_maintainer_responsiveness(merged_prs, reviews_by_pr, now=now)
    assert metrics["has_merged_prs"] is True
    assert metrics["days_since_last_merge"] == 2.0
    assert metrics["recent_merges_count"] == 2
    assert metrics["median_time_to_first_review_hours"] == 18.0

    # Empty PR history
    empty_metrics = compute_maintainer_responsiveness([], {}, now=now)
    assert empty_metrics["has_merged_prs"] is False
    assert empty_metrics["days_since_last_merge"] is None
    assert empty_metrics["median_time_to_first_review_hours"] is None

    # High Fit score (75+)
    high = compute_gsoc_score(
        title="TypeError when parsing empty diff",
        body=(
            "Steps to reproduce:\n1. Pass empty string.\n\n"
            "Expected behavior: returns empty list.\n\n"
            "```\nTraceback (most recent call last):\n  ValueError: boom\n```\n"
            + ("details " * 25)
        ),
        labels=["good first issue", "bug"],
        days_since_last_merge=1.5,
        recent_merges_count=9,
        has_merged_prs=True,
        median_time_to_first_review_hours=8.0,
    )
    assert high.total_score == (
        high.active_repo_score
        + high.responsiveness_score
        + high.unclaimed_score
        + high.scope_score
    )
    assert high.total_score == 100
    assert high.fit_label == "High Fit"

    # Moderate score (50..74)
    mod = compute_gsoc_score(
        title="Improve timeout message",
        body="We should clarify the timeout message when requests fail.",
        labels=[],
        days_since_last_merge=12.0,
        recent_merges_count=2,
        has_merged_prs=True,
        median_time_to_first_review_hours=60.0,
    )
    assert 50 <= mod.total_score <= 74
    assert mod.fit_label == "Moderate"

    # Low / Risky score (< 50)
    low = compute_gsoc_score(
        title="Fix stuff",
        body="Broken",
        labels=[],
        days_since_last_merge=120.0,
        recent_merges_count=0,
        has_merged_prs=True,
        median_time_to_first_review_hours=400.0,
        is_assigned=True,
        has_linked_pr=True,
        has_claim_comment=True,
    )
    assert low.unclaimed_score == 0
    assert low.total_score < 50
    assert low.fit_label == "Low / Risky"

    # Endpoint POST /api/sniper/issues/score requires auth and returns breakdown
    assert client.post("/api/sniper/issues/score", json={"title": "Test"}).status_code == 401
    _alice, alice_hdrs = _make_user_headers(db_session, github_id=50, username="alice")
    score_resp = client.post(
        "/api/sniper/issues/score",
        headers=alice_hdrs,
        json={
            "title": "Fix TypeError",
            "body": "Steps to reproduce:\n```\nTypeError: None\n```",
            "labels": ["good first issue"],
            "days_since_last_merge": 2.0,
            "recent_merges_count": 6,
            "median_time_to_first_review_hours": 10.0,
        },
    )
    assert score_resp.status_code == 200
    data = score_resp.json()
    assert data["fit_label"] == "High Fit"
    assert data["gsoc_score"] == data["gsoc_breakdown"]["total_score"]


@pytest.mark.asyncio
async def test_sniper_public_cache_shared_private_repo_never_cached(sniper_env) -> None:
    now = datetime.now(timezone.utc)
    calls: list[str] = []

    def make_handler(is_private: bool, repo_name: str):
        def handler(request: httpx.Request) -> httpx.Response:
            calls.append(request.url.path)
            if request.url.path == f"/repos/{repo_name}":
                return httpx.Response(200, json={"private": is_private, "default_branch": "main"})
            if request.url.path == f"/repos/{repo_name}/pulls":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "number": 10,
                            "user": {"login": "contrib"},
                            "created_at": (now - timedelta(hours=30)).isoformat(),
                            "merged_at": (now - timedelta(hours=12)).isoformat(),
                        }
                    ],
                )
            if request.url.path == f"/repos/{repo_name}/pulls/10/reviews":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "user": {"login": "maintainer"},
                            "state": "APPROVED",
                            "submitted_at": (now - timedelta(hours=24)).isoformat(),
                        }
                    ],
                )
            if request.url.path == f"/search/issues":
                assert request.url.params.get("q") == f"repo:{repo_name} is:issue is:open"
                assert request.url.params.get("sort") == "updated"
                assert request.url.params.get("order") == "desc"
                assert request.url.params.get("per_page") == "30"
                return httpx.Response(
                    200,
                    json={
                        "total_count": 5,
                        "items": [
                            {"number": 1, "title": "PR disguised as issue", "pull_request": {}},
                            {
                                "number": 2,
                                "title": "Assigned issue",
                                "html_url": f"https://github.com/{repo_name}/issues/2",
                                "assignee": {"login": "taken"},
                                "labels": [{"name": "bug"}],
                                "comments": 0,
                            },
                            {
                                "number": 3,
                                "title": "Claimed issue",
                                "html_url": f"https://github.com/{repo_name}/issues/3",
                                "labels": [{"name": "bug"}],
                                "comments": 1,
                            },
                            {
                                "number": 4,
                                "title": "Linked PR issue",
                                "html_url": f"https://github.com/{repo_name}/issues/4",
                                "labels": [{"name": "bug"}],
                                "comments": 0,
                            },
                            {
                                "number": 5,
                                "title": "Clean actionable bug",
                                "body": "Steps to reproduce:\n```\nValueError: oops\n```\n" + ("x" * 160),
                                "html_url": f"https://github.com/{repo_name}/issues/5",
                                "labels": [{"name": "good first issue"}],
                                "comments": 0,
                                "updated_at": now.isoformat(),
                            },
                        ],
                    },
                )
            if request.url.path == f"/repos/{repo_name}/issues/3/comments":
                return httpx.Response(
                    200, json=[{"user": {"login": "someone"}, "body": "I want to work on this"}]
                )
            if request.url.path == f"/repos/{repo_name}/issues/4/timeline":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "event": "cross-referenced",
                            "source": {"issue": {"state": "open", "pull_request": {"merged_at": None}}},
                        }
                    ],
                )
            return httpx.Response(200, json=[])

        return handler

    # Public repo: cached on second call
    pub_transport = httpx.MockTransport(make_handler(False, "acme/public"))
    b1 = await fetch_repo_sniper_bundle("acme/public", "tok-a", transport=pub_transport)
    first_call_count = len(calls)
    assert first_call_count > 0
    assert len(b1["open_issues"]) == 4  # PR skipped

    b2 = await fetch_repo_sniper_bundle("acme/public", "tok-b", transport=pub_transport)
    assert len(calls) == first_call_count  # cache hit
    assert b2["repo_full_name"] == "acme/public"

    # Private repo: NEVER cached across requests
    calls.clear()
    priv_transport = httpx.MockTransport(make_handler(True, "acme/secret"))
    await fetch_repo_sniper_bundle("acme/secret", "tok-a", transport=priv_transport)
    priv_calls = len(calls)
    assert priv_calls > 0
    await fetch_repo_sniper_bundle("acme/secret", "tok-b", transport=priv_transport)
    assert len(calls) == priv_calls * 2  # bypassed shared cache


def test_sniper_issues_track_status_and_briefing_endpoints(client, db_session, sniper_env, monkeypatch) -> None:
    alice, alice_hdrs = _make_user_headers(db_session, github_id=60, username="alice", gh_token="gho_alice_tok")
    _bob, bob_hdrs = _make_user_headers(db_session, github_id=70, username="bob", gh_token="gho_bob_tok")

    wl_resp = client.post(
        "/api/watchlists",
        headers=alice_hdrs,
        json={"repo_full_name": "acme/demo", "labels": ["good first issue"]},
    )
    wl_id = wl_resp.json()["id"]

    async def fake_bundle(repo_full_name: str, token: str, **_kwargs):
        assert repo_full_name == "acme/demo"
        assert token == "gho_alice_tok"
        return {
            "repo_full_name": "acme/demo",
            "default_branch": "main",
            "is_public": True,
            "metrics": {
                "has_merged_prs": True,
                "days_since_last_merge": 2.0,
                "recent_merges_count": 7,
                "median_time_to_first_review_hours": 11.0,
                "last_merged_at": "2026-12-26T00:00:00Z",
            },
            "open_issues": [
                {
                    "number": 11,
                    "issue_url": "https://github.com/acme/demo/issues/11",
                    "title": "Clean starter bug",
                    "body": "Steps to reproduce:\n```\nError: crash\n```\n" + ("info " * 40),
                    "labels": ["good first issue"],
                    "comments_count": 0,
                    "is_assigned": False,
                    "has_linked_pr": False,
                    "has_claim_comment": False,
                },
                {
                    "number": 12,
                    "issue_url": "https://github.com/acme/demo/issues/12",
                    "title": "Noisy claimed issue",
                    "body": "",
                    "labels": ["good first issue"],
                    "comments_count": 1,
                    "is_assigned": False,
                    "has_linked_pr": False,
                    "has_claim_comment": True,
                },
                {
                    "number": 13,
                    "issue_url": "https://github.com/acme/demo/issues/13",
                    "title": "Wrong label issue",
                    "body": "",
                    "labels": ["enhancement"],
                    "comments_count": 0,
                    "is_assigned": False,
                    "has_linked_pr": False,
                    "has_claim_comment": False,
                },
            ],
        }

    monkeypatch.setattr(sniper_route, "fetch_repo_sniper_bundle", fake_bundle)

    # Fetch issues -> skips wrong label (#13) and claim noise (#12), returns #11 scored High Fit
    issues_resp = client.get("/api/sniper/issues", headers=alice_hdrs)
    assert issues_resp.status_code == 200
    payload = issues_resp.json()
    assert payload["filtered_noise_count"] == 1
    assert len(payload["issues"]) == 1
    item = payload["issues"][0]
    assert item["number"] == 11
    assert item["fit_label"] == "High Fit"
    assert item["tracked_issue_id"] is None

    # Track issue
    track_resp = client.post(
        "/api/sniper/issues/track",
        headers=alice_hdrs,
        json={
            "watchlist_id": wl_id,
            "issue_url": item["issue_url"],
            "title": item["title"],
            "gsoc_score": item["gsoc_score"],
            "gsoc_breakdown": item["gsoc_breakdown"],
        },
    )
    assert track_resp.status_code == 201
    tracked = track_resp.json()
    issue_id = tracked["id"]
    assert tracked["user_id"] == alice.id
    assert tracked["status"] == "new"

    # Update status (and reject invalid status / cross-user PATCH)
    assert (
        client.patch(
            f"/api/sniper/issues/{issue_id}",
            headers=bob_hdrs,
            json={"status": "dismissed"},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/sniper/issues/{issue_id}",
            headers=alice_hdrs,
            json={"status": "invalid"},
        ).status_code
        == 422
    )
    upd = client.patch(
        f"/api/sniper/issues/{issue_id}",
        headers=alice_hdrs,
        json={"status": "working"},
    )
    assert upd.status_code == 200
    assert upd.json()["status"] == "working"

    # Briefing without GEMINI_API_KEY -> 503
    assert (
        client.post(f"/api/sniper/issues/{issue_id}/briefing", headers=alice_hdrs).status_code
        == 503
    )

    # Briefing cross-user -> 404
    monkeypatch.setattr(settings, "gemini_api_key", "fake-gemini-key")
    assert (
        client.post(f"/api/sniper/issues/{issue_id}/briefing", headers=bob_hdrs).status_code
        == 404
    )

    gemini_calls = 0

    async def fake_context(repo_full_name: str, issue_number: int, token: str, **_kwargs):
        assert repo_full_name == "acme/demo"
        assert issue_number == 11
        assert token == "gho_alice_tok"
        return "Clean starter bug", "Stack trace here", ["src/app.py", "tests/test_app.py"]

    async def fake_gemini(**_kwargs) -> str:
        nonlocal gemini_calls
        gemini_calls += 1
        return (
            "- **What's broken:** Crash on empty input\n"
            "- **Likely files:** `src/app.py`\n"
            "- **Likely test command:** `pytest tests/test_app.py`\n"
            "- **Sanity check:** Verify None handling\n"
            "- **Suggested first step:** Add guard clause in `src/app.py`"
        )

    monkeypatch.setattr(sniper_route, "fetch_issue_context_and_tree", fake_context)
    monkeypatch.setattr(sniper_route, "generate_gemini_briefing", fake_gemini)

    brief_resp = client.post(f"/api/sniper/issues/{issue_id}/briefing", headers=alice_hdrs)
    assert brief_resp.status_code == 200
    brief_data = brief_resp.json()
    assert brief_data["cached"] is False
    assert "What's broken" in brief_data["llm_briefing"]
    assert gemini_calls == 1

    # Persisted on DB and reused on second call unless refresh=true
    db_row = db_session.query(TrackedIssue).filter_by(id=issue_id).one()
    assert db_row.llm_briefing == brief_data["llm_briefing"]

    brief_cached = client.post(f"/api/sniper/issues/{issue_id}/briefing", headers=alice_hdrs)
    assert brief_cached.status_code == 200
    assert brief_cached.json()["cached"] is True
    assert gemini_calls == 1

    brief_refresh = client.post(
        f"/api/sniper/issues/{issue_id}/briefing",
        headers=alice_hdrs,
        params={"refresh": True},
    )
    assert brief_refresh.status_code == 200
    assert brief_refresh.json()["cached"] is False
    assert gemini_calls == 2


@pytest.mark.asyncio
async def test_gemini_briefing_uses_header_key_and_truncates_tree(monkeypatch, sniper_env) -> None:
    monkeypatch.setattr(settings, "gemini_api_key", "secret-gemini-key-xyz")

    def handler(request: httpx.Request) -> httpx.Response:
        assert "key=" not in str(request.url)
        assert request.headers.get("x-goog-api-key") == "secret-gemini-key-xyz"
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "- Bullet 1\n- Bullet 2\n- Bullet 3\n- Bullet 4\n- Bullet 5"}]}}]},
        )

    text = await generate_gemini_briefing(
        repo_full_name="acme/demo",
        issue_title="Crash bug",
        issue_body="Details",
        file_tree=["src/main.py"],
        transport=httpx.MockTransport(handler),
    )
    assert "Bullet 5" in text

    # Tree filter skips noisy directories and truncates count
    raw_tree = [
        {"type": "tree", "path": "src"},
        {"type": "blob", "path": "node_modules/pkg/index.js"},
        {"type": "blob", "path": ".git/HEAD"},
        {"type": "blob", "path": "src/main.py"},
    ] + [{"type": "blob", "path": f"src/mod_{i}.py"} for i in range(250)]
    filtered = _truncate_file_tree(raw_tree)
    assert "node_modules/pkg/index.js" not in filtered
    assert ".git/HEAD" not in filtered
    assert "src/main.py" in filtered
    assert len(filtered) <= 200


@pytest.mark.asyncio
async def test_gemini_url_normalization_and_error_logging(monkeypatch, sniper_env, caplog) -> None:
    from fastapi import HTTPException
    import logging

    monkeypatch.setattr(settings, "gemini_api_key", "super-secret-gemini-key-999")
    monkeypatch.setattr(
        settings,
        "gemini_api_base_url",
        "https://generativelanguage.googleapis.com/v1beta//",
    )
    monkeypatch.setattr(settings, "gemini_model", "models/gemini-2.5-flash/")

    expected_url = (
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    )

    def not_found_handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == expected_url
        assert "key=" not in str(request.url)
        return httpx.Response(
            404,
            json={"error": {"code": 404, "message": "models/gemini-2.5-flash is not found"}},
        )

    with caplog.at_level(logging.ERROR, logger="app.routes.sniper"):
        with pytest.raises(HTTPException) as exc_info:
            await generate_gemini_briefing(
                repo_full_name="acme/demo",
                issue_title="Crash bug",
                issue_body="Details",
                file_tree=["src/main.py"],
                transport=httpx.MockTransport(not_found_handler),
            )

    assert exc_info.value.status_code == 502
    assert expected_url in caplog.text
    assert "models/gemini-2.5-flash is not found" in caplog.text
    assert "super-secret-gemini-key-999" not in caplog.text


def test_sniper_search_api_counts_only_real_noise_issues(client, db_session, sniper_env, monkeypatch) -> None:
    now = datetime.now(timezone.utc)
    repo_name = "public-apis/public-apis"
    _alice, alice_hdrs = _make_user_headers(db_session, github_id=80, username="alice", gh_token="gho_tok")
    client.post("/api/watchlists", headers=alice_hdrs, json={"repo_full_name": repo_name})

    requested_paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_paths.append(request.url.path)
        if request.url.path == f"/repos/{repo_name}":
            return httpx.Response(200, json={"private": False, "default_branch": "master"})
        if request.url.path == f"/repos/{repo_name}/pulls":
            return httpx.Response(
                200,
                json=[
                    {
                        "number": 9001,
                        "user": {"login": "contrib"},
                        "created_at": (now - timedelta(days=3)).isoformat(),
                        "merged_at": (now - timedelta(days=2)).isoformat(),
                    }
                ],
            )
        if request.url.path == f"/repos/{repo_name}/pulls/9001/reviews":
            return httpx.Response(200, json=[])
        if request.url.path == "/search/issues":
            assert request.url.params.get("q") == f"repo:{repo_name} is:issue is:open"
            assert request.url.params.get("sort") == "updated"
            assert request.url.params.get("order") == "desc"
            assert request.url.params.get("per_page") == "30"
            return httpx.Response(
                200,
                json={
                    "total_count": 106,
                    "items": [
                        # Defensive: even if a PR ever slipped in, it must NOT count as Skipped.
                        {"number": 99999, "title": "Stray PR", "pull_request": {}},
                        {
                            "number": 11305,
                            "title": "Add docs link",
                            "body": "Simple link fix with `README.md` reference and extra context for contributors.",
                            "html_url": f"https://github.com/{repo_name}/issues/11305",
                            "labels": [{"name": "documentation"}],
                            "comments": 0,
                            "updated_at": now.isoformat(),
                        },
                        {
                            "number": 11306,
                            "title": "Clean issue 2",
                            "body": "Broken entry in README.",
                            "html_url": f"https://github.com/{repo_name}/issues/11306",
                            "labels": [{"name": "bug"}],
                            "comments": 0,
                            "updated_at": (now - timedelta(hours=1)).isoformat(),
                        },
                        {
                            "number": 11307,
                            "title": "Assigned issue",
                            "html_url": f"https://github.com/{repo_name}/issues/11307",
                            "assignee": {"login": "dev"},
                            "labels": [{"name": "bug"}],
                            "comments": 0,
                        },
                        {
                            "number": 11308,
                            "title": "Linked PR issue",
                            "html_url": f"https://github.com/{repo_name}/issues/11308",
                            "labels": [{"name": "bug"}],
                            "comments": 0,
                        },
                        {
                            "number": 11309,
                            "title": "Claimed issue",
                            "html_url": f"https://github.com/{repo_name}/issues/11309",
                            "labels": [{"name": "bug"}],
                            "comments": 1,
                        },
                    ],
                },
            )
        if request.url.path == f"/repos/{repo_name}/issues/11308/timeline":
            return httpx.Response(
                200,
                json=[
                    {
                        "event": "cross-referenced",
                        "source": {"issue": {"state": "open", "pull_request": {"merged_at": None}}},
                    }
                ],
            )
        if request.url.path == f"/repos/{repo_name}/issues/11309/comments":
            return httpx.Response(
                200,
                json=[{"user": {"login": "newbie"}, "body": "Can I take this?"}],
            )
        return httpx.Response(200, json=[])

    orig_fetch = sniper_route.fetch_repo_sniper_bundle

    async def fetch_with_mock(repo_full_name: str, token: str, **_kwargs):
        return await orig_fetch(repo_full_name, token, transport=httpx.MockTransport(handler))

    monkeypatch.setattr(sniper_route, "fetch_repo_sniper_bundle", fetch_with_mock)

    resp = client.get("/api/sniper/issues", headers=alice_hdrs)
    assert resp.status_code == 200
    assert f"/repos/{repo_name}/issues" not in requested_paths

    data = resp.json()
    assert set(data.keys()) == {"issues", "filtered_noise_count", "repo_metrics", "errors"}
    # 3 real noisy issues skipped (assigned #11307, linked PR #11308, claim comment #11309); stray PR excluded.
    assert data["filtered_noise_count"] == 3
    assert [item["number"] for item in data["issues"]] == [11305, 11306]
    for item in data["issues"]:
        bd = item["gsoc_breakdown"]
        assert item["gsoc_score"] == bd["total_score"]
        assert bd["total_score"] == (
            bd["active_repo_score"]
            + bd["responsiveness_score"]
            + bd["unclaimed_score"]
            + bd["scope_score"]
        )

