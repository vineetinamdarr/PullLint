from datetime import datetime, timezone
import re
from typing import Annotated, Any, Literal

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


class UserPublicSchema(BaseModel):
    """Public user profile. Intentionally omits encrypted_gh_token."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    github_id: int
    username: str
    avatar_url: str | None = None
    created_at: UtcDatetime


class LogoutResponse(BaseModel):
    logged_out: bool = True


class GuestReviewClaimItem(BaseModel):
    """Single guest review payload sent from browser localStorage to claim on login."""

    model_config = ConfigDict(extra="ignore")

    pr_url_or_diff_hash: str = Field(..., min_length=1, max_length=1000)
    title: str = Field(..., min_length=1, max_length=500)
    summary: str | None = Field(default=None, max_length=5000)
    review_output: dict[str, Any] = Field(default_factory=dict)

    @field_validator("pr_url_or_diff_hash", "title")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be empty.")
        return cleaned

    @field_validator("summary")
    @classmethod
    def normalize_summary(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class PullLintReviewSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    pr_url_or_diff_hash: str
    title: str
    summary: str | None = None
    review_output: dict[str, Any]
    created_at: UtcDatetime


class PullLintReviewCreateRequest(BaseModel):
    """Save a completed review for the authenticated user (user_id always from JWT)."""

    model_config = ConfigDict(extra="ignore")

    pr_url_or_diff_hash: str = Field(..., min_length=1, max_length=1000)
    title: str = Field(..., min_length=1, max_length=500)
    summary: str | None = Field(default=None, max_length=5000)
    review_output: dict[str, Any] = Field(default_factory=dict)

    @field_validator("pr_url_or_diff_hash", "title")
    @classmethod
    def strip_required_review_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be empty.")
        return cleaned

    @field_validator("summary")
    @classmethod
    def normalize_review_summary(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


_REPO_FULL_NAME_RE = re.compile(r"^([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)$")
_GITHUB_ISSUE_URL_RE = re.compile(
    r"^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/issues/(\d+)(?:[/?#].*)?$"
)

TrackedIssueStatusType = Literal["new", "working", "dismissed"]
GSoCFitLabelType = Literal["High Fit", "Moderate", "Low / Risky"]


class WatchlistCreateRequest(BaseModel):
    repo_full_name: str = Field(..., min_length=3, max_length=255)
    labels: list[str] = Field(default_factory=list, max_length=20)

    @field_validator("repo_full_name")
    @classmethod
    def validate_repo_full_name(cls, value: str) -> str:
        cleaned = value.strip().strip("/")
        match = _REPO_FULL_NAME_RE.match(cleaned)
        if not match:
            raise ValueError("repo_full_name must be in 'owner/repo' format.")
        owner, repo = match.group(1), match.group(2)
        if owner in {".", ".."} or repo in {".", ".."}:
            raise ValueError("repo_full_name contains invalid path segments.")
        return f"{owner}/{repo}".lower()

    @field_validator("labels")
    @classmethod
    def normalize_labels(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        seen: set[str] = set()
        for raw in value:
            label = raw.strip()
            if not label:
                continue
            if len(label) > 100:
                raise ValueError("Each label must be 100 characters or fewer.")
            key = label.lower()
            if key not in seen:
                seen.add(key)
                cleaned.append(label)
        return cleaned


class WatchlistSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    repo_full_name: str
    labels: list[str] = Field(default_factory=list)
    created_at: UtcDatetime


class DeleteWatchlistResponse(BaseModel):
    deleted: bool
    id: int


class GSoCScoreBreakdownSchema(BaseModel):
    active_repo_score: int
    active_repo_max: int = 30
    active_repo_detail: str
    responsiveness_score: int
    responsiveness_max: int = 25
    responsiveness_detail: str
    unclaimed_score: int
    unclaimed_max: int = 25
    unclaimed_detail: str
    scope_score: int
    scope_max: int = 20
    scope_detail: str
    total_score: int
    fit_label: GSoCFitLabelType
    days_since_last_merge: float | None = None
    recent_merges_count: int = 0
    median_time_to_first_review_hours: float | None = None
    is_assigned: bool = False
    has_linked_pr: bool = False
    has_claim_comment: bool = False


class SniperIssueScoreRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=500)
    body: str | None = Field(default="", max_length=50000)
    labels: list[str] = Field(default_factory=list, max_length=50)
    days_since_last_merge: float | None = Field(default=None, ge=0)
    recent_merges_count: int = Field(default=0, ge=0, le=100)
    has_merged_prs: bool = True
    median_time_to_first_review_hours: float | None = Field(default=None, ge=0)
    is_assigned: bool = False
    has_linked_pr: bool = False
    has_claim_comment: bool = False


class SniperIssueScoreResponse(BaseModel):
    gsoc_score: int
    fit_label: GSoCFitLabelType
    gsoc_breakdown: GSoCScoreBreakdownSchema


class SniperIssueSchema(BaseModel):
    repo_full_name: str
    watchlist_id: int
    number: int
    issue_url: str
    title: str
    body: str = ""
    labels: list[str] = Field(default_factory=list)
    comments_count: int = 0
    created_at: str | None = None
    updated_at: str | None = None
    gsoc_score: int
    fit_label: GSoCFitLabelType
    gsoc_breakdown: GSoCScoreBreakdownSchema
    tracked_issue_id: int | None = None
    status: TrackedIssueStatusType | None = None
    llm_briefing: str | None = None


class SniperIssuesResponse(BaseModel):
    issues: list[SniperIssueSchema] = Field(default_factory=list)
    filtered_noise_count: int = 0
    repo_metrics: dict[str, dict[str, Any]] = Field(default_factory=dict)
    errors: list[dict[str, str]] = Field(default_factory=list)


class TrackIssueRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    watchlist_id: int | None = None
    issue_url: str = Field(..., min_length=1, max_length=1000)
    title: str = Field(..., min_length=1, max_length=500)
    gsoc_score: int | None = Field(default=None, ge=0, le=100)
    gsoc_breakdown: dict[str, Any] | None = None
    status: TrackedIssueStatusType = "new"

    @field_validator("issue_url")
    @classmethod
    def validate_issue_url(cls, value: str) -> str:
        cleaned = value.strip()
        if not _GITHUB_ISSUE_URL_RE.match(cleaned):
            raise ValueError("issue_url must be a valid https://github.com/owner/repo/issues/<number> URL.")
        return cleaned

    @field_validator("title")
    @classmethod
    def strip_issue_title(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("title cannot be empty.")
        return cleaned


class TrackedIssueUpdateRequest(BaseModel):
    status: TrackedIssueStatusType


class TrackedIssueSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    watchlist_id: int | None = None
    issue_url: str
    title: str
    gsoc_score: int | None = None
    gsoc_breakdown: dict[str, Any] | None = None
    llm_briefing: str | None = None
    status: TrackedIssueStatusType
    created_at: UtcDatetime


class BriefingResponse(BaseModel):
    issue_id: int
    issue_url: str
    llm_briefing: str
    model: str
    cached: bool = False