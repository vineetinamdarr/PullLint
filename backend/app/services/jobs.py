from datetime import datetime, timezone
from typing import Any
import uuid

from sqlalchemy.orm import Session, selectinload

from app.config import settings
from app.db import SessionLocal
from app.models import Review, ReviewFile, ReviewFinding, ReviewJob
from app.services.audit import record_audit_event
from app.services.diff_parser import ParsedDiff, parse_diff
from app.services.github_client import GitHubClientError, fetch_pull_request
from app.services.policy import PolicyError, load_policy
from app.services.rule_engine import AnalysisResult, analyze_diff


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def get_session_factory():
    """FastAPI dependency returning the active SQLAlchemy session factory."""
    return SessionLocal


def persist_review(
    db: Session,
    *,
    source_type: str,
    title: str,
    raw_diff: str,
    parsed: ParsedDiff,
    analysis: AnalysisResult,
    policy_yaml: str | None = None,
    actor: str = "anonymous",
    pr_url: str | None = None,
    repo_owner: str | None = None,
    repo_name: str | None = None,
    pr_number: int | None = None,
    pr_author: str | None = None,
    pr_state: str | None = None,
    pr_base_branch: str | None = None,
    pr_head_branch: str | None = None,
    pr_body: str | None = None,
) -> Review:
    """Persist a review with files, findings, and audit entry atomically."""
    review = Review(
        source_type=source_type,
        title=title,
        pr_url=pr_url,
        repo_owner=repo_owner,
        repo_name=repo_name,
        pr_number=pr_number,
        pr_author=pr_author,
        pr_state=pr_state,
        pr_base_branch=pr_base_branch,
        pr_head_branch=pr_head_branch,
        pr_body=pr_body,
        raw_diff=raw_diff,
        risk_score=analysis.risk_score,
        risk_rating=analysis.risk_rating,
        total_files=parsed.total_files,
        total_additions=parsed.total_additions,
        total_deletions=parsed.total_deletions,
        critical_count=analysis.critical_count,
        warning_count=analysis.warning_count,
        info_count=analysis.info_count,
        policy_yaml=policy_yaml,
        policy_passed=analysis.policy_passed,
        fail_on_risk_score=analysis.fail_on_risk_score,
    )
    db.add(review)
    db.flush()

    file_id_by_path: dict[str, int] = {}
    for parsed_file in parsed.files:
        review_file = ReviewFile(
            review_id=review.id,
            old_path=parsed_file.old_path,
            new_path=parsed_file.new_path,
            display_path=parsed_file.display_path,
            status=parsed_file.status,
            additions=parsed_file.additions,
            deletions=parsed_file.deletions,
            is_binary=parsed_file.is_binary,
            hunks=[hunk.to_dict() for hunk in parsed_file.hunks],
        )
        db.add(review_file)
        db.flush()
        file_id_by_path[parsed_file.display_path] = review_file.id

    for finding in analysis.findings:
        db.add(
            ReviewFinding(
                review_id=review.id,
                file_id=file_id_by_path.get(finding.file_path),
                rule_id=finding.rule_id,
                severity=finding.severity,
                category=finding.category,
                file_path=finding.file_path,
                line_number=finding.line_number,
                line_content=finding.line_content,
                message=finding.message,
                suggestion=finding.suggestion,
                fingerprint=finding.fingerprint,
                is_suppressed=False,
                suppression_reason=None,
            )
        )

    record_audit_event(
        db,
        action="review.created",
        resource_type="review",
        resource_id=review.id,
        actor=actor,
        details=f"source={source_type} title={title} score={analysis.risk_score}",
    )
    db.commit()

    return (
        db.query(Review)
        .options(selectinload(Review.files), selectinload(Review.findings))
        .filter(Review.id == review.id)
        .one()
    )


def create_review_job(
    db: Session,
    *,
    source_type: str,
    pr_url: str | None = None,
    title: str | None = None,
    diff_text: str | None = None,
    policy_yaml: str | None = None,
    actor: str = "anonymous",
    delivery_id: str | None = None,
) -> ReviewJob:
    """Create and persist a queued ReviewJob with an audit trail entry."""
    job = ReviewJob(
        id=str(uuid.uuid4()),
        source_type=source_type,
        status="queued",
        progress=0,
        stage="queued",
        pr_url=pr_url,
        title=title,
        diff_text=diff_text,
        policy_yaml=policy_yaml,
        actor=actor,
        delivery_id=delivery_id,
        created_at=_utcnow(),
        updated_at=_utcnow(),
    )
    db.add(job)
    record_audit_event(
        db,
        action="job.enqueued",
        resource_type="job",
        resource_id=job.id,
        actor=actor,
        details=f"source={source_type}" + (f" pr_url={pr_url}" if pr_url else ""),
    )
    return job


def _update_job(
    db: Session,
    job: ReviewJob,
    *,
    status: str | None = None,
    progress: int | None = None,
    stage: str | None = None,
    review_id: int | None = None,
    error_message: str | None = None,
) -> None:
    if status is not None:
        job.status = status
    if progress is not None:
        job.progress = progress
    if stage is not None:
        job.stage = stage
    if review_id is not None:
        job.review_id = review_id
    if error_message is not None:
        job.error_message = error_message
    job.updated_at = _utcnow()
    db.commit()


async def execute_review_job_async(job_id: str, session_factory=SessionLocal) -> None:
    """Execute a queued ReviewJob asynchronously and update progress stages in DB."""
    db: Session = session_factory()
    try:
        job = db.query(ReviewJob).filter(ReviewJob.id == job_id).first()
        if job is None:
            return

        if job.source_type == "github":
            _update_job(db, job, status="running", progress=20, stage="fetching_pr")
            assert job.pr_url is not None
            pr_data = await fetch_pull_request(job.pr_url, cache_db=db)
            raw_diff = pr_data.diff_text
            title = job.title or pr_data.title
            policy_source = job.policy_yaml or pr_data.policy_yaml
            pr_meta: dict[str, Any] = {
                "pr_url": pr_data.html_url,
                "repo_owner": pr_data.owner,
                "repo_name": pr_data.repo,
                "pr_number": pr_data.pr_number,
                "pr_author": pr_data.author,
                "pr_state": pr_data.state,
                "pr_base_branch": pr_data.base_branch,
                "pr_head_branch": pr_data.head_branch,
                "pr_body": pr_data.body,
            }
        else:
            _update_job(db, job, status="running", progress=25, stage="validating_diff")
            raw_diff = job.diff_text or ""
            if len(raw_diff.encode("utf-8")) > settings.max_diff_size_bytes:
                raise ValueError(
                    "Diff payload exceeds maximum allowed size of "
                    f"{settings.max_diff_size_bytes // (1024 * 1024)} MB."
                )
            title = job.title or "Pasted Unified Diff"
            policy_source = job.policy_yaml
            pr_meta = {}

        policy = load_policy(policy_source)

        _update_job(db, job, progress=50, stage="parsing_diff")
        parsed = parse_diff(raw_diff)
        if job.source_type == "diff" and not parsed.files:
            raise ValueError(
                "No valid unified diff content found. Include standard headers such as "
                "'diff --git a/... b/...' or '---'/'+++' with '@@ ... @@' hunks."
            )

        _update_job(db, job, progress=75, stage="running_rules")
        analysis = analyze_diff(parsed, policy=policy)

        _update_job(db, job, progress=90, stage="persisting")
        saved = persist_review(
            db,
            source_type=job.source_type,
            title=title,
            raw_diff=raw_diff,
            parsed=parsed,
            analysis=analysis,
            policy_yaml=policy.raw_yaml,
            actor=job.actor,
            **pr_meta,
        )
        _update_job(db, job, status="completed", progress=100, stage="completed", review_id=saved.id)
    except (GitHubClientError, PolicyError, ValueError) as exc:
        db.rollback()
        job = db.query(ReviewJob).filter(ReviewJob.id == job_id).first()
        if job is not None:
            message = exc.message if isinstance(exc, GitHubClientError) else str(exc)
            _update_job(db, job, status="failed", stage="failed", error_message=message)
    except Exception as exc:  # pragma: no cover - defensive guard
        db.rollback()
        job = db.query(ReviewJob).filter(ReviewJob.id == job_id).first()
        if job is not None:
            _update_job(db, job, status="failed", stage="failed", error_message=str(exc))
    finally:
        db.close()
