import json

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import PullLintReview, User
from app.routes.auth import get_current_user
from app.schemas import (
    DeleteReviewResponse,
    PullLintReviewCreateRequest,
    PullLintReviewSchema,
)
from app.services.audit import record_audit_event

router = APIRouter(prefix="/api/reviews", tags=["reviews-history"])


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("", response_model=list[PullLintReviewSchema])
def list_user_reviews(
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PullLintReview]:
    """List saved reviews strictly owned by the authenticated user (newest first)."""
    query = db.query(PullLintReview).filter(PullLintReview.user_id == current_user.id)

    if q is not None and q.strip():
        pattern = f"%{_escape_like(q.strip())}%"
        query = query.filter(
            or_(
                PullLintReview.title.ilike(pattern, escape="\\"),
                PullLintReview.summary.ilike(pattern, escape="\\"),
                PullLintReview.pr_url_or_diff_hash.ilike(pattern, escape="\\"),
            )
        )

    return (
        query.order_by(PullLintReview.created_at.desc(), PullLintReview.id.desc())
        .offset(offset)
        .limit(limit)
        .all()
    )


@router.get("/{review_id}", response_model=PullLintReviewSchema)
def get_user_review(
    review_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PullLintReview:
    """Return a single saved review owned by current_user (404 otherwise)."""
    review = (
        db.query(PullLintReview)
        .filter(
            PullLintReview.id == review_id,
            PullLintReview.user_id == current_user.id,
        )
        .first()
    )
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {review_id} not found.",
        )
    return review


@router.post("", response_model=PullLintReviewSchema, status_code=status.HTTP_201_CREATED)
def save_user_review(
    payload: PullLintReviewCreateRequest,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PullLintReview:
    """Save a completed review for current_user.id, deduplicating on (user_id, pr_url_or_diff_hash)."""
    serialized_size = len(
        json.dumps(payload.review_output, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    )
    if serialized_size > settings.max_claim_item_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=(
                "review_output exceeds maximum allowed size of "
                f"{settings.max_claim_item_bytes} bytes."
            ),
        )

    existing = (
        db.query(PullLintReview)
        .filter(
            PullLintReview.user_id == current_user.id,
            PullLintReview.pr_url_or_diff_hash == payload.pr_url_or_diff_hash,
        )
        .first()
    )
    if existing is not None:
        response.status_code = status.HTTP_200_OK
        return existing

    review_row = PullLintReview(
        user_id=current_user.id,
        pr_url_or_diff_hash=payload.pr_url_or_diff_hash,
        title=payload.title,
        summary=payload.summary,
        review_output=payload.review_output,
    )
    try:
        with db.begin_nested():
            db.add(review_row)
            db.flush()
    except IntegrityError:
        existing = (
            db.query(PullLintReview)
            .filter(
                PullLintReview.user_id == current_user.id,
                PullLintReview.pr_url_or_diff_hash == payload.pr_url_or_diff_hash,
            )
            .one()
        )
        response.status_code = status.HTTP_200_OK
        return existing

    record_audit_event(
        db,
        action="history.saved",
        resource_type="pull_lint_review",
        resource_id=review_row.id,
        actor=f"user:{current_user.id}",
        details=f"title={review_row.title}",
    )
    db.commit()
    db.refresh(review_row)
    return review_row


@router.delete("/{review_id}", response_model=DeleteReviewResponse)
def delete_user_review(
    review_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DeleteReviewResponse:
    """Delete a saved review strictly owned by current_user (404 otherwise)."""
    review = (
        db.query(PullLintReview)
        .filter(
            PullLintReview.id == review_id,
            PullLintReview.user_id == current_user.id,
        )
        .first()
    )
    if review is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Review {review_id} not found.",
        )

    title = review.title
    db.delete(review)
    record_audit_event(
        db,
        action="history.deleted",
        resource_type="pull_lint_review",
        resource_id=review_id,
        actor=f"user:{current_user.id}",
        details=f"title={title}",
    )
    db.commit()
    return DeleteReviewResponse(deleted=True, id=review_id)
