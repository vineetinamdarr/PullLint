import hmac

from fastapi import Header, HTTPException, status

from app.config import settings


def require_api_key(
    x_pulllint_key: str | None = Header(default=None, alias="X-PullLint-Key"),
) -> str:
    """Optional API key guard controlled by REQUIRE_AUTH; returns actor label."""
    if not settings.require_auth:
        return "anonymous"

    expected = settings.api_key
    if not expected:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication is enabled (REQUIRE_AUTH=true) but API_KEY is not configured.",
        )

    if not x_pulllint_key or not hmac.compare_digest(x_pulllint_key, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-PullLint-Key header.",
        )

    return "api-key"
