import ast
import textwrap

from app.services.diff_parser import DiffLine, ParsedFile
from app.services.rules import (
    PYTHON_EXTENSIONS,
    FindingDraft,
    format_line_content,
    get_extension,
    is_lock_or_minified,
)

MAX_CYCLOMATIC_COMPLEXITY = 10
MAX_NESTING_DEPTH = 4

_DANGEROUS_BARE_CALLS = frozenset({"eval", "exec", "__import__"})
_SUBPROCESS_CALLS = frozenset({"run", "Popen", "call", "check_call", "check_output"})
_MUTABLE_DEFAULT_CALLS = frozenset({"list", "dict", "set", "defaultdict"})

_NESTING_NODES = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.With, ast.AsyncWith)
if hasattr(ast, "TryStar"):
    _NESTING_NODES = (*_NESTING_NODES, ast.TryStar)
if hasattr(ast, "Match"):
    _NESTING_NODES = (*_NESTING_NODES, ast.Match)


def _is_mutable_default(expr: ast.expr | None) -> bool:
    if expr is None:
        return False
    if isinstance(expr, (ast.List, ast.Dict, ast.Set)):
        return True
    if isinstance(expr, ast.Call):
        if isinstance(expr.func, ast.Name) and expr.func.id in _MUTABLE_DEFAULT_CALLS:
            return True
        if isinstance(expr.func, ast.Attribute) and expr.func.attr in _MUTABLE_DEFAULT_CALLS:
            return True
    return False


def _cyclomatic_complexity(func: ast.FunctionDef | ast.AsyncFunctionDef) -> int:
    """Compute McCabe-style cyclomatic complexity inside a function body only."""
    score = 1

    def _walk(node: ast.AST) -> None:
        nonlocal score
        for child in ast.iter_child_nodes(node):
            # Do not fold nested function/class definitions into the outer function score
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            if isinstance(
                child,
                (ast.If, ast.IfExp, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler),
            ):
                score += 1
            elif isinstance(child, ast.BoolOp):
                score += max(0, len(child.values) - 1)
            elif isinstance(child, ast.comprehension):
                score += 1 + len(child.ifs)
            elif hasattr(ast, "match_case") and isinstance(child, ast.match_case):
                score += 1
            _walk(child)

    _walk(func)
    return score


def _max_nesting_depth(func: ast.FunctionDef | ast.AsyncFunctionDef) -> int:
    """Compute maximum control-flow nesting depth inside a function (elif stays flat)."""

    def _walk_nodes(stmts: list[ast.stmt], depth: int) -> int:
        best = depth
        for stmt in stmts:
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            if isinstance(stmt, ast.If):
                next_depth = depth + 1
                best = max(best, next_depth)
                best = max(best, _walk_nodes(stmt.body, next_depth))
                # Treat `elif` as the same logical nesting level as its parent `if`
                if len(stmt.orelse) == 1 and isinstance(stmt.orelse[0], ast.If):
                    best = max(best, _walk_nodes(stmt.orelse, depth))
                elif stmt.orelse:
                    best = max(best, _walk_nodes(stmt.orelse, next_depth))
            elif isinstance(stmt, _NESTING_NODES):
                next_depth = depth + 1
                best = max(best, next_depth)
                for attr in ("body", "orelse", "finalbody"):
                    sub = getattr(stmt, attr, None)
                    if isinstance(sub, list):
                        best = max(best, _walk_nodes(sub, next_depth))
                handlers = getattr(stmt, "handlers", None)
                if isinstance(handlers, list):
                    for handler in handlers:
                        best = max(best, _walk_nodes(handler.body, next_depth))
                cases = getattr(stmt, "cases", None)
                if isinstance(cases, list):
                    for case in cases:
                        best = max(best, _walk_nodes(case.body, next_depth))
        return best

    return _walk_nodes(func.body, 0)


def _is_silent_except_body(body: list[ast.stmt]) -> bool:
    if not body:
        return True
    for stmt in body:
        if isinstance(stmt, ast.Pass):
            continue
        if (
            isinstance(stmt, ast.Expr)
            and isinstance(stmt.value, ast.Constant)
            and stmt.value.value is Ellipsis
        ):
            continue
        return False
    return True


def _dangerous_call_reason(call: ast.Call) -> tuple[str, int | None] | None:
    """Return (reason, optional_keyword_lineno) if call is unsafe."""
    func = call.func

    if isinstance(func, ast.Name) and func.id in _DANGEROUS_BARE_CALLS:
        return f"Dynamic built-in call '{func.id}()' detected via AST.", None

    if isinstance(func, ast.Attribute):
        owner = func.value
        attr = func.attr
        if isinstance(owner, ast.Name):
            if owner.id == "builtins" and attr in _DANGEROUS_BARE_CALLS:
                return f"Dynamic call 'builtins.{attr}()' detected via AST.", None
            if owner.id == "os" and attr in {"system", "popen"}:
                return f"Shell execution call 'os.{attr}()' detected via AST.", None
            if owner.id == "subprocess" and attr in _SUBPROCESS_CALLS:
                for kw in call.keywords:
                    if (
                        kw.arg == "shell"
                        and isinstance(kw.value, ast.Constant)
                        and kw.value.value is True
                    ):
                        return (
                            f"Subprocess call 'subprocess.{attr}(..., shell=True)' enables command injection.",
                            getattr(kw, "lineno", None),
                        )

    return None


def _try_parse_python(lines: list[DiffLine]) -> ast.Module | None:
    source = "\n".join(line.content for line in lines)
    dedented = textwrap.dedent(source)
    try:
        return ast.parse(dedented)
    except SyntaxError:
        return None


def _extract_snippet_findings(
    file_path: str,
    tree: ast.Module,
    lines: list[DiffLine],
    added_line_numbers: set[int],
) -> list[FindingDraft]:
    findings: list[FindingDraft] = []

    def _map_line(ast_lineno: int | None) -> DiffLine | None:
        if ast_lineno is None or ast_lineno < 1 or ast_lineno > len(lines):
            return None
        return lines[ast_lineno - 1]

    for node in ast.walk(tree):
        # AST001 & AST002: Functions
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            func_line = _map_line(node.lineno)
            if func_line is not None and func_line.new_line is not None:
                # AST001: Cyclomatic complexity / nesting depth
                end_lineno = getattr(node, "end_lineno", node.lineno) or node.lineno
                func_has_added = any(
                    (mapped := _map_line(ln)) is not None
                    and mapped.new_line in added_line_numbers
                    for ln in range(node.lineno, min(end_lineno, len(lines)) + 1)
                )
                if func_has_added:
                    cc = _cyclomatic_complexity(node)
                    nesting = _max_nesting_depth(node)
                    if cc > MAX_CYCLOMATIC_COMPLEXITY or nesting > MAX_NESTING_DEPTH:
                        anchor = func_line if func_line.new_line in added_line_numbers else None
                        if anchor is None:
                            for ln in range(node.lineno, min(end_lineno, len(lines)) + 1):
                                candidate = _map_line(ln)
                                if candidate is not None and candidate.new_line in added_line_numbers:
                                    anchor = candidate
                                    break
                        if anchor is not None and anchor.new_line is not None:
                            reasons: list[str] = []
                            if cc > MAX_CYCLOMATIC_COMPLEXITY:
                                reasons.append(f"cyclomatic complexity {cc} > {MAX_CYCLOMATIC_COMPLEXITY}")
                            if nesting > MAX_NESTING_DEPTH:
                                reasons.append(f"nesting depth {nesting} > {MAX_NESTING_DEPTH}")
                            findings.append(
                                FindingDraft(
                                    rule_id="AST001",
                                    severity="warning",
                                    category="complexity",
                                    file_path=file_path,
                                    line_number=anchor.new_line,
                                    line_content=format_line_content(anchor.content),
                                    message=(
                                        f"Function '{node.name}' exceeds complexity threshold "
                                        f"({', '.join(reasons)})."
                                    ),
                                    suggestion=(
                                        "Extract cohesive helper functions and use guard clauses "
                                        "to reduce branching and nesting depth."
                                    ),
                                )
                            )

            # AST002: Mutable default arguments
            all_defaults: list[ast.expr | None] = [
                *node.args.defaults,
                *node.args.kw_defaults,
            ]
            for default_expr in all_defaults:
                if _is_mutable_default(default_expr):
                    assert default_expr is not None
                    default_line = _map_line(getattr(default_expr, "lineno", node.lineno))
                    if (
                        default_line is not None
                        and default_line.new_line is not None
                        and default_line.new_line in added_line_numbers
                    ):
                        findings.append(
                            FindingDraft(
                                rule_id="AST002",
                                severity="warning",
                                category="hygiene",
                                file_path=file_path,
                                line_number=default_line.new_line,
                                line_content=format_line_content(default_line.content),
                                message=(
                                    f"Mutable default argument in function '{node.name}' "
                                    "is shared across calls."
                                ),
                                suggestion=(
                                    "Use 'None' as the default value and initialize the "
                                    "list/dict/set inside the function body."
                                ),
                            )
                        )
                        break

        # AST003: Dangerous call chains (multi-line safe)
        elif isinstance(node, ast.Call):
            match = _dangerous_call_reason(node)
            if match is not None:
                reason, kw_lineno = match
                call_line = _map_line(getattr(node, "lineno", None))
                kw_line = _map_line(kw_lineno) if kw_lineno is not None else None
                anchor = None
                # Anchor multi-line calls (e.g. subprocess.run(\n..., shell=True)) on the call line
                # when added, so AST003 reports the full chain even when regex hits only the kwarg line.
                if kw_line is not None and call_line is not None and call_line.new_line != kw_line.new_line:
                    if call_line.new_line in added_line_numbers:
                        anchor = call_line
                    elif kw_line.new_line in added_line_numbers:
                        anchor = kw_line
                elif kw_line is not None and kw_line.new_line in added_line_numbers:
                    anchor = kw_line
                elif call_line is not None and call_line.new_line in added_line_numbers:
                    anchor = call_line
                if anchor is not None and anchor.new_line is not None:
                    findings.append(
                        FindingDraft(
                            rule_id="AST003",
                            severity="critical",
                            category="security",
                            file_path=file_path,
                            line_number=anchor.new_line,
                            line_content=format_line_content(anchor.content),
                            message=reason,
                            suggestion=(
                                "Avoid dynamic code execution and shell=True. Pass explicit "
                                "argument lists to subprocess with shell=False or use safe parsers."
                            ),
                        )
                    )

        # AST004: Empty / silent except blocks
        elif isinstance(node, ast.ExceptHandler):
            if _is_silent_except_body(node.body):
                handler_line = _map_line(node.lineno)
                body_has_added = any(
                    (mapped := _map_line(getattr(stmt, "lineno", None))) is not None
                    and mapped.new_line in added_line_numbers
                    for stmt in node.body
                )
                if handler_line is not None and handler_line.new_line is not None:
                    if handler_line.new_line in added_line_numbers or body_has_added:
                        anchor = (
                            handler_line
                            if handler_line.new_line in added_line_numbers
                            else next(
                                (
                                    _map_line(getattr(stmt, "lineno", None))
                                    for stmt in node.body
                                    if (mapped := _map_line(getattr(stmt, "lineno", None))) is not None
                                    and mapped.new_line in added_line_numbers
                                ),
                                handler_line,
                            )
                        )
                        if anchor is not None and anchor.new_line is not None:
                            findings.append(
                                FindingDraft(
                                    rule_id="AST004",
                                    severity="warning",
                                    category="hygiene",
                                    file_path=file_path,
                                    line_number=anchor.new_line,
                                    line_content=format_line_content(anchor.content),
                                    message="Silent 'except' block swallows exceptions with pass/ellipsis.",
                                    suggestion=(
                                        "Log the exception, re-raise it, or handle the specific "
                                        "failure mode explicitly."
                                    ),
                                )
                            )

    return findings


def run_ast_rules(parsed_file: ParsedFile) -> list[FindingDraft]:
    """Run stdlib AST checks over parseable added Python blocks (safe on partial hunks)."""
    file_path = parsed_file.display_path
    if is_lock_or_minified(file_path) or get_extension(file_path) not in PYTHON_EXTENSIONS:
        return []

    findings: list[FindingDraft] = []
    seen_keys: set[tuple[str, int]] = set()

    def _collect(items: list[FindingDraft]) -> None:
        for item in items:
            key = (item.rule_id, item.line_number)
            if key not in seen_keys:
                seen_keys.add(key)
                findings.append(item)

    for hunk in parsed_file.hunks:
        added_line_numbers = {
            line.new_line for line in hunk.lines if line.type == "add" and line.new_line is not None
        }
        if not added_line_numbers:
            continue

        # 1. Try contiguous added blocks first
        block: list[DiffLine] = []
        for line in hunk.lines:
            if line.type == "add" and line.new_line is not None:
                block.append(line)
            else:
                if block:
                    tree = _try_parse_python(block)
                    if tree is not None:
                        _collect(_extract_snippet_findings(file_path, tree, block, added_line_numbers))
                    block = []
        if block:
            tree = _try_parse_python(block)
            if tree is not None:
                _collect(_extract_snippet_findings(file_path, tree, block, added_line_numbers))

        # 2. Also try the full post-patch hunk (catches multi-line edits spanning context+add)
        post_patch_lines = [
            line for line in hunk.lines if line.type in ("add", "context") and line.new_line is not None
        ]
        hunk_tree = _try_parse_python(post_patch_lines)
        if hunk_tree is not None:
            _collect(
                _extract_snippet_findings(file_path, hunk_tree, post_patch_lines, added_line_numbers)
            )

    return findings
