from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_
from sqlalchemy.orm import Session, selectinload

from app.config import settings
from app.db import get_db
from app.models import Review, ReviewFile, ReviewFinding
from app.schemas import (
    DeleteReviewResponse,
    DiffReviewRequest,
    GitHubReviewRequest,
    ReviewDetailSchema,
    ReviewSummarySchema,
)
from app.services.diff_parser import ParsedDiff, parse_diff
from app.services.github_client import GitHubClientError, fetch_pull_request
from app.services.rule_engine import AnalysisResult, analyze_diff

router = APIRouter(prefix="/api/v1", tags=["reviews"])


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _persist_review(
    db: Session,
    *,
    source_type: str,
    title: str,
    raw_diff: str,
    parsed: ParsedDiff,
    analysis: AnalysisResult,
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
            )
        )

    db.commit()

    saved = (
        db.query(Review)
        .options(selectinload(Review.files), selectinload(Review.findings))
        .filter(Review.id == review.id)
        .one()
    )
    return saved


@router.post(
    "/reviews/github",
    response_model=ReviewDetailSchema,
    status_code=status.HTTP_201_CREATED,
)
async def create_github_review(
    payload: GitHubReviewRequest,
    db: Session = Depends(get_db),
) -> Review:
    """Fetch a public (or token-accessible) GitHub PR, analyze it, and save the review."""
    try:
        pr_data = await fetch_pull_request(payload.pr_url)
    except GitHubClientError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

    parsed = parse_diff(pr_data.diff_text)
    analysis = analyze_diff(parsed)

    return _persist_review(
        db,
        source_type="github",
        title=pr_data.title,
        raw_diff=pr_data.diff_text,
        parsed=parsed,
        analysis=analysis,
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
) -> Review:
    """Analyze a pasted unified git diff payload and save the review."""
    if len(payload.diff_text.encode("utf-8")) > settings.max_diff_size_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=(
                "Diff payload exceeds maximum allowed size of "
                f"{settings.max_diff_size_bytes // (1024 * 1024)} MB."
            ),
        )

    parsed = parse_diff(payload.diff_text)
    if not parsed.files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "No valid unified diff content found. Include standard headers such as "
                "'diff --git a/... b/...' or '---'/'+++' with '@@ ... @@' hunks."
            ),
        )

    analysis = analyze_diff(parsed)
    title = payload.title or "Pasted Unified Diff"

    return _persist_review(
        db,
        source_type="diff",
        title=title,
        raw_diff=payload.diff_text,
        parsed=parsed,
        analysis=analysis,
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
) -> DeleteReviewResponse:
    """Delete a saved review and all associated files and findings."""
    review = db.query(Review).filter(Review.id == review_id).first()
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {review_id} not found.",
        )
    db.delete(review)
    db.commit()
    return DeleteReviewResponse(deleted=True, id=review_id)
