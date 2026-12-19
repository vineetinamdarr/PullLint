import re

from app.services.diff_parser import DiffHunk, ParsedFile
from app.services.rules import (
    FindingDraft,
    format_line_content,
    is_comment_line,
    is_data_or_markup_file,
    is_doc_file,
    is_lock_or_minified,
)

MAX_LINE_LENGTH = 120
DEEP_NESTING_SPACES = 16
DEEP_NESTING_CONTROL_DEPTH = 4
LARGE_HUNK_ADDITIONS = 50
LARGE_FUNCTION_ADDITIONS = 50

_CLOSING_ONLY_RE = re.compile(r"^[}\]),;]+$")
_URL_ONLY_RE = re.compile(r"^[\"'`#/\s]*https?://\S+[\"'`,;\s]*$")
_CONTROL_FLOW_RE = re.compile(
    r"^(?:if|elif|else\s+if|for|while|switch|try|except|catch|match)\b"
)
_FUNC_DEF_RE = re.compile(
    r"^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:def\s+[A-Za-z_]\w*\s*\(|function\s+[A-Za-z_$]\w*\s*\(|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\([^)]*\)\s*=>)"
)
_CONTINUATION_TAIL_RE = re.compile(r"(?:[,(\[\\]|&&|\|\||\band|\bor|\+)\s*$")


def _indent_width(content: str) -> int:
    expanded = content.expandtabs(4)
    return len(expanded) - len(expanded.lstrip(" "))


def _analyze_large_functions(file_path: str, hunk: DiffHunk) -> list[FindingDraft]:
    findings: list[FindingDraft] = []
    active_func: tuple[int, int, str, int] | None = None  # (indent, start_line, preview, add_count)

    def _flush() -> None:
        nonlocal active_func
        if active_func is None:
            return
        _indent, start_line, preview, add_count = active_func
        if add_count > LARGE_FUNCTION_ADDITIONS:
            findings.append(
                FindingDraft(
                    rule_id="CMP004",
                    severity="warning",
                    category="complexity",
                    file_path=file_path,
                    line_number=start_line,
                    line_content=preview,
                    message=(
                        f"Large function added ({add_count} added lines, "
                        f"threshold {LARGE_FUNCTION_ADDITIONS})."
                    ),
                    suggestion=(
                        "Consider decomposing this function into smaller, single-responsibility "
                        "helpers to improve readability and testability."
                    ),
                )
            )
        active_func = None

    for line in hunk.lines:
        if line.type != "add" or line.new_line is None:
            continue
        stripped = line.content.strip()
        if not stripped:
            continue

        indent = _indent_width(line.content)
        if active_func is not None and indent <= active_func[0] and not _CLOSING_ONLY_RE.match(stripped):
            _flush()

        if _FUNC_DEF_RE.match(stripped):
            _flush()
            active_func = (indent, line.new_line, format_line_content(line.content), 1)
        elif active_func is not None:
            active_func = (active_func[0], active_func[1], active_func[2], active_func[3] + 1)

    _flush()
    return findings


def run_complexity_rules(parsed_file: ParsedFile) -> list[FindingDraft]:
    """Detect deep nesting, long lines, oversized hunks, and oversized functions."""
    file_path = parsed_file.display_path
    if is_lock_or_minified(file_path) or is_doc_file(file_path) or is_data_or_markup_file(file_path):
        return []

    findings: list[FindingDraft] = []

    for hunk in parsed_file.hunks:
        added_lines = [line for line in hunk.lines if line.type == "add" and line.new_line is not None]
        if not added_lines:
            continue

        # CMP003: Oversized hunk
        if len(added_lines) > LARGE_HUNK_ADDITIONS:
            first_added = added_lines[0]
            assert first_added.new_line is not None
            findings.append(
                FindingDraft(
                    rule_id="CMP003",
                    severity="warning",
                    category="complexity",
                    file_path=file_path,
                    line_number=first_added.new_line,
                    line_content=format_line_content(first_added.content),
                    message=(
                        f"Large diff hunk contains {len(added_lines)} added lines "
                        f"(threshold {LARGE_HUNK_ADDITIONS})."
                    ),
                    suggestion=(
                        "Split large changes into smaller, focused commits or extract reusable "
                        "modules to make reviews easier and safer."
                    ),
                )
            )

        # CMP004: Oversized added functions
        findings.extend(_analyze_large_functions(file_path, hunk))

        # Per-line checks: CMP001 (deep nesting) and CMP002 (long line)
        control_indent_stack: list[int] = []
        prev_was_continuation = False

        for line in hunk.lines:
            # Nesting depth reflects the resulting file, so ignore removed lines
            if line.type == "remove":
                continue

            raw = line.content
            stripped = raw.strip()

            if not stripped:
                continue

            indent = _indent_width(raw)
            is_comment = is_comment_line(raw)
            is_control = not is_comment and bool(_CONTROL_FLOW_RE.match(stripped))

            if is_control:
                while control_indent_stack and control_indent_stack[-1] >= indent:
                    control_indent_stack.pop()
                control_indent_stack.append(indent)
            elif not is_comment and not _CLOSING_ONLY_RE.match(stripped):
                while control_indent_stack and indent < control_indent_stack[-1]:
                    control_indent_stack.pop()

            if line.type == "add" and line.new_line is not None:
                preview = format_line_content(raw)

                # CMP001: Deep nesting (4+ levels by space width or control-flow stack)
                if (
                    not is_comment
                    and not _CLOSING_ONLY_RE.match(stripped)
                    and not prev_was_continuation
                ):
                    deep_by_indent = indent >= DEEP_NESTING_SPACES
                    deep_by_control = (
                        is_control and len(control_indent_stack) >= DEEP_NESTING_CONTROL_DEPTH
                    )
                    if deep_by_indent or deep_by_control:
                        level_hint = (
                            f"{len(control_indent_stack)} nested blocks"
                            if deep_by_control
                            else f"{indent} spaces (~{indent // 4} levels)"
                        )
                        findings.append(
                            FindingDraft(
                                rule_id="CMP001",
                                severity="warning",
                                category="complexity",
                                file_path=file_path,
                                line_number=line.new_line,
                                line_content=preview,
                                message=f"Deeply nested code detected ({level_hint}).",
                                suggestion=(
                                    "Flatten nesting using early returns (guard clauses) or "
                                    "extract inner logic into well-named helper functions."
                                ),
                            )
                        )

                # CMP002: Long line
                expanded_len = len(raw.expandtabs(4))
                if expanded_len > MAX_LINE_LENGTH and not _URL_ONLY_RE.match(stripped):
                    findings.append(
                        FindingDraft(
                            rule_id="CMP002",
                            severity="info",
                            category="complexity",
                            file_path=file_path,
                            line_number=line.new_line,
                            line_content=preview,
                            message=(
                                f"Line exceeds {MAX_LINE_LENGTH} characters ({expanded_len} chars)."
                            ),
                            suggestion=(
                                f"Wrap this line to {MAX_LINE_LENGTH} characters or extract "
                                "intermediate variables for readability."
                            ),
                        )
                    )

            prev_was_continuation = (
                not is_comment and bool(_CONTINUATION_TAIL_RE.search(stripped))
            )

    return findings
