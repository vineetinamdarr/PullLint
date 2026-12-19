from datetime import datetime, timezone
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Text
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

    review: Mapped["Review"] = relationship(back_populates="findings")
    file: Mapped["ReviewFile | None"] = relationship(back_populates="findings")
