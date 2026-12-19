from app.services.diff_parser import parse_diff
from app.services.rule_engine import analyze_diff, compute_risk_score
from app.services.rules import FindingDraft


def _single_file_diff(path: str, added_lines: list[str], start_line: int = 1) -> str:
    body = "\n".join(f"+{line}" for line in added_lines)
    count = len(added_lines)
    return (
        f"diff --git a/{path} b/{path}\n"
        "new file mode 100644\n"
        "--- /dev/null\n"
        f"+++ b/{path}\n"
        f"@@ -0,0 +{start_line},{count} @@\n"
        f"{body}\n"
    )


def test_rules_run_only_on_added_lines() -> None:
    secret_pw = 'password = "SuperRealProdPassword99!"'
    diff_text = f"""diff --git a/app/legacy.py b/app/legacy.py
index 1111111..2222222 100644
--- a/app/legacy.py
+++ b/app/legacy.py
@@ -1,4 +1,3 @@
 {secret_pw}
-result = eval(user_input)
-print("debug")
+result = safe_parse(user_input)
 return result
"""
    analysis = analyze_diff(parse_diff(diff_text))
    assert analysis.findings == []
    assert analysis.risk_score == 0
    assert analysis.risk_rating == "Low"


def test_secrets_rules_detect_credentials_and_skip_placeholders() -> None:
    pem_header = "-----BEGIN RSA " + "PRIVATE KEY-----"
    aws_key = "AKIA" + "9876543210ABCDEF"
    gh_token = "ghp_" + "A1b2C3d4E5" * 3 + "Z9y8X7"
    high_entropy_val = "k9Q2mV7xP4nL8rT3wZ6cB1jH5fD0"

    diff_text = _single_file_diff(
        "app/config.py",
        [
            pem_header,
            f'aws_id = "{aws_key}"',
            f'github_token = "{gh_token}"',
            'db_password = "MyActualDbPassword!2026"',
            f'webhook_token = "{high_entropy_val}"',
            'password = "your_password_here"',
            'api_key = "<REPLACE_ME>"',
            'client_secret = "changeme"',
        ],
    )
    analysis = analyze_diff(parse_diff(diff_text))
    rule_lines = {(f.rule_id, f.line_number) for f in analysis.findings}
    assert ("SCR001", 1) in rule_lines
    assert ("SCR002", 2) in rule_lines
    assert ("SCR003", 3) in rule_lines
    assert ("SCR004", 4) in rule_lines
    assert ("SCR005", 5) in rule_lines
    # SCR002/SCR003 suppress duplicate SCR004 on lines 2 & 3
    assert ("SCR004", 2) not in rule_lines
    assert ("SCR004", 3) not in rule_lines
    # Placeholders ignored
    assert all(f.line_number not in {6, 7, 8} for f in analysis.findings)


def test_security_rules_detect_vulns_and_avoid_common_false_positives() -> None:
    diff_text = _single_file_diff(
        "app/vuln.py",
        [
            "out = eval(payload)",
            "query = f\"SELECT * FROM users WHERE email = '{email}'\"",
            'query2 = "DELETE FROM sessions WHERE id = " + sid',
            "subprocess.run(cmd, shell=True)",
            "requests.get(url, verify=False)",
            "data = pickle.loads(raw)",
            "cfg = yaml.load(text)",
            "digest = hashlib.md5(blob).hexdigest()",
            'el.innerHTML = user_html',
            # Safe lines that must NOT trigger security rules
            'safe_match = pattern.exec(text)',
            'cursor.execute("SELECT * FROM users WHERE id = %s", (user_id,))',
            "safe_cfg = yaml.safe_load(text)",
            "# eval(untrusted) should never be used",
        ],
    )
    analysis = analyze_diff(parse_diff(diff_text))
    rule_lines = {(f.rule_id, f.line_number) for f in analysis.findings}
    assert ("SEC001", 1) in rule_lines
    assert ("SEC002", 2) in rule_lines
    assert ("SEC002", 3) in rule_lines
    assert ("SEC003", 4) in rule_lines
    assert ("SEC004", 5) in rule_lines
    assert ("SEC005", 6) in rule_lines
    assert ("SEC005", 7) in rule_lines
    assert ("SEC007", 8) in rule_lines
    assert ("SEC006", 9) in rule_lines
    assert all(
        not (f.category == "security" and f.line_number in {10, 11, 12, 13})
        for f in analysis.findings
    )


def test_hygiene_rules_python_and_typescript() -> None:
    py_diff = _single_file_diff(
        "app/handler.py",
        [
            'print("debugging request")',
            "# TODO: validate payload schema",
            "# return compute_old_total(items)",
            "breakpoint()",
            "except:",
            "# Return early if user does not exist",
            "# noqa: F401",
        ],
    )
    ts_diff = _single_file_diff(
        "src/widget.ts",
        [
            'console.log("state", state);',
            "// FIXME: remove mock branch",
            "// const legacy = fetchOldData();",
            "try { run(); } catch (err) {}",
            "debugger;",
        ],
    )
    analysis = analyze_diff(parse_diff(py_diff + ts_diff))
    py_rules = {(f.rule_id, f.line_number) for f in analysis.findings if f.file_path == "app/handler.py"}
    ts_rules = {(f.rule_id, f.line_number) for f in analysis.findings if f.file_path == "src/widget.ts"}

    assert ("HYG001", 1) in py_rules
    assert ("HYG002", 2) in py_rules
    assert ("HYG003", 3) in py_rules
    assert ("HYG004", 4) in py_rules
    assert ("HYG005", 5) in py_rules
    assert all(line not in {6, 7} for _rid, line in py_rules)

    assert ("HYG001", 1) in ts_rules
    assert ("HYG002", 2) in ts_rules
    assert ("HYG003", 3) in ts_rules
    assert ("HYG005", 4) in ts_rules
    assert ("HYG004", 5) in ts_rules


def test_complexity_rules_nesting_long_line_large_hunk_and_function() -> None:
    long_line = 'message = "' + "x" * 130 + '"'
    url_only_line = '"https://example.com/' + "a" * 130 + '"'
    deep_py = [
        "def process(items):",
        "    if items:",
        "        for item in items:",
        "            if item.active:",
        "                if item.score > 10:",
        "                    return item.id",
        long_line,
        url_only_line,
    ]
    deep_js = [
        "function check(a, b, c, d) {",
        "  if (a) {",
        "    if (b) {",
        "      if (c) {",
        "        if (d) {",
        "          return true;",
        "        }",
        "      }",
        "    }",
        "  }",
        "}",
    ]
    large_func = ["def huge_fn():"] + [f"    v{i} = {i}" for i in range(52)]

    combined = (
        _single_file_diff("app/deep.py", deep_py)
        + _single_file_diff("src/deep.js", deep_js)
        + _single_file_diff("app/huge.py", large_func)
    )
    analysis = analyze_diff(parse_diff(combined))

    deep_py_rules = {(f.rule_id, f.line_number) for f in analysis.findings if f.file_path == "app/deep.py"}
    assert ("CMP001", 5) in deep_py_rules
    assert ("CMP001", 6) in deep_py_rules
    assert ("CMP002", 7) in deep_py_rules
    assert ("CMP002", 8) not in deep_py_rules

    deep_js_rules = {(f.rule_id, f.line_number) for f in analysis.findings if f.file_path == "src/deep.js"}
    assert ("CMP001", 5) in deep_js_rules

    huge_rules = {f.rule_id for f in analysis.findings if f.file_path == "app/huge.py"}
    assert "CMP003" in huge_rules
    assert "CMP004" in huge_rules


def test_markdown_skips_code_rules_but_still_scans_secrets() -> None:
    gh_token = "ghp_" + "Z9y8X7w6V5" * 3 + "A1b2C3"
    diff_text = _single_file_diff(
        "docs/GUIDE.md",
        [
            "Example: `eval(code)` and `console.log(1)`",
            f"Leaked token: {gh_token}",
        ],
    )
    analysis = analyze_diff(parse_diff(diff_text))
    assert len(analysis.findings) == 1
    assert analysis.findings[0].rule_id == "SCR003"


def test_risk_score_calculation_and_thresholds() -> None:
    def make(sev: str) -> FindingDraft:
        return FindingDraft(
            rule_id="TST001",
            severity=sev,  # type: ignore[arg-type]
            category="hygiene",
            file_path="a.py",
            line_number=1,
            line_content="x",
            message="m",
            suggestion="s",
        )

    assert compute_risk_score([], 0) == (0, "Low")
    assert compute_risk_score([make("warning"), make("info"), make("info")], 50) == (12, "Low")
    assert compute_risk_score([make("critical")], 10) == (25, "Medium")
    assert compute_risk_score([make("critical"), make("critical"), make("warning"), make("info")], 10) == (60, "High")

    # Large diff bonuses are non-cumulative
    assert compute_risk_score([], 300) == (0, "Low")
    assert compute_risk_score([], 301) == (5, "Low")
    assert compute_risk_score([], 800) == (5, "Low")
    assert compute_risk_score([], 801) == (10, "Low")

    # Cap at 100
    assert compute_risk_score([make("critical")] * 5, 900) == (100, "High")
