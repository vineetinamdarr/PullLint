import hashlib
import hmac
import json

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import WebhookDelivery
from app.schemas import WebhookResponse
from app.services.audit import record_audit_event
from app.services.jobs import create_review_job, execute_review_job_async, get_session_factory

router = APIRouter(prefix="/api/v1/webhooks", tags=["webhooks"])

_SUPPORTED_PR_ACTIONS = frozenset({"opened", "synchronize", "reopened"})


def _verify_github_signature(secret: str, raw_body: bytes, signature_header: str | None) -> bool:
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    expected = f"sha256={digest}"
    return hmac.compare_digest(expected, signature_header.strip())


@router.post("/github", response_model=WebhookResponse)
async def github_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    x_github_event: str | None = Header(default=None, alias="X-GitHub-Event"),
    x_github_delivery: str | None = Header(default=None, alias="X-GitHub-Delivery"),
    x_hub_signature_256: str | None = Header(default=None, alias="X-Hub-Signature-256"),
    db: Session = Depends(get_db),
    session_factory=Depends(get_session_factory),
):
    """Receive GitHub pull_request webhooks with HMAC-SHA256 verification and idempotency."""
    secret = settings.github_webhook_secret
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GITHUB_WEBHOOK_SECRET is not configured on the server.",
        )

    raw_body = await request.body()
    if not _verify_github_signature(secret, raw_body, x_hub_signature_256):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-Hub-Signature-256 signature.",
        )

    event_name = (x_github_event or "").strip().lower()
    if event_name == "ping":
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=WebhookResponse(
                status="pong",
                delivery_id=x_github_delivery,
            ).model_dump(),
        )

    if event_name != "pull_request":
        return JSONResponse(
            status_code=status.HTTP_202_ACCEPTED,
            content=WebhookResponse(
                status="ignored",
                delivery_id=x_github_delivery,
                reason=f"Unsupported event '{event_name or 'unknown'}'.",
            ).model_dump(),
        )

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid JSON webhook payload.",
        ) from exc

    action = str(payload.get("action") or "").strip().lower()
    if action not in _SUPPORTED_PR_ACTIONS:
        return JSONResponse(
            status_code=status.HTTP_202_ACCEPTED,
            content=WebhookResponse(
                status="ignored",
                delivery_id=x_github_delivery,
                reason=f"Ignoring pull_request action '{action}'.",
            ).model_dump(),
        )

    delivery_id = x_github_delivery.strip() if x_github_delivery else None
    if delivery_id:
        existing = (
            db.query(WebhookDelivery)
            .filter(WebhookDelivery.delivery_id == delivery_id)
            .first()
        )
        if existing is not None:
            return JSONResponse(
                status_code=status.HTTP_200_OK,
                content=WebhookResponse(
                    status="duplicate",
                    delivery_id=delivery_id,
                    job_id=existing.job_id,
                ).model_dump(),
            )

    pr_obj = payload.get("pull_request") or {}
    pr_url = pr_obj.get("html_url")
    if not isinstance(pr_url, str) or not pr_url.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook payload missing pull_request.html_url.",
        )

    sender = (payload.get("sender") or {}).get("login") or "github-webhook"
    job = create_review_job(
        db,
        source_type="github",
        pr_url=pr_url.strip(),
        title=pr_obj.get("title"),
        actor=f"webhook:{sender}",
        delivery_id=delivery_id,
    )
    if delivery_id:
        db.add(
            WebhookDelivery(
                delivery_id=delivery_id,
                event=event_name,
                action=action,
                job_id=job.id,
            )
        )
    record_audit_event(
        db,
        action="webhook.received",
        resource_type="job",
        resource_id=job.id,
        actor=f"webhook:{sender}",
        details=f"event={event_name} action={action} delivery={delivery_id or 'none'}",
    )
    db.commit()
    db.refresh(job)

    background_tasks.add_task(execute_review_job_async, job.id, session_factory)

    return JSONResponse(
        status_code=status.HTTP_202_ACCEPTED,
        content=WebhookResponse(
            status="accepted",
            delivery_id=delivery_id,
            job_id=job.id,
            pr_url=pr_url.strip(),
        ).model_dump(),
    )
