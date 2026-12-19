from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from app.services.diff_parser import ParsedDiff, ParsedFile
from app.services.rules import FindingDraft
from app.services.rules.complexity import run_complexity_rules
from app.services.rules.hygiene import run_hygiene_rules
from app.services.rules.secrets import run_secrets_rules
from app.services.rules.security import run_security_rules

RiskRating = Literal["Low", "Medium", "High"]

SEVERITY_WEIGHTS: dict[str, int] = {
    "critical": 25,
    "warning": 8,
    "info": 2,
}

_SEVERITY_SORT_RANK: dict[str, int] = {
    "critical": 0,
    "warning": 1,
    "info": 2,
}

RuleRunner = Callable[[ParsedFile], list[FindingDraft]]

RULE_RUNNERS: tuple[RuleRunner, ...] = (
    run_secrets_rules,
    run_security_rules,
    run_hygiene_rules,
    run_complexity_rules,
)


@dataclass
class AnalysisResult:
    findings: list[FindingDraft]
    risk_score: int
    risk_rating: RiskRating
    critical_count: int
    warning_count: int
    info_count: int


def rate_risk_score(score: int) -> RiskRating:
    if score <= 24:
        return "Low"
    if score <= 59:
        return "Medium"
    return "High"


def compute_risk_score(
    findings: list[FindingDraft],
    total_additions: int,
) -> tuple[int, RiskRating]:
    """Deterministically compute the 0-100 PR risk score and categorical rating."""
    score = 0
    for finding in findings:
        score += SEVERITY_WEIGHTS.get(finding.severity, 0)

    if total_additions > 800:
        score += 10
    elif total_additions > 300:
        score += 5

    capped = min(100, max(0, score))
    return capped, rate_risk_score(capped)


def analyze_diff(parsed_diff: ParsedDiff) -> AnalysisResult:
    """Run all static-analysis rule suites on added lines and compute PR risk score."""
    findings: list[FindingDraft] = []

    for parsed_file in parsed_diff.files:
        if parsed_file.is_binary:
            continue
        for runner in RULE_RUNNERS:
            findings.extend(runner(parsed_file))

    findings.sort(
        key=lambda item: (
            item.file_path,
            item.line_number,
            _SEVERITY_SORT_RANK.get(item.severity, 99),
            item.rule_id,
        )
    )

    critical_count = sum(1 for item in findings if item.severity == "critical")
    warning_count = sum(1 for item in findings if item.severity == "warning")
    info_count = sum(1 for item in findings if item.severity == "info")
    risk_score, risk_rating = compute_risk_score(findings, parsed_diff.total_additions)

    return AnalysisResult(
        findings=findings,
        risk_score=risk_score,
        risk_rating=risk_rating,
        critical_count=critical_count,
        warning_count=warning_count,
        info_count=info_count,
    )
