from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Literal

from app.services.diff_parser import DiffHunk, DiffLine, ParsedFile

Severity = Literal["critical", "warning", "info"]
Category = Literal["secrets", "security", "hygiene", "complexity"]

LOCKFILE_NAMES = frozenset(
    {
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "poetry.lock",
        "cargo.lock",
        "uv.lock",
        "composer.lock",
        "gemfile.lock",
        "pipfile.lock",
    }
)

DOC_EXTENSIONS = frozenset({".md", ".markdown", ".mdx", ".txt", ".rst"})
DATA_OR_MARKUP_EXTENSIONS = frozenset(
    {".json", ".yaml", ".yml", ".toml", ".xml", ".svg", ".csv", ".ini", ".cfg", ".lock", ".html"}
)
PYTHON_EXTENSIONS = frozenset({".py", ".pyi", ".pyw"})
JS_TS_EXTENSIONS = frozenset({".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte"})


@dataclass(frozen=True)
class FindingDraft:
    """Unsaved static-analysis finding returned by individual rule modules."""

    rule_id: str
    severity: Severity
    category: Category
    file_path: str
    line_number: int
    line_content: str
    message: str
    suggestion: str


def get_extension(file_path: str) -> str:
    return PurePosixPath(file_path).suffix.lower()


def is_lock_or_minified(file_path: str) -> bool:
    name = PurePosixPath(file_path).name.lower()
    if name in LOCKFILE_NAMES:
        return True
    return name.endswith((".min.js", ".min.css", ".map", ".pb.go", "_pb2.py"))


def is_doc_file(file_path: str) -> bool:
    return get_extension(file_path) in DOC_EXTENSIONS


def is_data_or_markup_file(file_path: str) -> bool:
    return get_extension(file_path) in DATA_OR_MARKUP_EXTENSIONS


def is_comment_line(content: str) -> bool:
    stripped = content.lstrip()
    if not stripped:
        return False
    return stripped.startswith(("#", "//", "/*", "*/", "*", "<!--", "-->", "-- "))


def format_line_content(content: str, max_len: int = 500) -> str:
    trimmed = content.strip()
    if len(trimmed) > max_len:
        return trimmed[: max_len - 3] + "..."
    return trimmed


def iter_added_lines(parsed_file: ParsedFile) -> Iterator[tuple[DiffHunk, DiffLine]]:
    """Yield (hunk, line) strictly for added lines that carry a valid new_line number."""
    for hunk in parsed_file.hunks:
        for line in hunk.lines:
            if line.type == "add" and line.new_line is not None:
                yield hunk, line
