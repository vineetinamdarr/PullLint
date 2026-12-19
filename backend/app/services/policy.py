from dataclasses import dataclass, field, replace
import re
from typing import Any

import yaml

from app.services.rules import FindingDraft, Severity, normalize_path

_VALID_SEVERITIES = frozenset({"critical", "warning", "info"})


class PolicyError(ValueError):
    """Raised when a .pulllint.yml policy document cannot be parsed or validated."""


def _glob_to_regex(pattern: str) -> re.Pattern[str]:
    """Translate a POSIX glob (including ** recursive segments) into a regex."""
    norm = normalize_path(pattern)
    if norm.startswith("/"):
        norm = norm[1:]

    regex_parts: list[str] = ["^"]
    i = 0
    length = len(norm)
    while i < length:
        ch = norm[i]
        if ch == "*":
            if i + 1 < length and norm[i + 1] == "*":
                if i + 2 < length and norm[i + 2] == "/":
                    regex_parts.append("(?:.*/)?")
                    i += 3
                    continue
                regex_parts.append(".*")
                i += 2
                continue
            regex_parts.append("[^/]*")
        elif ch == "?":
            regex_parts.append("[^/]")
        elif ch == "[":
            end = norm.find("]", i + 1)
            if end == -1:
                regex_parts.append(re.escape(ch))
            else:
                regex_parts.append(norm[i : end + 1])
                i = end
        else:
            regex_parts.append(re.escape(ch))
        i += 1
    regex_parts.append("$")
    return re.compile("".join(regex_parts))


@dataclass(frozen=True)
class PolicyConfig:
    """Validated repository policy loaded from .pulllint.yml or request override."""

    ignore_paths: tuple[str, ...] = ()
    severity_overrides: dict[str, Severity] = field(default_factory=dict)
    disabled_rules: frozenset[str] = frozenset()
    allowlist_patterns: tuple[str, ...] = ()
    fail_on_risk_score: int | None = None
    raw_yaml: str | None = None

    _ignore_regexes: tuple[re.Pattern[str], ...] = field(default=(), repr=False, compare=False)
    _allowlist_regexes: tuple[re.Pattern[str], ...] = field(default=(), repr=False, compare=False)

    def should_ignore_path(self, file_path: str) -> bool:
        norm = normalize_path(file_path)
        basename = norm.rsplit("/", 1)[-1]
        for pattern, regex in zip(self.ignore_paths, self._ignore_regexes):
            if regex.match(norm):
                return True
            # Bare filename patterns like "*.lock" also match nested files
            if "/" not in normalize_path(pattern) and regex.match(basename):
                return True
        return False

    def matches_allowlist(self, line_content: str) -> bool:
        return any(regex.search(line_content) for regex in self._allowlist_regexes)

    def apply_to_finding(self, finding: FindingDraft) -> FindingDraft | None:
        rule_key = finding.rule_id.strip().upper()
        if rule_key in self.disabled_rules:
            return None
        if self.matches_allowlist(finding.line_content):
            return None
        override = self.severity_overrides.get(rule_key)
        if override is not None and override != finding.severity:
            return replace(finding, severity=override)
        return finding

    def evaluate_policy_passed(self, risk_score: int) -> bool:
        if self.fail_on_risk_score is None:
            return True
        return risk_score < self.fail_on_risk_score

    def to_dict(self) -> dict[str, Any]:
        return {
            "ignore_paths": list(self.ignore_paths),
            "severity_overrides": dict(self.severity_overrides),
            "disabled_rules": sorted(self.disabled_rules),
            "allowlist_patterns": list(self.allowlist_patterns),
            "fail_on_risk_score": self.fail_on_risk_score,
        }


def _expect_str_list(data: dict[str, Any], key: str) -> tuple[str, ...]:
    raw = data.get(key)
    if raw is None:
        return ()
    if not isinstance(raw, list) or not all(isinstance(item, str) for item in raw):
        raise PolicyError(f"Policy field '{key}' must be a list of strings.")
    return tuple(item.strip() for item in raw if item.strip())


def load_policy(policy_yaml: str | None) -> PolicyConfig:
    """Parse and validate a .pulllint.yml string into a PolicyConfig."""
    if policy_yaml is None or not policy_yaml.strip():
        return PolicyConfig()

    try:
        loaded = yaml.safe_load(policy_yaml)
    except yaml.YAMLError as exc:
        raise PolicyError(f"Invalid policy YAML syntax: {exc}") from exc

    if loaded is None:
        return PolicyConfig(raw_yaml=policy_yaml)
    if not isinstance(loaded, dict):
        raise PolicyError("Policy YAML root must be a mapping/object.")

    ignore_paths = _expect_str_list(loaded, "ignore_paths")
    ignore_regexes = tuple(_glob_to_regex(pattern) for pattern in ignore_paths)

    raw_disabled = _expect_str_list(loaded, "disabled_rules")
    disabled_rules = frozenset(rule_id.upper() for rule_id in raw_disabled)

    allowlist_patterns = _expect_str_list(loaded, "allowlist_patterns")
    compiled_allowlist: list[re.Pattern[str]] = []
    for pattern in allowlist_patterns:
        try:
            compiled_allowlist.append(re.compile(pattern))
        except re.error as exc:
            raise PolicyError(f"Invalid regex in 'allowlist_patterns' ({pattern!r}): {exc}") from exc

    raw_overrides = loaded.get("severity_overrides")
    severity_overrides: dict[str, Severity] = {}
    if raw_overrides is not None:
        if not isinstance(raw_overrides, dict):
            raise PolicyError("Policy field 'severity_overrides' must be a mapping of rule_id -> severity.")
        for rule_id, sev in raw_overrides.items():
            if not isinstance(rule_id, str) or not isinstance(sev, str):
                raise PolicyError("Entries in 'severity_overrides' must map string rule IDs to string severities.")
            normalized_sev = sev.strip().lower()
            if normalized_sev not in _VALID_SEVERITIES:
                raise PolicyError(
                    f"Invalid severity '{sev}' for rule '{rule_id}'. Expected one of: critical, warning, info."
                )
            severity_overrides[rule_id.strip().upper()] = normalized_sev  # type: ignore[assignment]

    fail_on_raw = loaded.get("fail_on_risk_score")
    fail_on_risk_score: int | None = None
    if fail_on_raw is not None:
        if isinstance(fail_on_raw, bool) or not isinstance(fail_on_raw, int):
            raise PolicyError("Policy field 'fail_on_risk_score' must be an integer between 0 and 100.")
        if not (0 <= fail_on_raw <= 100):
            raise PolicyError("Policy field 'fail_on_risk_score' must be between 0 and 100.")
        fail_on_risk_score = fail_on_raw

    return PolicyConfig(
        ignore_paths=ignore_paths,
        severity_overrides=severity_overrides,
        disabled_rules=disabled_rules,
        allowlist_patterns=allowlist_patterns,
        fail_on_risk_score=fail_on_risk_score,
        raw_yaml=policy_yaml,
        _ignore_regexes=ignore_regexes,
        _allowlist_regexes=tuple(compiled_allowlist),
    )
