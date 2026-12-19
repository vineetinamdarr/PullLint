import re

from app.services.diff_parser import ParsedFile
from app.services.rules import (
    JS_TS_EXTENSIONS,
    PYTHON_EXTENSIONS,
    FindingDraft,
    format_line_content,
    get_extension,
    is_comment_line,
    is_data_or_markup_file,
    is_doc_file,
    is_lock_or_minified,
    iter_added_lines,
)

_CONSOLE_DEBUG_RE = re.compile(r"\bconsole\.(?:log|debug|trace|dir)\s*\(")
_PYTHON_PRINT_RE = re.compile(r"(?<![.\w])print\s*\(")
_DEBUGGER_RE = re.compile(
    r"(?:\bbreakpoint\s*\(\s*\)|\bi?pdb\.set_trace\s*\(\s*\)|^\s*debugger\s*;?\s*$)"
)
_MARKER_RE = re.compile(r"\b(TODO|FIXME|HACK|XXX)\b(?:\s*[:(]|$|\s)")
_MARKER_KEYWORD_RE = re.compile(r"\b(?:TODO|FIXME|HACK|XXX)\b")

_BARE_EXCEPT_RE = re.compile(r"^\s*except\s*:")
_EMPTY_CATCH_RE = re.compile(r"\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}")

_DIRECTIVE_PREFIXES = (
    "!",
    "type:",
    "noqa",
    "pragma:",
    "pylint:",
    "mypy:",
    "eslint-",
    "prettier-",
    "@ts-",
    "istanbul",
    "c8",
    "nosec",
    "region",
    "endregion",
)

_COMMENTED_CODE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\("),
    re.compile(r"^class\s+[A-Za-z_]\w*(?:\([^)]*\))?\s*[:{]"),
    re.compile(r"^(?:from\s+[\w.]+\s+import|import\s+[\w.{}, ]+(?:\s+from\s+['\"])?)"),
    re.compile(r"^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*="),
    re.compile(r"^(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\("),
    re.compile(r"^(?:console\.\w+|print|logger\.\w+)\s*\("),
    re.compile(r"^return\s+(?:[\"'\[{(`]|true\b|false\b|null\b|none\b|[A-Za-z_]\w*\s*[(.+\-*/\[])", re.I),
    re.compile(r"^(?:if|elif|while)\s*\(.+\)\s*[:{]?\s*$"),
    re.compile(r"^(?:if|elif|while)\s+[^#]+:\s*$"),
    re.compile(r"^for\s+[A-Za-z_]\w*\s+in\s+.+:\s*$"),
    re.compile(r"^[A-Za-z_$][\w$.]*\s*=\s*[^=\s].*;\s*$"),
    re.compile(r"^(?:await\s+)?[A-Za-z_$][\w$.]*\([^)]*\)\s*;?\s*$"),
)


def _extract_comment_body(content: str) -> str | None:
    stripped = content.strip()
    if stripped.startswith("#"):
        return stripped[1:].strip()
    if stripped.startswith("//"):
        return stripped[2:].strip()
    return None


def _looks_like_commented_code(content: str) -> bool:
    body = _extract_comment_body(content)
    if not body or len(body) < 6:
        return False
    lower = body.lower()
    if lower.startswith(_DIRECTIVE_PREFIXES):
        return False
    if _MARKER_KEYWORD_RE.search(body):
        return False
    return any(pattern.search(body) for pattern in _COMMENTED_CODE_PATTERNS)


def run_hygiene_rules(parsed_file: ParsedFile) -> list[FindingDraft]:
    """Detect debug prints, debugger statements, TODO/FIXME notes, and dead code."""
    file_path = parsed_file.display_path
    if is_lock_or_minified(file_path) or is_doc_file(file_path) or is_data_or_markup_file(file_path):
        return []

    ext = get_extension(file_path)
    check_python_print = ext in PYTHON_EXTENSIONS or ext == ""
    check_console_log = ext in JS_TS_EXTENSIONS or ext == ""

    findings: list[FindingDraft] = []

    for _hunk, line in iter_added_lines(parsed_file):
        content = line.content
        line_num = line.new_line
        assert line_num is not None
        preview = format_line_content(content)

        if is_comment_line(content):
            if _MARKER_RE.search(content):
                marker = _MARKER_KEYWORD_RE.search(content)
                tag = marker.group(0) if marker else "TODO"
                findings.append(
                    FindingDraft(
                        rule_id="HYG002",
                        severity="info",
                        category="hygiene",
                        file_path=file_path,
                        line_number=line_num,
                        line_content=preview,
                        message=f"Added {tag} comment left in code.",
                        suggestion=(
                            f"Resolve the {tag} before merging or link it to a tracked issue ID."
                        ),
                    )
                )
            elif _looks_like_commented_code(content):
                findings.append(
                    FindingDraft(
                        rule_id="HYG003",
                        severity="info",
                        category="hygiene",
                        file_path=file_path,
                        line_number=line_num,
                        line_content=preview,
                        message="Commented-out code detected.",
                        suggestion=(
                            "Remove dead commented-out code; rely on git history if it needs "
                            "to be recovered later."
                        ),
                    )
                )
            continue

        if _DEBUGGER_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="HYG004",
                    severity="warning",
                    category="hygiene",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Interactive debugger statement left in added code.",
                    suggestion="Remove breakpoint()/pdb/debugger statements before merging.",
                )
            )
            continue

        if (check_console_log and _CONSOLE_DEBUG_RE.search(content)) or (
            check_python_print and _PYTHON_PRINT_RE.search(content)
        ):
            findings.append(
                FindingDraft(
                    rule_id="HYG001",
                    severity="warning",
                    category="hygiene",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Debug output statement (print/console.log) found in added code.",
                    suggestion=(
                        "Remove temporary debug output or replace it with structured logging "
                        "at an appropriate log level."
                    ),
                )
            )

        if _BARE_EXCEPT_RE.match(content) or _EMPTY_CATCH_RE.search(content):
            findings.append(
                FindingDraft(
                    rule_id="HYG005",
                    severity="warning",
                    category="hygiene",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=preview,
                    message="Overly broad or silent exception handler swallows errors.",
                    suggestion=(
                        "Catch specific exception types and log or handle the error explicitly."
                    ),
                )
            )

    return findings
