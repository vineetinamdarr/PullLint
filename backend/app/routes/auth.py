from datetime import datetime, timedelta, timezone
import hmac
import json
import secrets
from typing import Any
from urllib.parse import urlencode

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
import httpx
import jwt
from jwt import InvalidTokenError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import PullLintReview, User
from app.schemas import (
    GuestReviewClaimItem,
    LogoutResponse,
    PullLintReviewSchema,
    UserPublicSchema,
)
from app.services.audit import record_audit_event

OAUTH_STATE_COOKIE_NAME = "pulllint_oauth_state"
OAUTH_STATE_COOKIE_PATH = "/api/auth/github/callback"
OAUTH_STATE_MAX_AGE_SECONDS = 600
JWT_ALGORITHM = "HS256"

GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
GITHUB_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token"

router = APIRouter(prefix="/api/auth", tags=["auth"])
claim_router = APIRouter(prefix="/api", tags=["reviews"])


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _require_jwt_secret() -> str:
    secret = settings.jwt_secret
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication is unavailable because JWT_SECRET is not configured.",
        )
    return secret


def _get_fernet() -> Fernet:
    key = settings.token_encryption_key
    if not key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication is unavailable because TOKEN_ENCRYPTION_KEY is not configured.",
        )
    try:
        return Fernet(key.encode("utf-8"))
    except (ValueError, TypeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="TOKEN_ENCRYPTION_KEY is not a valid Fernet key.",
        ) from exc


def _require_github_oauth_config() -> tuple[str, str]:
    if not settings.github_client_id or not settings.github_client_secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and "
                "GITHUB_CLIENT_SECRET in the environment."
            ),
        )
    return settings.github_client_id, settings.github_client_secret


def encrypt_github_token(raw_token: str) -> str:
    """Encrypt a GitHub OAuth access token at rest using Fernet."""
    if not raw_token or not raw_token.strip():
        raise ValueError("Cannot encrypt an empty GitHub token.")
    return _get_fernet().encrypt(raw_token.encode("utf-8")).decode("utf-8")


def decrypt_github_token(encrypted_token: str) -> str:
    """Decrypt a stored Fernet-encrypted GitHub OAuth access token."""
    try:
        return _get_fernet().decrypt(encrypted_token.encode("utf-8")).decode("utf-8")
    except (InvalidToken, ValueError, TypeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored GitHub token could not be decrypted. Please sign in again.",
        ) from exc


def create_access_token(user: User) -> str:
    """Issue a signed HS256 JWT containing only minimal identity claims."""
    secret = _require_jwt_secret()
    now = _utcnow()
    expires = now + timedelta(minutes=settings.jwt_expire_minutes)
    payload: dict[str, Any] = {
        "sub": str(user.id),
        "gh_id": user.github_id,
        "typ": "access",
        "iat": int(now.timestamp()),
        "exp": int(expires.timestamp()),
    }
    return jwt.encode(payload, secret, algorithm=JWT_ALGORITHM)


def _decode_user_id_from_token(token: str) -> int:
    secret = _require_jwt_secret()
    try:
        payload = jwt.decode(
            token,
            secret,
            algorithms=[JWT_ALGORITHM],
            options={"require": ["sub", "exp", "typ"]},
        )
    except InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    if payload.get("typ") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    sub = payload.get("sub")
    if not isinstance(sub, str) or not sub.isdigit():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token subject.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    user_id = int(sub)
    if user_id <= 0:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token subject.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user_id


def _extract_token(request: Request) -> tuple[str | None, bool]:
    """Return (token, header_present). Explicit Authorization header takes precedence."""
    auth_header = request.headers.get("Authorization")
    if auth_header is not None:
        parts = auth_header.strip().split(None, 1)
        if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].strip():
            return parts[1].strip(), True
        return None, True

    cookie_token = request.cookies.get(settings.auth_cookie_name)
    if cookie_token and cookie_token.strip():
        return cookie_token.strip(), False
    return None, False


def get_current_user(
    request: Request,
    db: Session = Depends(get_db),
) -> User:
    """Require a valid JWT (Bearer header or HttpOnly cookie) and return the User."""
    token, header_present = _extract_token(request)
    if not token:
        detail = (
            "Malformed Authorization header. Expected 'Bearer <token>'."
            if header_present
            else "Authentication required."
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=detail,
            headers={"WWW-Authenticate": "Bearer"},
        )

    user_id = _decode_user_id_from_token(token)
    user = db.query(User).filter(User.id == user_id).first()
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user no longer exists.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def get_optional_user(
    request: Request,
    db: Session = Depends(get_db),
) -> User | None:
    """Return the authenticated User if a valid JWT is present, otherwise None."""
    token, _ = _extract_token(request)
    if not token or not settings.jwt_secret:
        return None

    try:
        user_id = _decode_user_id_from_token(token)
    except HTTPException:
        return None

    return db.query(User).filter(User.id == user_id).first()


def _resolve_redirect_uri(request: Request) -> str:
    if settings.github_oauth_redirect_uri:
        return settings.github_oauth_redirect_uri
    return str(request.url_for("github_oauth_callback"))


async def exchange_github_code(
    code: str,
    redirect_uri: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> str:
    """Exchange a GitHub OAuth authorization code for an access token."""
    client_id, client_secret = _require_github_oauth_config()
    async with httpx.AsyncClient(
        timeout=settings.github_timeout_seconds,
        transport=transport,
    ) as client:
        try:
            response = await client.post(
                GITHUB_ACCESS_TOKEN_URL,
                headers={"Accept": "application/json"},
                json={
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "code": code,
                    "redirect_uri": redirect_uri,
                },
            )
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Failed to contact GitHub OAuth token endpoint.",
            ) from exc

    if response.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="GitHub OAuth token exchange failed.",
        )

    try:
        data = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="GitHub OAuth returned an invalid JSON response.",
        ) from exc

    access_token = data.get("access_token") if isinstance(data, dict) else None
    if not isinstance(access_token, str) or not access_token.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="GitHub OAuth authorization code was rejected or expired.",
        )
    return access_token.strip()


async def fetch_github_user(
    access_token: str,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    """Fetch the authenticated GitHub user profile."""
    api_base = settings.github_api_base_url.rstrip("/")
    async with httpx.AsyncClient(
        timeout=settings.github_timeout_seconds,
        transport=transport,
    ) as client:
        try:
            response = await client.get(
                f"{api_base}/user",
                headers={
                    "Accept": "application/vnd.github+json",
                    "Authorization": f"Bearer {access_token}",
                    "X-GitHub-Api-Version": "2022-11-28",
                },
            )
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Failed to contact GitHub user profile API.",
            ) from exc

    if response.status_code == 401:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="GitHub access token was rejected.",
        )
    if response.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to retrieve GitHub user profile.",
        )

    try:
        profile = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="GitHub user profile API returned invalid JSON.",
        ) from exc

    github_id = profile.get("id") if isinstance(profile, dict) else None
    username = profile.get("login") if isinstance(profile, dict) else None
    if isinstance(github_id, bool) or not isinstance(github_id, int) or github_id <= 0:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="GitHub user profile missing valid numeric id.",
        )
    if not isinstance(username, str) or not username.strip():
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="GitHub user profile missing username.",
        )
    return profile


def upsert_github_user(
    db: Session,
    *,
    github_id: int,
    username: str,
    avatar_url: str | None,
    access_token: str,
) -> User:
    """Create or update a user record with an encrypted GitHub access token."""
    encrypted = encrypt_github_token(access_token)
    user = db.query(User).filter(User.github_id == github_id).first()
    if user is None:
        user = User(
            github_id=github_id,
            username=username,
            avatar_url=avatar_url,
            encrypted_gh_token=encrypted,
        )
        db.add(user)
    else:
        user.username = username
        user.avatar_url = avatar_url
        user.encrypted_gh_token = encrypted
    db.flush()
    return user


@router.get("/github")
def github_oauth_login(request: Request) -> RedirectResponse:
    """Redirect the browser to GitHub OAuth with a CSRF-protected state cookie."""
    client_id, _ = _require_github_oauth_config()
    _require_jwt_secret()
    _get_fernet()

    state = secrets.token_urlsafe(32)
    redirect_uri = _resolve_redirect_uri(request)
    query = urlencode(
        {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "scope": settings.github_oauth_scopes,
            "state": state,
        }
    )
    response = RedirectResponse(
        url=f"{GITHUB_AUTHORIZE_URL}?{query}",
        status_code=status.HTTP_302_FOUND,
    )
    response.set_cookie(
        key=OAUTH_STATE_COOKIE_NAME,
        value=state,
        httponly=True,
        secure=settings.auth_cookie_secure,
        samesite="lax",
        max_age=OAUTH_STATE_MAX_AGE_SECONDS,
        path=OAUTH_STATE_COOKIE_PATH,
    )
    return response


@router.get("/github/callback", name="github_oauth_callback")
async def github_oauth_callback(
    request: Request,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
    db: Session = Depends(get_db),
) -> RedirectResponse:
    """Handle GitHub OAuth callback, persist encrypted token, and issue HttpOnly JWT cookie."""
    _require_github_oauth_config()
    _require_jwt_secret()
    _get_fernet()

    frontend_base = settings.frontend_url.rstrip("/")

    expected_state = request.cookies.get(OAUTH_STATE_COOKIE_NAME)
    if error:
        resp = RedirectResponse(
            url=f"{frontend_base}/?auth=error",
            status_code=status.HTTP_302_FOUND,
        )
        resp.delete_cookie(key=OAUTH_STATE_COOKIE_NAME, path=OAUTH_STATE_COOKIE_PATH)
        return resp

    if (
        not code
        or not state
        or not expected_state
        or not hmac.compare_digest(state, expected_state)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or missing OAuth state parameter.",
        )

    redirect_uri = _resolve_redirect_uri(request)
    access_token = await exchange_github_code(code, redirect_uri)
    profile = await fetch_github_user(access_token)

    avatar_raw = profile.get("avatar_url")
    avatar_url = avatar_raw.strip() if isinstance(avatar_raw, str) and avatar_raw.strip() else None

    user = upsert_github_user(
        db,
        github_id=profile["id"],
        username=profile["login"].strip(),
        avatar_url=avatar_url,
        access_token=access_token,
    )
    record_audit_event(
        db,
        action="auth.login",
        resource_type="user",
        resource_id=user.id,
        actor=f"user:{user.id}",
        details=f"username={user.username}",
    )
    db.commit()
    db.refresh(user)

    jwt_token = create_access_token(user)
    response = RedirectResponse(
        url=f"{frontend_base}/?auth=success",
        status_code=status.HTTP_302_FOUND,
    )
    response.delete_cookie(key=OAUTH_STATE_COOKIE_NAME, path=OAUTH_STATE_COOKIE_PATH)
    response.set_cookie(
        key=settings.auth_cookie_name,
        value=jwt_token,
        httponly=True,
        secure=settings.auth_cookie_secure,
        samesite=settings.auth_cookie_samesite,
        max_age=settings.jwt_expire_minutes * 60,
        path="/",
    )
    return response


@router.get("/me", response_model=UserPublicSchema)
def get_me(current_user: User = Depends(get_current_user)) -> User:
    """Return the authenticated user's public profile (never exposes encrypted_gh_token)."""
    return current_user


@router.post("/logout", response_model=LogoutResponse)
def logout(response: Response) -> LogoutResponse:
    """Clear the HttpOnly JWT session cookie."""
    response.delete_cookie(
        key=settings.auth_cookie_name,
        httponly=True,
        secure=settings.auth_cookie_secure,
        samesite=settings.auth_cookie_samesite,
        path="/",
    )
    return LogoutResponse(logged_out=True)


async def _enforce_claim_body_size(request: Request) -> None:
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared_size = int(content_length)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid Content-Length header.",
            ) from exc
        if declared_size > settings.max_claim_payload_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=(
                    "Claim payload exceeds maximum allowed size of "
                    f"{settings.max_claim_payload_bytes} bytes."
                ),
            )

    raw_body = await request.body()
    if len(raw_body) > settings.max_claim_payload_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=(
                "Claim payload exceeds maximum allowed size of "
                f"{settings.max_claim_payload_bytes} bytes."
            ),
        )


@claim_router.post(
    "/reviews/claim",
    response_model=list[PullLintReviewSchema],
    dependencies=[Depends(_enforce_claim_body_size)],
)
def claim_guest_reviews(
    payload: list[GuestReviewClaimItem],
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PullLintReview]:
    """Claim guest reviews from localStorage into pull_lint_reviews for current_user.id.

    Deduplicates within the request and against existing rows scoped strictly to
    (current_user.id, pr_url_or_diff_hash). Always derives user_id from the verified JWT.
    """
    if len(payload) > settings.max_claim_batch_size:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=(
                f"Cannot claim more than {settings.max_claim_batch_size} guest reviews per request."
            ),
        )

    if not payload:
        return []

    deduped_items: list[GuestReviewClaimItem] = []
    seen_in_batch: set[str] = set()
    for item in payload:
        serialized_size = len(
            json.dumps(item.review_output, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        )
        if serialized_size > settings.max_claim_item_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=(
                    f"Guest review '{item.title}' exceeds maximum allowed review_output size "
                    f"of {settings.max_claim_item_bytes} bytes."
                ),
            )
        if item.pr_url_or_diff_hash in seen_in_batch:
            continue
        seen_in_batch.add(item.pr_url_or_diff_hash)
        deduped_items.append(item)

    candidate_hashes = [item.pr_url_or_diff_hash for item in deduped_items]
    existing_hashes = {
        row[0]
        for row in db.query(PullLintReview.pr_url_or_diff_hash)
        .filter(
            PullLintReview.user_id == current_user.id,
            PullLintReview.pr_url_or_diff_hash.in_(candidate_hashes),
        )
        .all()
    }

    created_rows: list[PullLintReview] = []
    for item in deduped_items:
        if item.pr_url_or_diff_hash in existing_hashes:
            continue
        review_row = PullLintReview(
            user_id=current_user.id,
            pr_url_or_diff_hash=item.pr_url_or_diff_hash,
            title=item.title,
            summary=item.summary,
            review_output=item.review_output,
        )
        try:
            with db.begin_nested():
                db.add(review_row)
                db.flush()
        except IntegrityError:
            continue
        created_rows.append(review_row)

    if created_rows:
        record_audit_event(
            db,
            action="reviews.claimed",
            resource_type="user",
            resource_id=current_user.id,
            actor=f"user:{current_user.id}",
            details=f"claimed_count={len(created_rows)}",
        )

    db.commit()
    for row in created_rows:
        db.refresh(row)

    return created_rows
