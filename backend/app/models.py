from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Review(Base):
    """Top-level PR or raw diff static-analysis review record."""

    __tablename__ = "reviews"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_type: Mapped[str] = mapped_column(String(20), nullable=False)  # "github" | "diff"
    title: Mapped[str] = mapped_column(String(500), nullable=False)

    pr_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    repo_owner: Mapped[str | None] = mapped_column(String(255), nullable=True)
    repo_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pr_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pr_author: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pr_state: Mapped[str | None] = mapped_column(String(50), nullable=True)
    pr_base_branch: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pr_head_branch: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pr_body: Mapped[str | None] = mapped_column(Text, nullable=True)

    raw_diff: Mapped[str] = mapped_column(Text, nullable=False)

    risk_score: Mapped[int] = mapped_column(Integer, nullable=False, default=0, index=True)
    risk_rating: Mapped[str] = mapped_column(String(20), nullable=False, default="Low")

    total_files: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    total_additions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    total_deletions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    critical_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    warning_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    info_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    policy_yaml: Mapped[str | None] = mapped_column(Text, nullable=True)
    policy_passed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    fail_on_risk_score: Mapped[int | None] = mapped_column(Integer, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        index=True,
    )

    files: Mapped[list["ReviewFile"]] = relationship(
        back_populates="review",
        cascade="all, delete-orphan",
        order_by="ReviewFile.id",
    )
    findings: Mapped[list["ReviewFinding"]] = relationship(
        back_populates="review",
        cascade="all, delete-orphan",
        order_by="ReviewFinding.id",
    )


class ReviewFile(Base):
    """Parsed file entry and its structured hunks for a review."""

    __tablename__ = "review_files"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    review_id: Mapped[int] = mapped_column(
        ForeignKey("reviews.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    old_path: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    new_path: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    display_path: Mapped[str] = mapped_column(String(1000), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)  # added|modified|deleted|renamed
    additions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    deletions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_binary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    hunks: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)

    review: Mapped["Review"] = relationship(back_populates="files")
    findings: Mapped[list["ReviewFinding"]] = relationship(
        back_populates="file",
        cascade="all, delete-orphan",
    )


class ReviewFinding(Base):
    """Single static-analysis finding anchored to an added line."""

    __tablename__ = "review_findings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    review_id: Mapped[int] = mapped_column(
        ForeignKey("reviews.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    file_id: Mapped[int | None] = mapped_column(
        ForeignKey("review_files.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    rule_id: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    file_path: Mapped[str] = mapped_column(String(1000), nullable=False)
    line_number: Mapped[int] = mapped_column(Integer, nullable=False)
    line_content: Mapped[str] = mapped_column(Text, nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    suggestion: Mapped[str] = mapped_column(Text, nullable=False)

    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False, default="", index=True)
    is_suppressed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    suppression_reason: Mapped[str | None] = mapped_column(Text, nullable=True)

    review: Mapped["Review"] = relationship(back_populates="findings")
    file: Mapped["ReviewFile | None"] = relationship(back_populates="findings")


class GitHubCacheEntry(Base):
    """Persistent conditional HTTP cache entry (ETag + body) for GitHub API responses."""

    __tablename__ = "github_cache"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    cache_key: Mapped[str] = mapped_column(String(500), nullable=False, unique=True, index=True)
    etag: Mapped[str | None] = mapped_column(String(255), nullable=True)
    body_text: Mapped[str] = mapped_column(Text, nullable=False)
    content_type: Mapped[str | None] = mapped_column(String(120), nullable=True)
    fetched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )


class ReviewJob(Base):
    """Background analysis job tracking async PR or diff ingestion progress."""

    __tablename__ = "review_jobs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    source_type: Mapped[str] = mapped_column(String(20), nullable=False)  # "github" | "diff"
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="queued", index=True)
    progress: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    stage: Mapped[str] = mapped_column(String(80), nullable=False, default="queued")

    pr_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    title: Mapped[str | None] = mapped_column(String(500), nullable=True)
    diff_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    policy_yaml: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor: Mapped[str] = mapped_column(String(120), nullable=False, default="anonymous")

    review_id: Mapped[int | None] = mapped_column(
        ForeignKey("reviews.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    delivery_id: Mapped[str | None] = mapped_column(String(120), nullable=True, unique=True, index=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        index=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )


class WebhookDelivery(Base):
    """Durable idempotency record for GitHub webhook X-GitHub-Delivery keys."""

    __tablename__ = "webhook_deliveries"

    delivery_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    event: Mapped[str] = mapped_column(String(60), nullable=False)
    action: Mapped[str | None] = mapped_column(String(60), nullable=True)
    job_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )


class AuditLog(Base):
    """Audit trail entry for review creation, suppression, deletion, and webhooks."""

    __tablename__ = "audit_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    action: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    actor: Mapped[str] = mapped_column(String(120), nullable=False, default="anonymous")
    resource_type: Mapped[str] = mapped_column(String(40), nullable=False)
    resource_id: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    details: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        index=True,
    )


class User(Base):
    """Authenticated GitHub user. Never expose encrypted_gh_token in API responses."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    github_id: Mapped[int] = mapped_column(
        BigInteger().with_variant(Integer, "sqlite"),
        nullable=False,
        unique=True,
        index=True,
    )
    username: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    avatar_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    encrypted_gh_token: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )

    watchlists: Mapped[list["Watchlist"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
        order_by="Watchlist.id",
    )
    tracked_issues: Mapped[list["TrackedIssue"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
        order_by="TrackedIssue.id",
    )
    pull_lint_reviews: Mapped[list["PullLintReview"]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
        order_by="PullLintReview.id",
    )

    def __repr__(self) -> str:
        return f"<User id={self.id!r} github_id={self.github_id!r} username={self.username!r}>"


class Watchlist(Base):
    """Repository watchlist entry owned strictly by a single user."""

    __tablename__ = "watchlists"
    __table_args__ = (
        UniqueConstraint("user_id", "repo_full_name", name="uq_watchlists_user_repo"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    repo_full_name: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    labels: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )

    user: Mapped["User"] = relationship(back_populates="watchlists")
    tracked_issues: Mapped[list["TrackedIssue"]] = relationship(back_populates="watchlist")


class TrackedIssue(Base):
    """IssueSniper candidate issue scored and tracked strictly per user."""

    __tablename__ = "tracked_issues"
    __table_args__ = (
        CheckConstraint(
            "gsoc_score IS NULL OR (gsoc_score >= 0 AND gsoc_score <= 100)",
            name="ck_tracked_issues_gsoc_score_range",
        ),
        CheckConstraint(
            "status IN ('new', 'working', 'dismissed')",
            name="ck_tracked_issues_status",
        ),
        UniqueConstraint("user_id", "issue_url", name="uq_tracked_issues_user_url"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    watchlist_id: Mapped[int | None] = mapped_column(
        ForeignKey("watchlists.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    issue_url: Mapped[str] = mapped_column(String(1000), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    gsoc_score: Mapped[int | None] = mapped_column(Integer, nullable=True)
    gsoc_breakdown: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    llm_briefing: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="new", index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )

    user: Mapped["User"] = relationship(back_populates="tracked_issues")
    watchlist: Mapped["Watchlist | None"] = relationship(back_populates="tracked_issues")


class PullLintReview(Base):
    """User-owned saved review history row (strictly scoped by user_id)."""

    __tablename__ = "pull_lint_reviews"
    __table_args__ = (
        UniqueConstraint("user_id", "pr_url_or_diff_hash", name="uq_pull_lint_reviews_user_hash"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    pr_url_or_diff_hash: Mapped[str] = mapped_column(String(1000), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    review_output: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        index=True,
    )

    user: Mapped["User"] = relationship(back_populates="pull_lint_reviews")
