from dataclasses import dataclass, field
import re
from typing import Any, Literal

LineType = Literal["add", "remove", "context"]
FileStatus = Literal["added", "modified", "deleted", "renamed"]

_DIFF_GIT_RE = re.compile(
    r'^diff --git (?:"((?:\\.|[^"\\])+)"|(\S+)) (?:"((?:\\.|[^"\\])+)"|(\S+))$'
)
_HUNK_HEADER_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$")


@dataclass
class DiffLine:
    type: LineType
    content: str
    old_line: int | None
    new_line: int | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "type": self.type,
            "content": self.content,
            "old_line": self.old_line,
            "new_line": self.new_line,
        }


@dataclass
class DiffHunk:
    header: str
    old_start: int
    old_count: int
    new_start: int
    new_count: int
    lines: list[DiffLine] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "header": self.header,
            "old_start": self.old_start,
            "old_count": self.old_count,
            "new_start": self.new_start,
            "new_count": self.new_count,
            "lines": [line.to_dict() for line in self.lines],
        }


@dataclass
class ParsedFile:
    old_path: str | None
    new_path: str | None
    status: FileStatus = "modified"
    additions: int = 0
    deletions: int = 0
    is_binary: bool = False
    hunks: list[DiffHunk] = field(default_factory=list)

    @property
    def display_path(self) -> str:
        return self.new_path or self.old_path or "unknown"


@dataclass
class ParsedDiff:
    files: list[ParsedFile] = field(default_factory=list)
    total_additions: int = 0
    total_deletions: int = 0

    @property
    def total_files(self) -> int:
        return len(self.files)


def _unescape_git_path(raw: str) -> str:
    """Unescape a C-quoted git path if needed."""
    result = raw.strip()
    if len(result) >= 2 and result[0] == '"' and result[-1] == '"':
        inner = result[1:-1]
        inner = inner.replace('\\"', '"').replace("\\\\", "\\").replace("\\t", "\t")
        return inner
    return result


def _strip_prefix(path: str, prefix: str) -> str | None:
    """Normalize a git header path, mapping /dev/null to None."""
    cleaned = _unescape_git_path(path)
    # Strip trailing timestamp separated by a tab (e.g. from `diff -u`)
    if "\t" in cleaned:
        cleaned = cleaned.split("\t", 1)[0].strip()
    if cleaned == "/dev/null":
        return None
    if cleaned.startswith(prefix):
        return cleaned[len(prefix) :]
    return cleaned


def _parse_diff_git_paths(line: str) -> tuple[str | None, str | None] | None:
    match = _DIFF_GIT_RE.match(line)
    if match:
        raw_old = match.group(1) or match.group(2)
        raw_new = match.group(3) or match.group(4)
        return _strip_prefix(raw_old, "a/"), _strip_prefix(raw_new, "b/")

    # Fallback for unquoted paths containing spaces (split on " b/" boundary)
    if line.startswith("diff --git a/"):
        body = line[len("diff --git ") :]
        marker = " b/"
        if marker in body:
            idx = body.find(marker)
            raw_old = body[:idx]
            raw_new = body[idx + 1 :]
            return _strip_prefix(raw_old, "a/"), _strip_prefix(raw_new, "b/")
    return None


def _finalize_file(file_entry: ParsedFile) -> None:
    """Normalize file status based on observed headers and paths."""
    if file_entry.old_path is None and file_entry.new_path is not None:
        file_entry.status = "added"
    elif file_entry.new_path is None and file_entry.old_path is not None:
        file_entry.status = "deleted"
    elif (
        file_entry.status == "modified"
        and file_entry.old_path is not None
        and file_entry.new_path is not None
        and file_entry.old_path != file_entry.new_path
    ):
        file_entry.status = "renamed"


def parse_diff(diff_text: str) -> ParsedDiff:
    """Parse a multi-file unified git diff into structured files, hunks, and lines."""
    if not diff_text:
        return ParsedDiff()

    normalized = diff_text.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.splitlines()

    files: list[ParsedFile] = []
    current_file: ParsedFile | None = None
    current_hunk: DiffHunk | None = None

    old_line_num = 0
    new_line_num = 0
    remaining_old = 0
    remaining_new = 0

    def _inside_hunk() -> bool:
        return current_hunk is not None and (remaining_old > 0 or remaining_new > 0)

    def _start_new_file(old_path: str | None, new_path: str | None) -> ParsedFile:
        nonlocal current_file, current_hunk, remaining_old, remaining_new
        if current_file is not None:
            _finalize_file(current_file)
            files.append(current_file)
        current_file = ParsedFile(old_path=old_path, new_path=new_path)
        current_hunk = None
        remaining_old = 0
        remaining_new = 0
        return current_file

    i = 0
    total_lines = len(lines)
    while i < total_lines:
        line = lines[i]

        # Standard git file boundary (only outside remaining hunk counts)
        if not _inside_hunk() and line.startswith("diff --git "):
            parsed_paths = _parse_diff_git_paths(line)
            if parsed_paths is not None:
                _start_new_file(*parsed_paths)
            else:
                _start_new_file(None, None)
            i += 1
            continue

        # Fallback for plain unified diffs (`diff -u`) without `diff --git`
        if (
            not _inside_hunk()
            and line.startswith("--- ")
            and i + 1 < total_lines
            and lines[i + 1].startswith("+++ ")
        ):
            old_header_path = _strip_prefix(line[4:], "a/")
            new_header_path = _strip_prefix(lines[i + 1][4:], "b/")
            if current_file is None or current_hunk is not None:
                _start_new_file(old_header_path, new_header_path)
            else:
                current_file.old_path = old_header_path
                current_file.new_path = new_header_path
            i += 2
            continue

        if current_file is None:
            i += 1
            continue

        # File-level metadata outside active hunk content
        if not _inside_hunk():
            if line.startswith("new file mode"):
                current_file.status = "added"
                current_file.old_path = None
                i += 1
                continue
            if line.startswith("deleted file mode"):
                current_file.status = "deleted"
                current_file.new_path = None
                i += 1
                continue
            if line.startswith("rename from "):
                current_file.status = "renamed"
                current_file.old_path = _unescape_git_path(line[len("rename from ") :])
                i += 1
                continue
            if line.startswith("rename to "):
                current_file.status = "renamed"
                current_file.new_path = _unescape_git_path(line[len("rename to ") :])
                i += 1
                continue
            if line.startswith("Binary files ") or line == "GIT binary patch":
                current_file.is_binary = True
                i += 1
                continue
            if line.startswith(
                (
                    "index ",
                    "old mode ",
                    "new mode ",
                    "similarity index ",
                    "dissimilarity index ",
                    "copy from ",
                    "copy to ",
                )
            ):
                i += 1
                continue

            hunk_match = _HUNK_HEADER_RE.match(line)
            if hunk_match:
                old_start = int(hunk_match.group(1))
                old_count = int(hunk_match.group(2)) if hunk_match.group(2) is not None else 1
                new_start = int(hunk_match.group(3))
                new_count = int(hunk_match.group(4)) if hunk_match.group(4) is not None else 1

                current_hunk = DiffHunk(
                    header=line,
                    old_start=old_start,
                    old_count=old_count,
                    new_start=new_start,
                    new_count=new_count,
                )
                current_file.hunks.append(current_hunk)
                old_line_num = old_start
                new_line_num = new_start
                remaining_old = old_count
                remaining_new = new_count
                i += 1
                continue

            # Ignore trailing metadata lines like "\ No newline at end of file"
            if line.startswith("\\ No newline at end of file"):
                i += 1
                continue

            # Unrecognized text outside a hunk (e.g. git email preamble) is skipped
            i += 1
            continue

        # Inside an active hunk body
        if line.startswith("\\ No newline at end of file"):
            i += 1
            continue

        if line.startswith("+"):
            current_hunk.lines.append(
                DiffLine(
                    type="add",
                    content=line[1:],
                    old_line=None,
                    new_line=new_line_num,
                )
            )
            current_file.additions += 1
            new_line_num += 1
            remaining_new = max(0, remaining_new - 1)
        elif line.startswith("-"):
            current_hunk.lines.append(
                DiffLine(
                    type="remove",
                    content=line[1:],
                    old_line=old_line_num,
                    new_line=None,
                )
            )
            current_file.deletions += 1
            old_line_num += 1
            remaining_old = max(0, remaining_old - 1)
        elif line.startswith(" "):
            current_hunk.lines.append(
                DiffLine(
                    type="context",
                    content=line[1:],
                    old_line=old_line_num,
                    new_line=new_line_num,
                )
            )
            old_line_num += 1
            new_line_num += 1
            remaining_old = max(0, remaining_old - 1)
            remaining_new = max(0, remaining_new - 1)
        elif line == "":
            # Some copy-pasted diffs drop the leading space on blank context lines
            current_hunk.lines.append(
                DiffLine(
                    type="context",
                    content="",
                    old_line=old_line_num,
                    new_line=new_line_num,
                )
            )
            old_line_num += 1
            new_line_num += 1
            remaining_old = max(0, remaining_old - 1)
            remaining_new = max(0, remaining_new - 1)
        else:
            # Unexpected line ends the current hunk safely and is re-evaluated outside
            remaining_old = 0
            remaining_new = 0
            current_hunk = None
            continue

        i += 1

    if current_file is not None:
        _finalize_file(current_file)
        files.append(current_file)

    total_additions = sum(f.additions for f in files)
    total_deletions = sum(f.deletions for f in files)
    return ParsedDiff(
        files=files,
        total_additions=total_additions,
        total_deletions=total_deletions,
    )
