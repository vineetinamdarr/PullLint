from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from app.services.diff_parser import ParsedDiff, ParsedFile
from app.services.policy import PolicyConfig
from app.services.rules import FindingDraft
from app.services.rules.ast_checks import run_ast_rules
from app.services.rules.complexity import run_complexity_rules
from app.services.rules.dependencies import run_dependency_diff_rules, run_dependency_rules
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
    run_ast_rules,
    run_dependency_rules,
)


@dataclass
class AnalysisResult:
    findings: list[FindingDraft]
    risk_score: int
    risk_rating: RiskRating
    critical_count: int
    warning_count: int
    info_count: int
    policy_passed: bool = True
    fail_on_risk_score: int | None = None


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


def compute_review_metrics(
    severities: list[str],
    total_additions: int,
    fail_on_risk_score: int | None = None,
) -> tuple[int, RiskRating, int, int, int, bool]:
    """Recompute counts, score, rating, and policy status from active severities."""
    critical_count = sum(1 for sev in severities if sev == "critical")
    warning_count = sum(1 for sev in severities if sev == "warning")
    info_count = sum(1 for sev in severities if sev == "info")

    score = (
        critical_count * SEVERITY_WEIGHTS["critical"]
        + warning_count * SEVERITY_WEIGHTS["warning"]
        + info_count * SEVERITY_WEIGHTS["info"]
    )
    if total_additions > 800:
        score += 10
    elif total_additions > 300:
        score += 5

    capped = min(100, max(0, score))
    rating = rate_risk_score(capped)
    policy_passed = True if fail_on_risk_score is None else capped < fail_on_risk_score
    return capped, rating, critical_count, warning_count, info_count, policy_passed


def analyze_diff(
    parsed_diff: ParsedDiff,
    policy: PolicyConfig | None = None,
) -> AnalysisResult:
    """Run all static-analysis rule suites on added lines, apply policy, and score risk."""
    active_policy = policy or PolicyConfig()
    raw_findings: list[FindingDraft] = []

    for parsed_file in parsed_diff.files:
        if parsed_file.is_binary:
            continue
        if active_policy.should_ignore_path(parsed_file.display_path):
            continue
        for runner in RULE_RUNNERS:
            raw_findings.extend(runner(parsed_file))

    for diff_finding in run_dependency_diff_rules(parsed_diff):
        if not active_policy.should_ignore_path(diff_finding.file_path):
            raw_findings.append(diff_finding)

    regex_security_lines = {
        (item.file_path, item.line_number)
        for item in raw_findings
        if item.rule_id in {"SEC001", "SEC003"}
    }

    findings: list[FindingDraft] = []
    for item in raw_findings:
        # Avoid double-scoring single-line eval/exec/shell=True already caught by regex rules;
        # AST003 still fires on __import__, builtins.*, and multi-line call chains.
        if item.rule_id == "AST003" and (item.file_path, item.line_number) in regex_security_lines:
            continue
        adjusted = active_policy.apply_to_finding(item)
        if adjusted is None:
            continue
        findings.append(adjusted.with_fingerprint())

    findings.sort(
        key=lambda item: (
            item.file_path,
            item.line_number,
            _SEVERITY_SORT_RANK.get(item.severity, 99),
            item.rule_id,
        )
    )

    (
        risk_score,
        risk_rating,
        critical_count,
        warning_count,
        info_count,
        policy_passed,
    ) = compute_review_metrics(
        [item.severity for item in findings],
        parsed_diff.total_additions,
        fail_on_risk_score=active_policy.fail_on_risk_score,
    )

    return AnalysisResult(
        findings=findings,
        risk_score=risk_score,
        risk_rating=risk_rating,
        critical_count=critical_count,
        warning_count=warning_count,
        info_count=info_count,
        policy_passed=policy_passed,
        fail_on_risk_score=active_policy.fail_on_risk_score,
    )
