from sqlalchemy.orm import Session

from app.models import AuditLog


def record_audit_event(
    db: Session,
    *,
    action: str,
    resource_type: str,
    resource_id: str | int,
    actor: str = "anonymous",
    details: str | None = None,
) -> AuditLog:
    """Append an audit log entry inside the active database transaction."""
    entry = AuditLog(
        action=action,
        actor=actor or "anonymous",
        resource_type=resource_type,
        resource_id=str(resource_id),
        details=details,
    )
    db.add(entry)
    return entry
