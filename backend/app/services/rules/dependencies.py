from pathlib import PurePosixPath
import re

from app.services.diff_parser import ParsedDiff, ParsedFile
from app.services.rules import FindingDraft, format_line_content, iter_added_lines, normalize_path

_REQ_FILE_RE = re.compile(r"^requirements(?:[-_][A-Za-z0-9_]+)?\.txt$", re.I)
_PIN_OP_RE = re.compile(r"(?:===|==|~=|!=|>=|<=|>|<|@)")
_SUSPICIOUS_PY_INSTALL_RE = re.compile(
    r"(?i)(?:(?:\b(?:git|hg|svn|bzr)\+(?:https?|ssh|git|file)://)|\bhttps?://|\bfile://|--extra-index-url\s+http://|--trusted-host\b)"
)
_INSECURE_HTTP_RE = re.compile(r"(?i)\bhttp://")

_PY_PKG_LINE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9.,_\s-]+\])?\s*(?:;.*)?$")
_TOML_SECTION_RE = re.compile(r"^\s*\[([^\]]+)\]\s*$")
_TOML_DEPS_KEY_RE = re.compile(r"""^\s*(?:["']?dependencies["']?|["']?optional-dependencies["']?)\s*=\s*\[""")
_TOML_STRING_ITEM_RE = re.compile(r"""["']([^"']+)["']""")
_POETRY_DEP_RE = re.compile(r"""^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*["']([^"']*)["']""")

_JSON_DEP_SECTION_RE = re.compile(
    r"""^\s*"(dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:\s*\{"""
)
_JSON_DEP_ENTRY_RE = re.compile(r"""^\s*"([^"]+)"\s*:\s*"([^"]*)"\s*,?\s*$""")
_JS_UNPINNED_VALUES = frozenset({"", "*", "latest", "next", "canary", "beta", "alpha", "x"})
_JS_SUSPICIOUS_PREFIXES = ("http://", "https://", "git://", "git+", "file:", "github:")

_JS_LOCKFILES = frozenset(
    {"package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"}
)


def _is_requirements_file(file_path: str) -> bool:
    name = PurePosixPath(normalize_path(file_path)).name
    return bool(_REQ_FILE_RE.match(name))


def _is_pyproject_file(file_path: str) -> bool:
    return PurePosixPath(normalize_path(file_path)).name.lower() == "pyproject.toml"


def _is_package_json(file_path: str) -> bool:
    return PurePosixPath(normalize_path(file_path)).name.lower() == "package.json"


def _check_requirements_txt(parsed_file: ParsedFile) -> list[FindingDraft]:
    findings: list[FindingDraft] = []
    file_path = parsed_file.display_path

    for _hunk, line in iter_added_lines(parsed_file):
        raw = line.content.strip()
        line_num = line.new_line
        assert line_num is not None
        if not raw or raw.startswith("#"):
            continue
        if raw.startswith(("-r ", "--requirement", "-c ", "--constraint", "-e .")):
            continue

        if _SUSPICIOUS_PY_INSTALL_RE.search(raw):
            is_insecure_http = bool(_INSECURE_HTTP_RE.search(raw))
            findings.append(
                FindingDraft(
                    rule_id="DEP002",
                    severity="critical" if is_insecure_http else "warning",
                    category="security",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=format_line_content(raw),
                    message=(
                        "Insecure plain HTTP dependency source detected."
                        if is_insecure_http
                        else "Direct URL or VCS dependency install detected."
                    ),
                    suggestion=(
                        "Install packages from a verified HTTPS registry with pinned versions "
                        "(or commit hashes / checksums) instead of raw URLs or HTTP sources."
                    ),
                )
            )
            continue

        if raw.startswith("-"):
            continue

        # Strip inline comment
        spec = raw.split("#", 1)[0].strip()
        if not spec:
            continue
        if _PY_PKG_LINE_RE.match(spec) and not _PIN_OP_RE.search(spec):
            findings.append(
                FindingDraft(
                    rule_id="DEP001",
                    severity="warning",
                    category="hygiene",
                    file_path=file_path,
                    line_number=line_num,
                    line_content=format_line_content(raw),
                    message=f"Unpinned dependency '{spec.split(';', 1)[0].strip()}' has no version constraint.",
                    suggestion=(
                        "Pin the dependency version (e.g., 'package==1.2.3' or 'package>=1.2,<2.0') "
                        "for reproducible, tamper-resistant builds."
                    ),
                )
            )

    return findings


def _check_pyproject_toml(parsed_file: ParsedFile) -> list[FindingDraft]:
    findings: list[FindingDraft] = []
    file_path = parsed_file.display_path

    for hunk in parsed_file.hunks:
        in_deps_array = False
        section = ""

        for line in hunk.lines:
            if line.type == "remove":
                continue

            stripped = line.content.strip()
            sec_match = _TOML_SECTION_RE.match(stripped)
            if sec_match:
                section = sec_match.group(1).strip().lower()
                in_deps_array = False
                continue

            if _TOML_DEPS_KEY_RE.match(stripped):
                in_deps_array = "]" not in stripped
                if line.type == "add" and line.new_line is not None:
                    # Handle single-line dependencies = ["requests"]
                    bracket_start = stripped.find("[")
                    segment = stripped[bracket_start:] if bracket_start != -1 else stripped
                    for item in _TOML_STRING_ITEM_RE.findall(segment):
                        _inspect_pyproject_dep_item(findings, file_path, line.new_line, line.content, item)
                continue

            if in_deps_array:
                if line.type == "add" and line.new_line is not None:
                    for item in _TOML_STRING_ITEM_RE.findall(stripped):
                        _inspect_pyproject_dep_item(findings, file_path, line.new_line, line.content, item)
                if "]" in stripped:
                    in_deps_array = False
                continue

            if section in {"tool.poetry.dependencies", "tool.poetry.group.dev.dependencies"}:
                if line.type == "add" and line.new_line is not None and stripped and not stripped.startswith("#"):
                    poetry_match = _POETRY_DEP_RE.match(stripped)
                    if poetry_match:
                        pkg, ver = poetry_match.groups()
                        if pkg.lower() == "python":
                            continue
                        ver_clean = ver.strip().lower()
                        if _SUSPICIOUS_PY_INSTALL_RE.search(ver_clean):
                            is_http = bool(_INSECURE_HTTP_RE.search(ver_clean))
                            findings.append(
                                FindingDraft(
                                    rule_id="DEP002",
                                    severity="critical" if is_http else "warning",
                                    category="security",
                                    file_path=file_path,
                                    line_number=line.new_line,
                                    line_content=format_line_content(line.content),
                                    message=f"Suspicious direct URL source for dependency '{pkg}'.",
                                    suggestion="Use a pinned HTTPS registry release instead of a direct URL.",
                                )
                            )
                        elif ver_clean in {"", "*"}:
                            findings.append(
                                FindingDraft(
                                    rule_id="DEP001",
                                    severity="warning",
                                    category="hygiene",
                                    file_path=file_path,
                                    line_number=line.new_line,
                                    line_content=format_line_content(line.content),
                                    message=f"Unpinned Poetry dependency '{pkg} = \"{ver}\"'.",
                                    suggestion="Specify an explicit version constraint (e.g., '^1.2.0' or '1.2.3').",
                                )
                            )

    return findings


def _inspect_pyproject_dep_item(
    findings: list[FindingDraft],
    file_path: str,
    line_num: int,
    raw_content: str,
    item: str,
) -> None:
    cleaned = item.strip()
    if not cleaned:
        return
    if _SUSPICIOUS_PY_INSTALL_RE.search(cleaned):
        is_http = bool(_INSECURE_HTTP_RE.search(cleaned))
        findings.append(
            FindingDraft(
                rule_id="DEP002",
                severity="critical" if is_http else "warning",
                category="security",
                file_path=file_path,
                line_number=line_num,
                line_content=format_line_content(raw_content),
                message=(
                    "Insecure plain HTTP dependency source detected."
                    if is_http
                    else "Direct URL or VCS dependency install detected."
                ),
                suggestion=(
                    "Install packages from a verified HTTPS registry with pinned versions "
                    "instead of raw URLs or git links."
                ),
            )
        )
        return

    if _PY_PKG_LINE_RE.match(cleaned) and not _PIN_OP_RE.search(cleaned):
        findings.append(
            FindingDraft(
                rule_id="DEP001",
                severity="warning",
                category="hygiene",
                file_path=file_path,
                line_number=line_num,
                line_content=format_line_content(raw_content),
                message=f"Unpinned dependency '{cleaned}' in pyproject.toml.",
                suggestion="Add an explicit version constraint such as '==1.2.3' or '>=1.2,<2.0'.",
            )
        )


def _check_package_json(parsed_file: ParsedFile) -> list[FindingDraft]:
    findings: list[FindingDraft] = []
    file_path = parsed_file.display_path

    for hunk in parsed_file.hunks:
        in_dep_section = False
        brace_depth = 0

        for line in hunk.lines:
            if line.type == "remove":
                continue

            stripped = line.content.strip()
            if not in_dep_section and _JSON_DEP_SECTION_RE.match(stripped):
                in_dep_section = True
                brace_depth = stripped.count("{") - stripped.count("}")
                if brace_depth <= 0:
                    in_dep_section = False
                continue

            if in_dep_section:
                if line.type == "add" and line.new_line is not None:
                    entry = _JSON_DEP_ENTRY_RE.match(stripped)
                    if entry:
                        pkg, version = entry.groups()
                        ver_lower = version.strip().lower()
                        if ver_lower.startswith(_JS_SUSPICIOUS_PREFIXES):
                            is_http = ver_lower.startswith("http://")
                            findings.append(
                                FindingDraft(
                                    rule_id="DEP002",
                                    severity="critical" if is_http else "warning",
                                    category="security",
                                    file_path=file_path,
                                    line_number=line.new_line,
                                    line_content=format_line_content(line.content),
                                    message=(
                                        f"Insecure HTTP dependency URL for '{pkg}'."
                                        if is_http
                                        else f"Direct URL/git/file dependency install for '{pkg}'."
                                    ),
                                    suggestion=(
                                        "Prefer vetted registry versions with integrity hashes "
                                        "recorded in your lockfile."
                                    ),
                                )
                            )
                        elif ver_lower in _JS_UNPINNED_VALUES:
                            findings.append(
                                FindingDraft(
                                    rule_id="DEP001",
                                    severity="warning",
                                    category="hygiene",
                                    file_path=file_path,
                                    line_number=line.new_line,
                                    line_content=format_line_content(line.content),
                                    message=f"Unpinned npm dependency '{pkg}': \"{version}\".",
                                    suggestion=(
                                        "Replace '*'/'latest' with a specific version or semver "
                                        "range (e.g., '^1.2.3') and commit the updated lockfile."
                                    ),
                                )
                            )

                brace_depth += stripped.count("{") - stripped.count("}")
                if brace_depth <= 0:
                    in_dep_section = False

    return findings


def run_dependency_rules(parsed_file: ParsedFile) -> list[FindingDraft]:
    """Scan added lines of dependency manifests for unpinned or suspicious installs."""
    if parsed_file.status == "deleted":
        return []
    file_path = parsed_file.display_path
    if _is_requirements_file(file_path):
        return _check_requirements_txt(parsed_file)
    if _is_pyproject_file(file_path):
        return _check_pyproject_toml(parsed_file)
    if _is_package_json(file_path):
        return _check_package_json(parsed_file)
    return []


def run_dependency_diff_rules(parsed_diff: ParsedDiff) -> list[FindingDraft]:
    """Emit diff-wide DEP003 hints when package.json changes without a lockfile."""
    changed_paths = {normalize_path(f.display_path) for f in parsed_diff.files}
    lockfile_dirs: set[str] = set()
    for path in changed_paths:
        posix = PurePosixPath(path)
        if posix.name.lower() in _JS_LOCKFILES:
            lockfile_dirs.add("" if str(posix.parent) == "." else str(posix.parent))

    findings: list[FindingDraft] = []
    for parsed_file in parsed_diff.files:
        if parsed_file.status == "deleted" or not _is_package_json(parsed_file.display_path):
            continue
        norm = normalize_path(parsed_file.display_path)
        posix = PurePosixPath(norm)
        pkg_dir = "" if str(posix.parent) == "." else str(posix.parent)
        # Accept a lockfile in the same directory or at repository root (monorepo workspaces)
        if pkg_dir in lockfile_dirs or "" in lockfile_dirs:
            continue

        anchor_line = 1
        anchor_content = "package.json"
        for _hunk, line in iter_added_lines(parsed_file):
            if line.new_line is not None:
                anchor_line = line.new_line
                anchor_content = format_line_content(line.content)
                break

        findings.append(
            FindingDraft(
                rule_id="DEP003",
                severity="info",
                category="hygiene",
                file_path=parsed_file.display_path,
                line_number=anchor_line,
                line_content=anchor_content,
                message="package.json changed without a corresponding lockfile update.",
                suggestion=(
                    "Run your package manager install command and commit package-lock.json, "
                    "pnpm-lock.yaml, or yarn.lock to prevent dependency drift."
                ),
            )
        )

    return findings
