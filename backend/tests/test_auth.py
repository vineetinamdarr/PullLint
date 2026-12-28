from datetime import datetime, timedelta, timezone

from cryptography.fernet import Fernet
from fastapi import HTTPException
import httpx
import jwt
import pytest
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.models import PullLintReview, TrackedIssue, User, Watchlist
from app.routes import auth as auth_route
from app.routes.auth import (
    JWT_ALGORITHM,
    OAUTH_STATE_COOKIE_NAME,
    create_access_token,
    decrypt_github_token,
    encrypt_github_token,
    get_current_user,
    get_optional_user,
    upsert_github_user,
)


@pytest.fixture()
def auth_env(monkeypatch):
    fernet_key = Fernet.generate_key().decode("utf-8")
    monkeypatch.setattr(settings, "jwt_secret", "test-jwt-secret-key-with-plenty-of-entropy-123456")
    monkeypatch.setattr(settings, "token_encryption_key", fernet_key)
    monkeypatch.setattr(settings, "github_client_id", "gh-client-id-test")
    monkeypatch.setattr(settings, "github_client_secret", "gh-client-secret-test")
    monkeypatch.setattr(settings, "frontend_url", "http://localhost:5173")
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    return {"fernet_key": fernet_key, "jwt_secret": settings.jwt_secret}


def _make_user(db_session, *, github_id: int, username: str, token: str = "gho_secret_token") -> User:
    user = upsert_github_user(
        db_session,
        github_id=github_id,
        username=username,
        avatar_url=f"https://avatars.githubusercontent.com/u/{github_id}",
        access_token=token,
    )
    db_session.commit()
    db_session.refresh(user)
    return user


def test_new_models_constraints_and_cascade(db_session, auth_env) -> None:
    user = _make_user(db_session, github_id=101, username="alice", token="gho_top_secret_123")
    assert user.encrypted_gh_token != "gho_top_secret_123"
    assert "gho_top_secret_123" not in repr(user)
    assert user.encrypted_gh_token not in repr(user)

    # Duplicate github_id blocked
    db_session.add(User(github_id=101, username="alice-dup"))
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    user = db_session.query(User).filter_by(github_id=101).one()
    wl = Watchlist(user_id=user.id, repo_full_name="fastapi/fastapi", labels=["good first issue"])
    db_session.add(wl)
    db_session.commit()

    # Duplicate (user_id, repo_full_name) blocked
    db_session.add(Watchlist(user_id=user.id, repo_full_name="fastapi/fastapi", labels=[]))
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    wl = db_session.query(Watchlist).filter_by(repo_full_name="fastapi/fastapi").one()
    issue = TrackedIssue(
        user_id=user.id,
        watchlist_id=wl.id,
        issue_url="https://github.com/fastapi/fastapi/issues/1",
        title="Fix docs typo",
        gsoc_score=85,
        gsoc_breakdown={"active_repo": 28, "responsiveness": 22, "unclaimed": 25, "scope": 10},
        status="new",
    )
    db_session.add(issue)
    db_session.commit()

    # Invalid gsoc_score > 100 blocked
    db_session.add(
        TrackedIssue(
            user_id=user.id,
            issue_url="https://github.com/fastapi/fastapi/issues/2",
            title="Bad score",
            gsoc_score=101,
            status="new",
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    # Invalid status blocked
    db_session.add(
        TrackedIssue(
            user_id=user.id,
            issue_url="https://github.com/fastapi/fastapi/issues/3",
            title="Bad status",
            gsoc_score=50,
            status="archived",
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    # PullLintReview requires non-null user_id and unique (user_id, pr_url_or_diff_hash)
    db_session.add(
        PullLintReview(
            user_id=None,  # type: ignore[arg-type]
            pr_url_or_diff_hash="hash-orphan",
            title="Orphan",
            review_output={},
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()

    db_session.add(
        PullLintReview(
            user_id=user.id,
            pr_url_or_diff_hash="hash-1",
            title="Review 1",
            review_output={"risk_score": 10},
        )
    )
    db_session.commit()

    # Deleting user cascades watchlists, tracked_issues, pull_lint_reviews
    db_session.delete(user)
    db_session.commit()
    assert db_session.query(Watchlist).count() == 0
    assert db_session.query(TrackedIssue).count() == 0
    assert db_session.query(PullLintReview).count() == 0


def test_token_encryption_roundtrip_and_missing_key(monkeypatch, auth_env) -> None:
    encrypted = encrypt_github_token("gho_real_access_token")
    assert encrypted != "gho_real_access_token"
    assert decrypt_github_token(encrypted) == "gho_real_access_token"

    with pytest.raises(HTTPException) as bad_ct:
        decrypt_github_token("not-a-valid-fernet-token")
    assert bad_ct.value.status_code == 500

    monkeypatch.setattr(settings, "token_encryption_key", None)
    with pytest.raises(HTTPException) as missing:
        encrypt_github_token("gho_abc")
    assert missing.value.status_code == 503

    monkeypatch.setattr(settings, "token_encryption_key", "short-invalid-key")
    with pytest.raises(HTTPException) as invalid:
        encrypt_github_token("gho_abc")
    assert invalid.value.status_code == 500


def test_get_current_user_and_optional_user_dependencies(client, db_session, auth_env, monkeypatch) -> None:
    # Register probe routes on a local test app? Simpler: test via /api/auth/me + direct dependency calls
    from starlette.requests import Request

    def _make_request(headers: dict[str, str] | None = None, cookies: dict[str, str] | None = None) -> Request:
        raw_headers: list[tuple[bytes, bytes]] = []
        for k, v in (headers or {}).items():
            raw_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))
        if cookies:
            cookie_val = "; ".join(f"{k}={v}" for k, v in cookies.items())
            raw_headers.append((b"cookie", cookie_val.encode("latin-1")))
        return Request({"type": "http", "method": "GET", "path": "/", "headers": raw_headers})

    user = _make_user(db_session, github_id=202, username="bob")
    token = create_access_token(user)

    # Bearer header works and omits encrypted_gh_token
    me_bearer = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_bearer.status_code == 200
    body = me_bearer.json()
    assert body["id"] == user.id
    assert body["github_id"] == 202
    assert body["username"] == "bob"
    assert "encrypted_gh_token" not in body

    # HttpOnly cookie works
    client.cookies.set(settings.auth_cookie_name, token)
    me_cookie = client.get("/api/auth/me")
    assert me_cookie.status_code == 200
    assert me_cookie.json()["id"] == user.id

    # Explicit invalid Authorization header does NOT fall back to valid cookie
    bad_override = client.get("/api/auth/me", headers={"Authorization": "Bearer invalid.jwt.token"})
    assert bad_override.status_code == 401
    assert (
        get_optional_user(
            _make_request(
                headers={"Authorization": "Bearer invalid.jwt.token"},
                cookies={settings.auth_cookie_name: token},
            ),
            db=db_session,
        )
        is None
    )
    client.cookies.clear()

    # Missing token
    assert client.get("/api/auth/me").status_code == 401
    assert get_optional_user(_make_request(), db=db_session) is None

    # Expired token
    expired = jwt.encode(
        {
            "sub": str(user.id),
            "typ": "access",
            "exp": int((datetime.now(timezone.utc) - timedelta(minutes=5)).timestamp()),
        },
        auth_env["jwt_secret"],
        algorithm=JWT_ALGORITHM,
    )
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {expired}"}).status_code == 401
    assert (
        get_optional_user(_make_request(headers={"Authorization": f"Bearer {expired}"}), db=db_session)
        is None
    )

    # Wrong token typ
    wrong_typ = jwt.encode(
        {
            "sub": str(user.id),
            "typ": "oauth_state",
            "exp": int((datetime.now(timezone.utc) + timedelta(minutes=5)).timestamp()),
        },
        auth_env["jwt_secret"],
        algorithm=JWT_ALGORITHM,
    )
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {wrong_typ}"}).status_code == 401

    # Deleted user
    ghost_token = create_access_token(user)
    db_session.delete(user)
    db_session.commit()
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {ghost_token}"}).status_code == 401
    assert (
        get_optional_user(_make_request(headers={"Authorization": f"Bearer {ghost_token}"}), db=db_session)
        is None
    )

    # Missing JWT_SECRET -> get_optional_user still returns None; get_current_user fails 503
    monkeypatch.setattr(settings, "jwt_secret", None)
    assert get_optional_user(_make_request(), db=db_session) is None
    with pytest.raises(HTTPException) as exc_info:
        get_current_user(_make_request(headers={"Authorization": f"Bearer {token}"}), db=db_session)
    assert exc_info.value.status_code == 503


def test_github_oauth_flow_state_cookie_and_logout(client, db_session, auth_env, monkeypatch) -> None:
    # 1. Start OAuth login -> redirects to GitHub and sets HttpOnly state cookie
    login_resp = client.get("/api/auth/github", follow_redirects=False)
    assert login_resp.status_code == 302
    location = login_resp.headers["location"]
    assert location.startswith("https://github.com/login/oauth/authorize?")
    assert "client_id=gh-client-id-test" in location
    set_cookie_header = login_resp.headers.get("set-cookie", "").lower()
    assert OAUTH_STATE_COOKIE_NAME in set_cookie_header
    assert "httponly" in set_cookie_header

    state_cookie = login_resp.cookies.get(OAUTH_STATE_COOKIE_NAME)
    assert state_cookie
    assert f"state={state_cookie}" in location

    # 2. Callback with mismatched state -> 400
    bad_state = client.get(
        "/api/auth/github/callback",
        params={"code": "abc", "state": "wrong-state"},
        follow_redirects=False,
    )
    assert bad_state.status_code == 400

    # 3. Mock GitHub token exchange + profile fetch
    async def mock_exchange(code: str, redirect_uri: str, **_kwargs) -> str:
        assert code == "good-code"
        assert redirect_uri.endswith("/api/auth/github/callback")
        return "gho_live_oauth_token_xyz"

    async def mock_fetch_user(access_token: str, **_kwargs) -> dict:
        assert access_token == "gho_live_oauth_token_xyz"
        return {
            "id": 777,
            "login": "octocat",
            "avatar_url": "https://avatars.githubusercontent.com/u/777",
        }

    monkeypatch.setattr(auth_route, "exchange_github_code", mock_exchange)
    monkeypatch.setattr(auth_route, "fetch_github_user", mock_fetch_user)

    cb_resp = client.get(
        "/api/auth/github/callback",
        params={"code": "good-code", "state": state_cookie},
        follow_redirects=False,
    )
    assert cb_resp.status_code == 302
    assert cb_resp.headers["location"] == "http://localhost:5173/?auth=success"
    assert "token=" not in cb_resp.headers["location"]
    cb_cookie_hdr = cb_resp.headers.get("set-cookie", "").lower()
    assert settings.auth_cookie_name in cb_cookie_hdr
    assert "httponly" in cb_cookie_hdr

    # Token is stored encrypted in DB and decrypts properly
    saved_user = db_session.query(User).filter_by(github_id=777).one()
    assert saved_user.username == "octocat"
    assert saved_user.encrypted_gh_token != "gho_live_oauth_token_xyz"
    assert decrypt_github_token(saved_user.encrypted_gh_token) == "gho_live_oauth_token_xyz"

    # Session cookie authenticates /api/auth/me
    me = client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "octocat"
    assert "encrypted_gh_token" not in me.json()

    # Access denied error redirects cleanly without issuing session cookie
    logout_resp = client.post("/api/auth/logout")
    assert logout_resp.status_code == 200
    assert logout_resp.json() == {"logged_out": True}
    assert client.get("/api/auth/me").status_code == 401

    err_resp = client.get(
        "/api/auth/github/callback",
        params={"error": "access_denied"},
        follow_redirects=False,
    )
    assert err_resp.status_code == 302
    assert err_resp.headers["location"] == "http://localhost:5173/?auth=error"


def test_github_oauth_missing_config_returns_503(client, monkeypatch) -> None:
    monkeypatch.setattr(settings, "github_client_id", None)
    assert client.get("/api/auth/github", follow_redirects=False).status_code == 503


@pytest.mark.asyncio
async def test_exchange_github_code_rejects_200_error_payload(auth_env) -> None:
    transport = httpx.MockTransport(
        lambda _req: httpx.Response(200, json={"error": "bad_verification_code"})
    )
    with pytest.raises(HTTPException) as exc_info:
        await auth_route.exchange_github_code(
            "expired-code",
            "http://localhost:8000/api/auth/github/callback",
            transport=transport,
        )
    assert exc_info.value.status_code == 401


def test_claim_guest_reviews_isolation_dedup_and_limits(client, db_session, auth_env, monkeypatch) -> None:
    alice = _make_user(db_session, github_id=1, username="alice")
    bob = _make_user(db_session, github_id=2, username="bob")
    alice_headers = {"Authorization": f"Bearer {create_access_token(alice)}"}
    bob_headers = {"Authorization": f"Bearer {create_access_token(bob)}"}

    # Unauthenticated -> 401
    assert client.post("/api/reviews/claim", json=[]).status_code == 401

    # Empty array -> 200 []
    assert client.post("/api/reviews/claim", headers=alice_headers, json=[]).status_code == 200
    assert client.post("/api/reviews/claim", headers=alice_headers, json=[]).json() == []

    # Alice claims 3 entries (2 share the same hash) and tries to spoof user_id=bob.id
    payload = [
        {
            "user_id": bob.id,
            "pr_url_or_diff_hash": "https://github.com/acme/repo/pull/10",
            "title": "First PR",
            "summary": "2 findings",
            "review_output": {"risk_score": 50, "findings": []},
        },
        {
            "pr_url_or_diff_hash": "https://github.com/acme/repo/pull/10",
            "title": "Duplicate In Batch",
            "summary": "Should be ignored",
            "review_output": {"risk_score": 99},
        },
        {
            "pr_url_or_diff_hash": "sha256:abc123",
            "title": "Pasted Diff",
            "summary": "Clean",
            "review_output": {"risk_score": 0},
        },
    ]
    claim_resp = client.post("/api/reviews/claim", headers=alice_headers, json=payload)
    assert claim_resp.status_code == 200
    saved = claim_resp.json()
    assert len(saved) == 2
    assert all(row["user_id"] == alice.id for row in saved)
    assert {row["pr_url_or_diff_hash"] for row in saved} == {
        "https://github.com/acme/repo/pull/10",
        "sha256:abc123",
    }
    assert saved[0]["title"] == "First PR"

    # Re-claiming the same items returns []
    repeat_resp = client.post("/api/reviews/claim", headers=alice_headers, json=payload)
    assert repeat_resp.status_code == 200
    assert repeat_resp.json() == []

    # Bob claiming the SAME hash gets his own isolated row
    bob_resp = client.post(
        "/api/reviews/claim",
        headers=bob_headers,
        json=[
            {
                "pr_url_or_diff_hash": "https://github.com/acme/repo/pull/10",
                "title": "Bob Copy",
                "summary": "Independent",
                "review_output": {"risk_score": 25},
            }
        ],
    )
    assert bob_resp.status_code == 200
    bob_rows = bob_resp.json()
    assert len(bob_rows) == 1
    assert bob_rows[0]["user_id"] == bob.id
    assert bob_rows[0]["title"] == "Bob Copy"

    assert db_session.query(PullLintReview).filter_by(user_id=alice.id).count() == 2
    assert db_session.query(PullLintReview).filter_by(user_id=bob.id).count() == 1

    # Validation: empty title -> 422
    bad = client.post(
        "/api/reviews/claim",
        headers=alice_headers,
        json=[{"pr_url_or_diff_hash": "h", "title": "   ", "review_output": {}}],
    )
    assert bad.status_code == 422

    # Batch size limit -> 413
    monkeypatch.setattr(settings, "max_claim_batch_size", 2)
    too_many = client.post(
        "/api/reviews/claim",
        headers=alice_headers,
        json=[
            {"pr_url_or_diff_hash": f"h-{i}", "title": f"T-{i}", "review_output": {}}
            for i in range(3)
        ],
    )
    assert too_many.status_code == 413

    # Per-item review_output size limit -> 413
    monkeypatch.setattr(settings, "max_claim_batch_size", 50)
    monkeypatch.setattr(settings, "max_claim_item_bytes", 100)
    too_big_item = client.post(
        "/api/reviews/claim",
        headers=alice_headers,
        json=[
            {
                "pr_url_or_diff_hash": "h-big",
                "title": "Huge Review",
                "review_output": {"blob": "x" * 200},
            }
        ],
    )
    assert too_big_item.status_code == 413

    # Raw payload byte size limit -> 413
    monkeypatch.setattr(settings, "max_claim_item_bytes", 512 * 1024)
    monkeypatch.setattr(settings, "max_claim_payload_bytes", 120)
    too_big_body = client.post(
        "/api/reviews/claim",
        headers=alice_headers,
        json=[
            {
                "pr_url_or_diff_hash": "h-body",
                "title": "Huge Body",
                "review_output": {"blob": "y" * 200},
            }
        ],
    )
    assert too_big_body.status_code == 413
