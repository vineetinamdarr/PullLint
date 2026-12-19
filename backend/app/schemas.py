from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, field_validator


def _serialize_utc(value: datetime) -> str:
    if value.tzinfo is None:
        aware = value.replace(tzinfo=timezone.utc)
    else:
        aware = value.astimezone(timezone.utc)
    return aware.isoformat().replace("+00:00", "Z")


UtcDatetime = Annotated[datetime, PlainSerializer(_serialize_utc, return_type=str)]

SeverityType = Literal["critical", "warning", "info"]
CategoryType = Literal["secrets", "security", "hygiene", "complexity"]
RiskRatingType = Literal["Low", "Medium", "High"]
FileStatusType = Literal["added", "modified", "deleted", "renamed"]
DiffLineType = Literal["add", "remove", "context"]
SourceType = Literal["github", "diff"]
JobStatusType = Literal["queued", "running", "completed", "failed"]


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
    policy_yaml: str | None = Field(default=None, max_length=65536)

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("policy_yaml")
    @classmethod
    def normalize_policy_yaml(cls, value: str | None) -> str | None:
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


class SuppressFindingRequest(BaseModel):
    is_suppressed: bool = True
    suppression_reason: str | None = Field(default=None, max_length=500)

    @field_validator("suppression_reason")
    @classmethod
    def normalize_reason(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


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
    fingerprint: str = ""
    is_suppressed: bool = False
    suppression_reason: str | None = None


class SuppressFindingResponse(ReviewFindingSchema):
    review_id: int
    review_risk_score: int
    review_risk_rating: RiskRatingType
    review_policy_passed: bool
    review_critical_count: int
    review_warning_count: int
    review_info_count: int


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
    policy_passed: bool = True
    fail_on_risk_score: int | None = None
    created_at: UtcDatetime


class ReviewDetailSchema(ReviewSummarySchema):
    pr_body: str | None = None
    policy_yaml: str | None = None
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


class ReviewJobCreateRequest(BaseModel):
    source_type: SourceType | None = None
    pr_url: str | None = Field(default=None, max_length=1000)
    title: str | None = Field(default=None, max_length=500)
    diff_text: str | None = None
    policy_yaml: str | None = Field(default=None, max_length=65536)

    @field_validator("pr_url", "title", "policy_yaml")
    @classmethod
    def strip_optional_fields(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class ReviewJobSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    source_type: SourceType
    status: JobStatusType
    progress: int
    stage: str
    pr_url: str | None = None
    title: str | None = None
    review_id: int | None = None
    error_message: str | None = None
    delivery_id: str | None = None
    created_at: UtcDatetime
    updated_at: UtcDatetime


class AuditLogSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    action: str
    actor: str
    resource_type: str
    resource_id: str
    details: str | None = None
    created_at: UtcDatetime


class WebhookResponse(BaseModel):
    status: str
    delivery_id: str | None = None
    job_id: str | None = None
    pr_url: str | None = None
    reason: str | None = None