import math
import re

from app.services.diff_parser import ParsedFile
from app.services.rules import (
    FindingDraft,
    format_line_content,
    is_comment_line,
    iter_added_lines,
)

_PRIVATE_KEY_RE = re.compile(
    r"-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----"
)
_AWS_KEY_RE = re.compile(r"\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b")
_PROVIDER_TOKEN_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("GitHub personal access token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b")),
    ("GitHub fine-grained token", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{82}\b")),
    ("Slack API token", re.compile(r"\bxox[baprs]-[0-9A-Za-z-]{10,}\b")),
    ("API secret key (sk-...)", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    ("Stripe live secret key", re.compile(r"\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z\-_]{35}\b")),
    (
        "Hardcoded Bearer JWT token",
        re.compile(r"\bBearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b"),
    ),
)

_HARDCODED_SECRET_RE = re.compile(
    r"""(?i)\b([a-z0-9_]*(?:password|passwd|pwd|secret|api_?key|access_?token|auth_?token|client_?secret|private_?key|db_?pass(?:word)?))\b\s*(?:=|:|:=)\s*(["'])([^"'\r\n]{6,})\2"""
)

_GENERIC_SECRET_RE = re.compile(
    r"""(?i)\b([a-z0-9_]*(?:token|credential|auth|key))\b\s*(?:=|:|:=)\s*(["'])([^"'\r\n]{20,})\2"""
)

_PLACEHOLDER_MARKERS = (
    "example",
    "changeme",
    "change_me",
    "placeholder",
    "your_",
    "your-",
    "<your",
    "insert_",
    "replace_me",
    "dummy",
    "sample",
    "todo",
    "xxx",
    "***",
    "redact",
    "none",
    "null",
    "localhost",
    "${",
    "{{",
)


def _is_placeholder(value: str) -> bool:
    stripped = value.strip()
    lower = stripped.lower()
    if stripped.startswith(("<", "$")) or stripped.endswith(">"):
        return True
    if any(marker in lower for marker in _PLACEHOLDER_MARKERS):
        return True
    if len(set(stripped)) <= 2:
        return True
    if lower.startswith(("http://", "https://", "/", "./", "../")):
        return True
    return False


def _shannon_entropy(value: str) -> float:
    if not value:
        return 0.0
    length = len(value)
    counts: dict[str, int] = {}
    for ch in value:
        counts[ch] = counts.get(ch, 0) + 1
    return -sum((count / length) * math.log2(count / length) for count in counts.values())


def _has_mixed_char_classes(value: str) -> bool:
    classes = 0
    if any(c.islower() for c in value):
        classes += 1
    if any(c.isupper() for c in value):
        classes += 1
    if any(c.isdigit() for c in value):
        classes += 1
    if any(not c.isalnum() for c in value):
        classes += 1
    return classes >= 2


def run_secrets_rules(parsed_file: ParsedFile) -> list[FindingDraft]:
    """Detect leaked credentials, tokens, private keys, and hardcoded passwords."""
    findings: list[FindingDraft] = []
    file_path = parsed_file.display_path

    for _hunk, line in iter_added_lines(parsed_file):
        content = line.content
        line_num = line.new_line
        assert line_num is not None
        matched_critical_secret = False

        if _PRIVATE_KEY_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SCR001",
                    severity="critical",
                    category="secrets",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=format_line_content(content),
                    message="Private cryptographic key material committed directly in source code.",
                    suggestion=(
                        "Remove the key from version control, rotate it immediately, and load "
                        "keys from a secrets manager or runtime file path outside the repo."
                    ),
                )
            )
            matched_critical_secret = True

        if _AWS_KEY_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SCR002",
                    severity="critical",
                    category="secrets",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=format_line_content(content),
                    message="Possible AWS Access Key ID detected in added code.",
                    suggestion=(
                        "Revoke and rotate this AWS key immediately. Use IAM roles, SSO, or "
                        "environment variables injected at runtime instead."
                    ),
                )
            )
            matched_critical_secret = True

        for provider_label, pattern in _PROVIDER_TOKEN_PATTERNS:
            if pattern.search(content):
                findings.append(
                    FindingDraft(
                        rule_id="SCR003",
                        severity="critical",
                        category="secrets",
                        file_path=file_path,
                        line_number=line_num,
                        line_content=format_line_content(content),
                        message=f"{provider_label} detected in added code.",
                        suggestion=(
                            "Revoke the exposed token immediately and move it to environment "
                            "variables or a dedicated secret manager (e.g., Vault, AWS Secrets Manager)."
                        ),
                    )
                )
                matched_critical_secret = True
                break

        if matched_critical_secret or is_comment_line(content):
            continue

        secret_match = _HARDCODED_SECRET_RE.search(content)
        if secret_match:
            var_name, _quote, secret_val = secret_match.groups()
            if not _is_placeholder(secret_val):
                findings.append(
                    FindingDraft(
                        rule_id="SCR004",
                        severity="critical",
                        category="secrets",
                        file_path=file_path,
                        line_number=line_num,
                        line_content=format_line_content(content),
                        message=f"Hardcoded secret literal assigned to '{var_name}'.",
                        suggestion=(
                            f"Load '{var_name}' from an environment variable or secret store "
                            "instead of hardcoding a literal credential."
                        ),
                    )
                )
                continue

        generic_match = _GENERIC_SECRET_RE.search(content)
        if generic_match:
            var_name, _quote, candidate_val = generic_match.groups()
            if (
                not _is_placeholder(candidate_val)
                and " " not in candidate_val
                and _has_mixed_char_classes(candidate_val)
                and _shannon_entropy(candidate_val) >= 3.6
            ):
                findings.append(
                    FindingDraft(
                        rule_id="SCR005",
                        severity="warning",
                        category="secrets",
                        file_path=file_path,
                        line_number=line_num,
                        line_content=format_line_content(content),
                        message=f"High-entropy literal assigned to '{var_name}' may be a secret.",
                        suggestion=(
                            "Verify whether this value is sensitive. If so, move it to runtime "
                            "configuration or a secrets manager."
                        ),
                    )
                )

    return findings
