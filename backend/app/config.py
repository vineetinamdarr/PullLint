from functools import lru_cache
import json
from typing import Annotated, Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables or .env."""

    model_config = SettingsConfigDict(
        env_file=("../.env", ".env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "PullLint API"
    app_version: str = "1.0.0"
    database_url: str = "sqlite:///./pulllint.db"
    github_token: str | None = None
    github_api_base_url: str = "https://api.github.com"
    github_timeout_seconds: float = 20.0
    github_cache_ttl_seconds: int = 300
    github_webhook_secret: str | None = None
    github_client_id: str | None = None
    github_client_secret: str | None = None
    github_oauth_redirect_uri: str | None = None
    github_oauth_scopes: str = "read:user public_repo"
    frontend_url: str = "http://localhost:5173"
    jwt_secret: str | None = None
    jwt_expire_minutes: int = 60 * 24 * 7  # 7 days
    token_encryption_key: str | None = None
    auth_cookie_name: str = "pulllint_session"
    auth_cookie_secure: bool = False
    auth_cookie_samesite: Literal["lax", "strict", "none"] = "lax"
    max_claim_batch_size: int = 50
    max_claim_payload_bytes: int = 2 * 1024 * 1024  # 2 MB
    max_claim_item_bytes: int = 512 * 1024  # 512 KB
    sniper_cache_ttl_seconds: int = 1200  # 20 minutes
    gemini_api_key: str | None = None
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_api_base_url: str = "https://generativelanguage.googleapis.com/v1beta"
    gemini_timeout_seconds: float = 30.0
    require_auth: bool = False
    api_key: str | None = None
    max_diff_size_bytes: int = 5 * 1024 * 1024  # 5 MB
    cors_origins: Annotated[list[str], NoDecode] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: object) -> object:
        if isinstance(value, str):
            raw = value.strip()
            if not raw:
                return []
            if raw.startswith("["):
                parsed = json.loads(raw)
                if not isinstance(parsed, list):
                    raise ValueError("CORS_ORIGINS JSON value must be a list of strings.")
                return [str(item).strip() for item in parsed if str(item).strip()]
            return [origin.strip() for origin in raw.split(",") if origin.strip()]
        return value

    @field_validator("gemini_api_base_url", mode="before")
    @classmethod
    def normalize_gemini_base_url(cls, value: object) -> object:
        if isinstance(value, str):
            cleaned = value.strip().rstrip("/")
            if not cleaned:
                return "https://generativelanguage.googleapis.com/v1beta"
            if cleaned.lower().endswith("/models"):
                cleaned = cleaned[:-7].rstrip("/")
            return cleaned
        return value

    @field_validator("gemini_model", mode="before")
    @classmethod
    def normalize_gemini_model(cls, value: object) -> object:
        if isinstance(value, str):
            cleaned = value.strip().strip("/")
            while cleaned.lower().startswith("models/"):
                cleaned = cleaned[7:].lstrip("/")
            if cleaned.endswith(":generateContent"):
                cleaned = cleaned[: -len(":generateContent")].strip("/")
            return cleaned or "gemini-3.5-flash-lite"
        return value

    @field_validator(
        "github_token",
        "github_webhook_secret",
        "github_client_id",
        "github_client_secret",
        "github_oauth_redirect_uri",
        "jwt_secret",
        "token_encryption_key",
        "gemini_api_key",
        "api_key",
        mode="before",
    )
    @classmethod
    def normalize_optional_token(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
