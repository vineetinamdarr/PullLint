from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

SeverityType = Literal["critical", "warning", "info"]
CategoryType = Literal["secrets", "security", "hygiene", "complexity"]
RiskRatingType = Literal["Low", "Medium", "High"]
FileStatusType = Literal["added", "modified", "deleted", "renamed"]
DiffLineType = Literal["add", "remove", "context"]
SourceType = Literal["github", "diff"]


class GitHubReviewRequest(BaseModel):
    pr_url: str = Field(..., min_length=1, max_length=1000)

    @field_validator("pr_url")
    @classmethod
    def strip_pr_url(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("pr_url cannot be empty.")
        return cleaned


class DiffReviewRequest(BaseModel):
    title: str | None = Field(default=None, max_length=500)
    diff_text: str = Field(..., min_length=1)

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("diff_text")
    @classmethod
    def validate_diff_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("diff_text cannot be empty.")
        return value


class DiffLineSchema(BaseModel):
    type: DiffLineType
    content: str
    old_line: int | None = None
    new_line: int | None = None


class DiffHunkSchema(BaseModel):
    header: str
    old_start: int
    old_count: int
    new_start: int
    new_count: int
    lines: list[DiffLineSchema]


class ReviewFileSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    old_path: str | None = None
    new_path: str | None = None
    display_path: str
    status: FileStatusType
    additions: int
    deletions: int
    is_binary: bool = False
    hunks: list[DiffHunkSchema] = Field(default_factory=list)


class ReviewFindingSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    file_id: int | None = None
    rule_id: str
    severity: SeverityType
    category: CategoryType
    file_path: str
    line_number: int
    line_content: str
    message: str
    suggestion: str


class ReviewSummarySchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    source_type: SourceType
    title: str
    pr_url: str | None = None
    repo_owner: str | None = None
    repo_name: str | None = None
    pr_number: int | None = None
    pr_author: str | None = None
    pr_state: str | None = None
    pr_base_branch: str | None = None
    pr_head_branch: str | None = None
    risk_score: int
    risk_rating: RiskRatingType
    total_files: int
    total_additions: int
    total_deletions: int
    critical_count: int
    warning_count: int
    info_count: int
    created_at: datetime


class ReviewDetailSchema(ReviewSummarySchema):
    pr_body: str | None = None
    raw_diff: str
    files: list[ReviewFileSchema] = Field(default_factory=list)
    findings: list[ReviewFindingSchema] = Field(default_factory=list)


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str


class DeleteReviewResponse(BaseModel):
    deleted: bool
    id: int
