import asyncio
import json
from datetime import timezone
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from fastapi.responses import JSONResponse, PlainTextResponse, StreamingResponse
from sqlalchemy import or_
from sqlalchemy.orm import Session, selectinload

from app.auth import require_api_key
from app.config import settings
from app.db import get_db
from app.models import AuditLog, Review, ReviewFinding, ReviewJob
from app.schemas import (
    AuditLogSchema,
    DeleteReviewResponse,
    DiffReviewRequest,
    GitHubReviewRequest,
    ReviewDetailSchema,
    ReviewJobCreateRequest,
    ReviewJobSchema,
    ReviewSummarySchema,
    SuppressFindingRequest,
    SuppressFindingResponse,
)
from app.services.audit import record_audit_event
from app.services.diff_parser import parse_diff
from app.services.exporters import export_json, export_markdown, export_sarif
from app.services.github_client import GitHubClientError, fetch_pull_request
from app.services.jobs import (
    create_review_job,
    execute_review_job_async,
    get_session_factory,
    persist_review,
)
from app.services.policy import PolicyError, load_policy
from app.services.rule_engine import analyze_diff, compute_review_metrics

router = APIRouter(
    prefix="/api/v1",
    tags=["reviews"],
    dependencies=[Depends(require_api_key)],
)


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _format_utc_iso(dt) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        aware = dt.replace(tzinfo=timezone.utc)
    else:
        aware = dt.astimezone(timezone.utc)
    return aware.isoformat().replace("+00:00", "Z")


def _serialize_job_event(job: ReviewJob) -> dict[str, object]:
    return {
        "id": job.id,
        "source_type": job.source_type,
        "status": job.status,
        "progress": job.progress,
        "stage": job.stage,
        "review_id": job.review_id,
        "error_message": job.error_message,
        "updated_at": _format_utc_iso(job.updated_at),
    }


@router.post(
    "/reviews/jobs",
    response_model=ReviewJobSchema,
    status_code=status.HTTP_202_ACCEPTED,
)
async def enqueue_review_job(
    payload: ReviewJobCreateRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    session_factory=Depends(get_session_factory),
    actor: str = Depends(require_api_key),
) -> ReviewJob:
    """Enqueue an asynchronous PR or raw-diff review job."""
    source_type = payload.source_type
    if source_type is None:
        if payload.pr_url:
            source_type = "github"
        elif payload.diff_text:
            source_type = "diff"
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Provide either 'pr_url' (GitHub PR) or 'diff_text' (raw diff).",
            )

    if source_type == "github" and not payload.pr_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="'pr_url' is required when source_type is 'github'.",
        )
    if source_type == "diff" and (not payload.diff_text or not payload.diff_text.strip()):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="'diff_text' is required when source_type is 'diff'.",
        )

    job = create_review_job(
        db,
        source_type=source_type,
        pr_url=payload.pr_url if source_type == "github" else None,
        title=payload.title,
        diff_text=payload.diff_text if source_type == "diff" else None,
        policy_yaml=payload.policy_yaml,
        actor=actor,
    )
    db.commit()
    db.refresh(job)

    background_tasks.add_task(execute_review_job_async, job.id, session_factory)
    return job


@router.get("/reviews/jobs/{job_id}", response_model=ReviewJobSchema)
def get_review_job(
    job_id: str,
    db: Session = Depends(get_db),
) -> ReviewJob:
    """Retrieve the current status, progress, and stage of a background review job."""
    job = db.query(ReviewJob).filter(ReviewJob.id == job_id).first()
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review job '{job_id}' not found.",
        )
    return job


@router.get("/reviews/jobs/{job_id}/stream")
async def stream_review_job(
    job_id: str,
    session_factory=Depends(get_session_factory),
) -> StreamingResponse:
    """Stream Server-Sent Events (SSE) progress updates until job completion or failure."""
    probe_db: Session = session_factory()
    try:
        exists = probe_db.query(ReviewJob.id).filter(ReviewJob.id == job_id).first() is not None
    finally:
        probe_db.close()

    if not exists:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review job '{job_id}' not found.",
        )

    async def event_generator():
        last_signature: tuple[str, int, str] | None = None
        max_polls = 400  # ~60s max stream window

        for _ in range(max_polls):
            db: Session = session_factory()
            try:
                job = db.query(ReviewJob).filter(ReviewJob.id == job_id).first()
                if job is None:
                    yield "event: failed\ndata: {\"error_message\":\"Job disappeared\"}\n\n"
                    return
                signature = (job.status, job.progress, job.stage)
                payload = _serialize_job_event(job)
                terminal = job.status in {"completed", "failed"}
            finally:
                db.close()

            if signature != last_signature:
                last_signature = signature
                event_name = job.status if terminal else "progress"
                yield f"event: {event_name}\ndata: {json.dumps(payload)}\n\n"

            if terminal:
                return

            await asyncio.sleep(0.15)

        yield "event: timeout\ndata: {\"status\":\"timeout\"}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post(
    "/reviews/github",
    response_model=ReviewDetailSchema,
    status_code=status.HTTP_201_CREATED,
)
async def create_github_review(
    payload: GitHubReviewRequest,
    db: Session = Depends(get_db),
    actor: str = Depends(require_api_key),
) -> Review:
    """Fetch a public (or token-accessible) GitHub PR, auto-load .pulllint.yml, analyze, and save."""
    try:
        pr_data = await fetch_pull_request(payload.pr_url, cache_db=db)
    except GitHubClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    try:
        policy = load_policy(pr_data.policy_yaml)
    except PolicyError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid repository .pulllint.yml policy: {exc}",
        ) from exc

    parsed = parse_diff(pr_data.diff_text)
    analysis = analyze_diff(parsed, policy=policy)

    return persist_review(
        db,
        source_type="github",
        title=pr_data.title,
        raw_diff=pr_data.diff_text,
        parsed=parsed,
        analysis=analysis,
        policy_yaml=policy.raw_yaml,
        actor=actor,
        pr_url=pr_data.html_url,
        repo_owner=pr_data.owner,
        repo_name=pr_data.repo,
        pr_number=pr_data.pr_number,
        pr_author=pr_data.author,
        pr_state=pr_data.state,
        pr_base_branch=pr_data.base_branch,
        pr_head_branch=pr_data.head_branch,
        pr_body=pr_data.body,
    )


@router.post(
    "/reviews/diff",
    response_model=ReviewDetailSchema,
    status_code=status.HTTP_201_CREATED,
)
def create_diff_review(
    payload: DiffReviewRequest,
    db: Session = Depends(get_db),
    actor: str = Depends(require_api_key),
) -> Review:
    """Analyze a pasted unified git diff payload (with optional policy_yaml) and save."""
    if len(payload.diff_text.encode("utf-8")) > settings.max_diff_size_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=(
                "Diff payload exceeds maximum allowed size of "
                f"{settings.max_diff_size_bytes // (1024 * 1024)} MB."
            ),
        )

    try:
        policy = load_policy(payload.policy_yaml)
    except PolicyError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid policy_yaml: {exc}",
        ) from exc

    parsed = parse_diff(payload.diff_text)
    if not parsed.files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "No valid unified diff content found. Include standard headers such as "
                "'diff --git a/... b/...' or '---'/'+++' with '@@ ... @@' hunks."
            ),
        )

    analysis = analyze_diff(parsed, policy=policy)
    title = payload.title or "Pasted Unified Diff"

    return persist_review(
        db,
        source_type="diff",
        title=title,
        raw_diff=payload.diff_text,
        parsed=parsed,
        analysis=analysis,
        policy_yaml=policy.raw_yaml,
        actor=actor,
    )


@router.get("/reviews", response_model=list[ReviewSummarySchema])
def list_reviews(
    search: str | None = Query(default=None, max_length=200),
    min_risk: int | None = Query(default=None, ge=0, le=100),
    db: Session = Depends(get_db),
) -> list[Review]:
    """List saved reviews (newest first) with optional search and minimum risk filters."""
    query = db.query(Review)

    if search is not None and search.strip():
        pattern = f"%{_escape_like(search.strip())}%"
        query = query.filter(
            or_(
                Review.title.ilike(pattern, escape="\\"),
                Review.pr_url.ilike(pattern, escape="\\"),
                Review.repo_owner.ilike(pattern, escape="\\"),
                Review.repo_name.ilike(pattern, escape="\\"),
                Review.pr_author.ilike(pattern, escape="\\"),
            )
        )

    if min_risk is not None:
        query = query.filter(Review.risk_score >= min_risk)

    return query.order_by(Review.created_at.desc(), Review.id.desc()).all()


@router.get("/reviews/{review_id}", response_model=ReviewDetailSchema)
def get_review(
    review_id: int,
    db: Session = Depends(get_db),
) -> Review:
    """Retrieve a single saved review with parsed files, hunks, and findings."""
    review = (
        db.query(Review)
        .options(selectinload(Review.files), selectinload(Review.findings))
        .filter(Review.id == review_id)
        .first()
    )
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {review_id} not found.",
        )
    return review


@router.delete("/reviews/{review_id}", response_model=DeleteReviewResponse)
def delete_review(
    review_id: int,
    db: Session = Depends(get_db),
    actor: str = Depends(require_api_key),
) -> DeleteReviewResponse:
    """Delete a saved review and all associated files and findings."""
    review = db.query(Review).filter(Review.id == review_id).first()
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {review_id} not found.",
        )
    title = review.title
    db.delete(review)
    record_audit_event(
        db,
        action="review.deleted",
        resource_type="review",
        resource_id=review_id,
        actor=actor,
        details=f"title={title}",
    )
    db.commit()
    return DeleteReviewResponse(deleted=True, id=review_id)


@router.patch(
    "/findings/{finding_id}/suppress",
    response_model=SuppressFindingResponse,
)
def suppress_finding(
    finding_id: int,
    payload: SuppressFindingRequest,
    db: Session = Depends(get_db),
    actor: str = Depends(require_api_key),
) -> SuppressFindingResponse:
    """Mute or unmute a finding without deleting history and recalculate review risk."""
    finding = db.query(ReviewFinding).filter(ReviewFinding.id == finding_id).first()
    if finding is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Finding {finding_id} not found.",
        )

    finding.is_suppressed = payload.is_suppressed
    finding.suppression_reason = payload.suppression_reason if payload.is_suppressed else None
    db.flush()

    review = (
        db.query(Review)
        .options(selectinload(Review.findings))
        .filter(Review.id == finding.review_id)
        .one()
    )
    active_severities = [item.severity for item in review.findings if not item.is_suppressed]
    (
        review.risk_score,
        review.risk_rating,
        review.critical_count,
        review.warning_count,
        review.info_count,
        review.policy_passed,
    ) = compute_review_metrics(
        active_severities,
        review.total_additions,
        fail_on_risk_score=review.fail_on_risk_score,
    )

    record_audit_event(
        db,
        action="finding.suppressed" if payload.is_suppressed else "finding.unsuppressed",
        resource_type="finding",
        resource_id=finding.id,
        actor=actor,
        details=(
            f"review_id={review.id} rule={finding.rule_id} "
            f"reason={finding.suppression_reason or ''}".strip()
        ),
    )

    db.commit()
    db.refresh(finding)
    db.refresh(review)

    return SuppressFindingResponse(
        id=finding.id,
        file_id=finding.file_id,
        review_id=review.id,
        rule_id=finding.rule_id,
        severity=finding.severity,  # type: ignore[arg-type]
        category=finding.category,  # type: ignore[arg-type]
        file_path=finding.file_path,
        line_number=finding.line_number,
        line_content=finding.line_content,
        message=finding.message,
        suggestion=finding.suggestion,
        fingerprint=finding.fingerprint,
        is_suppressed=finding.is_suppressed,
        suppression_reason=finding.suppression_reason,
        review_risk_score=review.risk_score,
        review_risk_rating=review.risk_rating,  # type: ignore[arg-type]
        review_policy_passed=review.policy_passed,
        review_critical_count=review.critical_count,
        review_warning_count=review.warning_count,
        review_info_count=review.info_count,
    )


@router.get("/reviews/{review_id}/export")
def export_review(
    review_id: int,
    export_format: Literal["sarif", "markdown", "json"] = Query(
        alias="format",
        description="Output format: sarif, markdown, or json.",
    ),
    db: Session = Depends(get_db),
) -> Response:
    """Export a saved review in SARIF 2.1.0, Markdown PR comment, or JSON format."""
    review = (
        db.query(Review)
        .options(selectinload(Review.findings))
        .filter(Review.id == review_id)
        .first()
    )
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {review_id} not found.",
        )

    if export_format == "sarif":
        return JSONResponse(
            content=export_sarif(review),
            media_type="application/sarif+json",
            headers={
                "Content-Disposition": f'attachment; filename="pulllint-review-{review.id}.sarif.json"'
            },
        )
    if export_format == "markdown":
        return PlainTextResponse(
            content=export_markdown(review),
            media_type="text/markdown; charset=utf-8",
            headers={
                "Content-Disposition": f'attachment; filename="pulllint-review-{review.id}.md"'
            },
        )
    return JSONResponse(
        content=export_json(review),
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="pulllint-review-{review.id}.json"'
        },
    )


@router.get("/audit", response_model=list[AuditLogSchema])
def list_audit_logs(
    limit: int = Query(default=50, ge=1, le=200),
    db: Session = Depends(get_db),
) -> list[AuditLog]:
    """List recent audit trail entries (newest first)."""
    return (
        db.query(AuditLog)
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        .limit(limit)
        .all()
    )