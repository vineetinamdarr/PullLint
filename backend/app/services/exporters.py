from datetime import datetime, timezone
from typing import Any

from app.config import settings
from app.models import Review, ReviewFinding

_SARIF_LEVEL_MAP: dict[str, str] = {
    "critical": "error",
    "warning": "warning",
    "info": "note",
}

_SEVERITY_RANK: dict[str, int] = {
    "critical": 0,
    "warning": 1,
    "info": 2,
}


def _format_utc_iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        aware = dt.replace(tzinfo=timezone.utc)
    else:
        aware = dt.astimezone(timezone.utc)
    return aware.isoformat().replace("+00:00", "Z")


def _sorted_findings(findings: list[ReviewFinding]) -> list[ReviewFinding]:
    return sorted(
        findings,
        key=lambda item: (
            _SEVERITY_RANK.get(item.severity, 99),
            item.file_path,
            item.line_number,
            item.rule_id,
        ),
    )


def _escape_md(text: str) -> str:
    return text.replace("|", "\\|").replace("\r", " ").replace("\n", " ").strip()


def export_sarif(review: Review) -> dict[str, Any]:
    """Export a review as a SARIF 2.1.0 report compatible with GitHub Code Scanning."""
    rules_by_id: dict[str, dict[str, Any]] = {}
    results: list[dict[str, Any]] = []

    for finding in _sorted_findings(list(review.findings)):
        level = _SARIF_LEVEL_MAP.get(finding.severity, "warning")
        if finding.rule_id not in rules_by_id:
            rules_by_id[finding.rule_id] = {
                "id": finding.rule_id,
                "name": finding.rule_id,
                "shortDescription": {"text": finding.message},
                "fullDescription": {"text": finding.suggestion},
                "defaultConfiguration": {"level": level},
                "properties": {
                    "category": finding.category,
                    "tags": ["pulllint", finding.category],
                },
            }

        result_entry: dict[str, Any] = {
            "ruleId": finding.rule_id,
            "level": level,
            "message": {"text": f"{finding.message} Fix: {finding.suggestion}"},
            "locations": [
                {
                    "physicalLocation": {
                        "artifactLocation": {"uri": finding.file_path},
                        "region": {"startLine": max(1, finding.line_number)},
                    }
                }
            ],
            "partialFingerprints": {
                "pulllint/v1": finding.fingerprint,
            },
        }
        if finding.is_suppressed:
            result_entry["suppressions"] = [
                {
                    "kind": "external",
                    "justification": finding.suppression_reason or "Suppressed in PullLint.",
                }
            ]
        results.append(result_entry)

    return {
        "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
        "version": "2.1.0",
        "runs": [
            {
                "tool": {
                    "driver": {
                        "name": "PullLint",
                        "version": settings.app_version,
                        "informationUri": "https://github.com/pulllint/pulllint",
                        "rules": list(rules_by_id.values()),
                    }
                },
                "results": results,
                "properties": {
                    "reviewId": review.id,
                    "title": review.title,
                    "riskScore": review.risk_score,
                    "riskRating": review.risk_rating,
                    "policyPassed": review.policy_passed,
                    "failOnRiskScore": review.fail_on_risk_score,
                },
            }
        ],
    }


def export_markdown(review: Review, max_findings: int = 25) -> str:
    """Export a review as a crisp Markdown PR comment summary."""
    active_findings = _sorted_findings([f for f in review.findings if not f.is_suppressed])
    suppressed_count = sum(1 for f in review.findings if f.is_suppressed)

    policy_label = "PASS" if review.policy_passed else "FAIL"
    if review.fail_on_risk_score is not None:
        policy_label = f"{policy_label} (threshold: < {review.fail_on_risk_score})"

    lines: list[str] = [
        f"## PullLint Review — {_escape_md(review.title)}",
        "",
        "| Metric | Value |",
        "| --- | --- |",
        f"| **Risk Score** | **{review.risk_score}/100** ({review.risk_rating}) |",
        f"| **Policy Status** | `{policy_label}` |",
        f"| **Changes** | {review.total_files} files (`+{review.total_additions}` / `-{review.total_deletions}`) |",
        (
            f"| **Active Findings** | {review.critical_count} critical · "
            f"{review.warning_count} warning · {review.info_count} info |"
        ),
    ]
    if suppressed_count > 0:
        lines.append(f"| **Suppressed** | {suppressed_count} muted |")

    if not active_findings:
        lines.extend(["", "No active static-analysis findings detected on added lines."])
        return "\n".join(lines) + "\n"

    shown = active_findings[:max_findings]
    lines.extend(
        [
            "",
            "### Top Findings",
            "",
            "| Severity | Rule | Location | Message |",
            "| --- | --- | --- | --- |",
        ]
    )
    for finding in shown:
        location = f"`{_escape_md(finding.file_path)}:{finding.line_number}`"
        lines.append(
            f"| `{finding.severity}` | `{finding.rule_id}` | {location} | {_escape_md(finding.message)} |"
        )

    if len(active_findings) > len(shown):
        remaining = len(active_findings) - len(shown)
        lines.extend(["", f"_...and {remaining} more active finding(s)._"])

    return "\n".join(lines) + "\n"


def export_json(review: Review) -> dict[str, Any]:
    """Export a review as a clean machine-readable JSON document."""
    sorted_items = _sorted_findings(list(review.findings))
    suppressed_count = sum(1 for item in sorted_items if item.is_suppressed)
    active_count = len(sorted_items) - suppressed_count

    return {
        "schema_version": "1.0",
        "tool": {
            "name": "PullLint",
            "version": settings.app_version,
        },
        "review": {
            "id": review.id,
            "source_type": review.source_type,
            "title": review.title,
            "pr_url": review.pr_url,
            "repo_owner": review.repo_owner,
            "repo_name": review.repo_name,
            "pr_number": review.pr_number,
            "pr_author": review.pr_author,
            "pr_state": review.pr_state,
            "pr_base_branch": review.pr_base_branch,
            "pr_head_branch": review.pr_head_branch,
            "risk_score": review.risk_score,
            "risk_rating": review.risk_rating,
            "policy_passed": review.policy_passed,
            "fail_on_risk_score": review.fail_on_risk_score,
            "total_files": review.total_files,
            "total_additions": review.total_additions,
            "total_deletions": review.total_deletions,
            "created_at": _format_utc_iso(review.created_at),
        },
        "summary": {
            "active_findings": active_count,
            "suppressed_findings": suppressed_count,
            "critical_count": review.critical_count,
            "warning_count": review.warning_count,
            "info_count": review.info_count,
        },
        "findings": [
            {
                "id": item.id,
                "rule_id": item.rule_id,
                "severity": item.severity,
                "category": item.category,
                "file_path": item.file_path,
                "line_number": item.line_number,
                "line_content": item.line_content,
                "message": item.message,
                "suggestion": item.suggestion,
                "fingerprint": item.fingerprint,
                "is_suppressed": item.is_suppressed,
                "suppression_reason": item.suppression_reason,
            }
            for item in sorted_items
        ],
    }