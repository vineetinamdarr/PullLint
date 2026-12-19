from collections.abc import Iterator
from dataclasses import dataclass
import hashlib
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
        "bun.lock",
        "bun.lockb",
    }
)

DOC_EXTENSIONS = frozenset({".md", ".markdown", ".mdx", ".txt", ".rst"})
DATA_OR_MARKUP_EXTENSIONS = frozenset(
    {".json", ".yaml", ".yml", ".toml", ".xml", ".svg", ".csv", ".ini", ".cfg", ".lock", ".html"}
)
PYTHON_EXTENSIONS = frozenset({".py", ".pyi", ".pyw"})
JS_TS_EXTENSIONS = frozenset({".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte"})


def normalize_path(file_path: str) -> str:
    """Normalize file paths across platforms for fingerprinting and glob matching."""
    cleaned = file_path.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned


def compute_fingerprint(file_path: str, rule_id: str, line_content: str) -> str:
    """Deterministic SHA-256 fingerprint for baseline suppression matching."""
    canonical = f"{normalize_path(file_path)}|{rule_id.strip().upper()}|{line_content.strip()}"
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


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
    fingerprint: str = ""

    def with_fingerprint(self) -> "FindingDraft":
        if self.fingerprint:
            return self
        return FindingDraft(
            rule_id=self.rule_id,
            severity=self.severity,
            category=self.category,
            file_path=self.file_path,
            line_number=self.line_number,
            line_content=self.line_content,
            message=self.message,
            suggestion=self.suggestion,
            fingerprint=compute_fingerprint(self.file_path, self.rule_id, self.line_content),
        )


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
