from app.services.diff_parser import parse_diff


def test_parse_empty_diff() -> None:
    parsed = parse_diff("")
    assert parsed.files == []
    assert parsed.total_files == 0
    assert parsed.total_additions == 0
    assert parsed.total_deletions == 0


def test_parse_multi_file_statuses_and_line_numbers() -> None:
    diff_text = """diff --git a/app/service.py b/app/service.py
index 1111111..2222222 100644
--- a/app/service.py
+++ b/app/service.py
@@ -10,4 +10,5 @@ def compute(x):
     y = x + 1
-    return y
+    z = y * 2
+    return z
     # end
@@ -30 +31,2 @@ def helper():
-    pass
+    a = 1
+    return a
diff --git a/app/new_file.py b/app/new_file.py
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/app/new_file.py
@@ -0,0 +1,2 @@
+def added():
+    return True
diff --git a/app/old_file.py b/app/old_file.py
deleted file mode 100644
index 4444444..0000000
--- a/app/old_file.py
+++ /dev/null
@@ -1,2 +0,0 @@
-def obsolete():
-    return False
diff --git a/app/before.py b/app/after.py
similarity index 90%
rename from app/before.py
rename to app/after.py
index 5555555..6666666 100644
--- a/app/before.py
+++ b/app/after.py
@@ -1,2 +1,2 @@
-NAME = "before"
+NAME = "after"
 # keep
"""
    parsed = parse_diff(diff_text)
    assert parsed.total_files == 4
    assert parsed.total_additions == 7
    assert parsed.total_deletions == 5

    modified = parsed.files[0]
    assert modified.status == "modified"
    assert modified.old_path == "app/service.py"
    assert modified.new_path == "app/service.py"
    assert modified.additions == 4
    assert modified.deletions == 2
    assert len(modified.hunks) == 2

    hunk1 = modified.hunks[0]
    assert [(line.type, line.old_line, line.new_line, line.content) for line in hunk1.lines] == [
        ("context", 10, 10, "    y = x + 1"),
        ("remove", 11, None, "    return y"),
        ("add", None, 11, "    z = y * 2"),
        ("add", None, 12, "    return z"),
        ("context", 12, 13, "    # end"),
    ]

    hunk2 = modified.hunks[1]
    assert hunk2.old_count == 1  # omitted ",count" defaults to 1
    assert hunk2.new_count == 2
    assert [(line.type, line.old_line, line.new_line) for line in hunk2.lines] == [
        ("remove", 30, None),
        ("add", None, 31),
        ("add", None, 32),
    ]

    added = parsed.files[1]
    assert added.status == "added"
    assert added.old_path is None
    assert added.new_path == "app/new_file.py"
    assert added.display_path == "app/new_file.py"
    assert added.additions == 2
    assert added.deletions == 0

    deleted = parsed.files[2]
    assert deleted.status == "deleted"
    assert deleted.old_path == "app/old_file.py"
    assert deleted.new_path is None
    assert deleted.display_path == "app/old_file.py"
    assert deleted.additions == 0
    assert deleted.deletions == 2

    renamed = parsed.files[3]
    assert renamed.status == "renamed"
    assert renamed.old_path == "app/before.py"
    assert renamed.new_path == "app/after.py"
    assert renamed.additions == 1
    assert renamed.deletions == 1


def test_parse_binary_and_no_newline_marker() -> None:
    diff_text = """diff --git a/assets/logo.png b/assets/logo.png
new file mode 100644
index 0000000..1234567
Binary files /dev/null and b/assets/logo.png differ
diff --git a/src/flag.txt b/src/flag.txt
index 1234567..89abcdef 100644
--- a/src/flag.txt
+++ b/src/flag.txt
@@ -1 +1 @@
-off
\\ No newline at end of file
+on
\\ No newline at end of file
"""
    parsed = parse_diff(diff_text)
    assert parsed.total_files == 2
    assert parsed.files[0].is_binary is True
    assert parsed.files[0].additions == 0
    assert parsed.files[0].hunks == []

    txt_file = parsed.files[1]
    assert txt_file.additions == 1
    assert txt_file.deletions == 1
    assert len(txt_file.hunks[0].lines) == 2


def test_parse_plus_and_minus_prefixes_inside_hunk_do_not_split_files() -> None:
    diff_text = """diff --git a/README.md b/README.md
index 1111111..2222222 100644
--- a/README.md
+++ b/README.md
@@ -1,2 +1,4 @@
 # Title
--- old divider
+++ new divider
+---
 """
    parsed = parse_diff(diff_text)
    assert parsed.total_files == 1
    lines = parsed.files[0].hunks[0].lines
    assert [line.type for line in lines] == ["context", "remove", "add", "add", "context"]
    assert lines[1].content == "-- old divider"
    assert lines[2].content == "++ new divider"
    assert lines[3].content == "---"


def test_parse_quoted_paths_with_spaces_and_crlf() -> None:
    diff_text = (
        'diff --git "a/docs/my notes.py" "b/docs/my notes.py"\r\n'
        '--- "a/docs/my notes.py"\r\n'
        '+++ "b/docs/my notes.py"\r\n'
        "@@ -1 +1 @@\r\n"
        "-x = 1\r\n"
        "+x = 2\r\n"
    )
    parsed = parse_diff(diff_text)
    assert parsed.total_files == 1
    assert parsed.files[0].display_path == "docs/my notes.py"
    assert parsed.files[0].additions == 1
    assert parsed.files[0].deletions == 1


def test_parse_plain_unified_diff_without_diff_git_header() -> None:
    diff_text = """--- a/legacy.py\t2026-01-01 00:00:00
+++ b/legacy.py\t2026-01-02 00:00:00
@@ -1,2 +1,2 @@
-value = 1
+value = 2
 return value
"""
    parsed = parse_diff(diff_text)
    assert parsed.total_files == 1
    assert parsed.files[0].display_path == "legacy.py"
    assert parsed.files[0].status == "modified"
    assert parsed.files[0].additions == 1
    assert parsed.files[0].deletions == 1
