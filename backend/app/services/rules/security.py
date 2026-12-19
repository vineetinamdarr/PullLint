import re

from app.services.diff_parser import ParsedFile
from app.services.rules import (
    FindingDraft,
    format_line_content,
    is_comment_line,
    is_doc_file,
    is_lock_or_minified,
    iter_added_lines,
)

_EVAL_EXEC_RE = re.compile(
    r"(?:(?<!\.)\b(?:eval|exec)\s*\(|\b(?:window|global|globalThis)\.eval\s*\(|\bnew\s+Function\s*\()"
)

_SQL_KEYWORD_STR = r"(?:SELECT\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b)"
_SQL_FSTRING_RE = re.compile(
    rf"""(?i)\bf(["'])(?:(?!\1).)*\b{_SQL_KEYWORD_STR}(?:(?!\1).)*\{{[^}}]+\}}"""
)
_SQL_TEMPLATE_RE = re.compile(rf"""(?i)`[^`]*\b{_SQL_KEYWORD_STR}[^`]*\$\{{[^}}]+\}}""")
_SQL_FORMAT_RE = re.compile(
    rf"""(?i)(["'])(?:(?!\1).)*\b{_SQL_KEYWORD_STR}(?:(?!\1).)*\1\s*\.format\s*\("""
)
_SQL_PERCENT_RE = re.compile(
    rf"""(?i)(["'])(?:(?!\1).)*\b{_SQL_KEYWORD_STR}(?:(?!\1).)*%[sdfr](?:(?!\1).)*\1\s*%"""
)
_SQL_CONCAT_RE = re.compile(
    rf"""(?i)(["'])(?:(?!\1).)*\b{_SQL_KEYWORD_STR}(?:(?!\1).)*\1\s*\+|\+\s*(["'])(?:(?!\2).)*\b(?:WHERE|VALUES|SET|FROM)\b"""
)

_SHELL_INJECTION_RE = re.compile(
    r"(?:\bshell\s*=\s*True\b|\bos\.system\s*\(|\bos\.popen\s*\(|\bchild_process\.(?:exec|execSync)\s*\()"
)
_TLS_VERIFY_DISABLED_RE = re.compile(
    r"(?:\bverify\s*=\s*False\b|\bssl\._create_unverified_context\b|\brejectUnauthorized\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['\"]?0\b)"
)
_UNSAFE_DESERIALIZATION_RE = re.compile(
    r"(?:\bpickle\.loads?\s*\(|\byaml\.load\s*\((?![^)]*Loader\s*=\s*(?:yaml\.)?(?:C?Safe|Base)Loader))"
)
_XSS_RE = re.compile(r"(?:\bdangerouslySetInnerHTML\b|\.innerHTML\s*=|\bdocument\.write\s*\()")
_WEAK_HASH_RE = re.compile(r"\bhashlib\.(?:md5|sha1)\s*\(")


def run_security_rules(parsed_file: ParsedFile) -> list[FindingDraft]:
    """Detect common injection, execution, TLS, deserialization, and XSS risks."""
    file_path = parsed_file.display_path
    if is_lock_or_minified(file_path) or is_doc_file(file_path):
        return []

    findings: list[FindingDraft] = []

    for _hunk, line in iter_added_lines(parsed_file):
        content = line.content
        if is_comment_line(content):
            continue

        line_num = line.new_line
        assert line_num is not None
        preview = format_line_content(content)

        if _EVAL_EXEC_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SEC001",
                    severity="critical",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Dynamic code execution (eval/exec/new Function) introduces injection risk.",
                    suggestion=(
                        "Avoid dynamic code execution. Use safe parsers (e.g., json.loads, "
                        "ast.literal_eval) or explicit lookup maps instead."
                    ),
                )
            )

        if (
            _SQL_FSTRING_RE.search(content)
            or _SQL_TEMPLATE_RE.search(content)
            or _SQL_FORMAT_RE.search(content)
            or _SQL_PERCENT_RE.search(content)
            or _SQL_CONCAT_RE.search(content)
        ):
            findings.append(
                FindingDraft(
                    rule_id="SEC002",
                    severity="critical",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="SQL query constructed with string interpolation or concatenation.",
                    suggestion=(
                        "Use parameterized queries / prepared statements (or ORM bindings) "
                        "so untrusted inputs are never interpolated directly into SQL."
                    ),
                )
            )

        if _SHELL_INJECTION_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SEC003",
                    severity="critical",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Shell command execution risk detected (shell=True, os.system, or exec).",
                    suggestion=(
                        "Pass command arguments as a list with shell=False (e.g., "
                        "subprocess.run([...], shell=False)) to prevent command injection."
                    ),
                )
            )

        if _TLS_VERIFY_DISABLED_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SEC004",
                    severity="warning",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="TLS certificate verification appears to be disabled.",
                    suggestion=(
                        "Keep TLS verification enabled. Configure a custom CA bundle via "
                        "verify='/path/to/ca.pem' or NODE_EXTRA_CA_CERTS for internal services."
                    ),
                )
            )

        if _UNSAFE_DESERIALIZATION_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SEC005",
                    severity="critical",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Unsafe deserialization call can execute arbitrary code on untrusted input.",
                    suggestion=(
                        "Use json.loads() for structured data or yaml.safe_load() / "
                        "Loader=yaml.SafeLoader instead of pickle or unrestricted yaml.load."
                    ),
                )
            )

        if _XSS_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SEC006",
                    severity="warning",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Direct HTML injection sink detected (XSS risk).",
                    suggestion=(
                        "Prefer safe text rendering (textContent / React JSX escaping). "
                        "If raw HTML is required, sanitize it with DOMPurify first."
                    ),
                )
            )

        if _WEAK_HASH_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="SEC007",
                    severity="warning",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Weak cryptographic hash algorithm (MD5/SHA-1) used.",
                    suggestion=(
                        "Use SHA-256/SHA-512 for integrity checks and Argon2, scrypt, or "
                        "bcrypt for password hashing."
                    ),
                )
            )

    return findings
