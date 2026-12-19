import base64
import json

import httpx
import pytest
from sqlalchemy import create_engine, text

from app.db import _apply_additive_migrations
from app.routes import reviews as reviews_route
from app.services.diff_parser import parse_diff
from app.services.policy import PolicyError, load_policy
from app.services.rule_engine import analyze_diff
from app.services.rules import compute_fingerprint
from app.services.rules.ast_checks import run_ast_rules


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


def test_policy_loader_validation_and_glob_matching() -> None:
    policy = load_policy(
        """
ignore_paths:
  - "tests/**"
  - "*.lock"
severity_overrides:
  hyg001: info
disabled_rules:
  - cmp002
allowlist_patterns:
  - "SAFE_MARKER"
fail_on_risk_score: 40
"""
    )
    assert policy.should_ignore_path("tests/unit/test_app.py") is True
    assert policy.should_ignore_path("tests/test_root.py") is True
    assert policy.should_ignore_path("frontend/yarn.lock") is True
    assert policy.should_ignore_path("src/app.py") is False
    assert policy.disabled_rules == frozenset({"CMP002"})
    assert policy.severity_overrides == {"HYG001": "info"}
    assert policy.evaluate_policy_passed(39) is True
    assert policy.evaluate_policy_passed(40) is False

    for bad_yaml in [
        "ignore_paths: [unclosed",
        "- just\n- a\n- list",
        "severity_overrides:\n  HYG001: blocker",
        "allowlist_patterns:\n  - '[invalid('",
        "fail_on_risk_score: 120",
        "fail_on_risk_score: true",
    ]:
        with pytest.raises(PolicyError):
            load_policy(bad_yaml)


def test_policy_applies_overrides_disabled_ignore_and_allowlist() -> None:
    diff_text = (
        _single_file_diff(
            "tests/test_demo.py",
            ['print("ignored because of tests/**")', "eval(x)"],
        )
        + _single_file_diff(
            "app/main.py",
            [
                'print("downgraded to info")',
                'print("SAFE_MARKER skipped")',
                'x = "' + "a" * 130 + '"',
            ],
        )
    )
    policy = load_policy(
        """
ignore_paths:
  - "tests/**"
severity_overrides:
  HYG001: info
disabled_rules:
  - CMP002
allowlist_patterns:
  - "SAFE_MARKER"
fail_on_risk_score: 2
"""
    )
    result = analyze_diff(parse_diff(diff_text), policy=policy)
    assert len(result.findings) == 1
    finding = result.findings[0]
    assert finding.file_path == "app/main.py"
    assert finding.rule_id == "HYG001"
    assert finding.severity == "info"
    assert result.risk_score == 2
    assert result.policy_passed is False
    assert result.fail_on_risk_score == 2


def test_fingerprint_is_deterministic_and_normalized() -> None:
    fp1 = compute_fingerprint("./app\\auth.py", "sec001", "  return eval(x)  ")
    fp2 = compute_fingerprint("app/auth.py", "SEC001", "return eval(x)")
    fp3 = compute_fingerprint("app/auth.py", "SEC001", "return safe(x)")
    assert len(fp1) == 64
    assert fp1 == fp2
    assert fp1 != fp3


def test_ast_rules_detect_complexity_mutable_defaults_multiline_calls_and_silent_except() -> None:
    py_lines = [
        "import subprocess",
        "def complex_fn(a, b, c, d, e, f, items=[]):",
        "    if a:",
        "        if b:",
        "            if c:",
        "                if d:",
        "                    if e:",
        "                        return 1",
        "    if a and b and c and d and e and f:",
        "        return 2",
        "    for i in items:",
        "        if i > 0:",
        "            return i",
        "    return 0",
        "",
        "def run_cmd(cmd):",
        "    subprocess.run(",
        "        cmd,",
        "        shell=True,",
        "    )",
        "    mod = __import__('os')",
        "    try:",
        "        return mod.name",
        "    except ValueError:",
        "        pass",
        "    except RuntimeError:",
        "        ...",
    ]
    parsed = parse_diff(_single_file_diff("app/ast_sample.py", py_lines))
    ast_findings = run_ast_rules(parsed.files[0])
    by_rule = {}
    for f in ast_findings:
        by_rule.setdefault(f.rule_id, []).append(f)

    assert "AST001" in by_rule  # nesting depth 5 > 4 and cyclomatic complexity > 10
    assert any(f.line_number == 2 for f in by_rule["AST001"])
    assert "AST002" in by_rule  # items=[]
    assert any(f.line_number == 2 for f in by_rule["AST002"])
    assert "AST003" in by_rule  # multi-line subprocess.run(..., shell=True) and __import__
    assert {f.line_number for f in by_rule["AST003"]} >= {17, 21}
    assert "AST004" in by_rule  # except ValueError: pass and except RuntimeError: ...
    assert {f.line_number for f in by_rule["AST004"]} == {24, 26}

    # Through full rule_engine: multi-line call AST003 and __import__ AST003 both survive
    engine_res = analyze_diff(parsed)
    engine_rules = {f.rule_id for f in engine_res.findings}
    assert {"AST001", "AST002", "AST003", "AST004"}.issubset(engine_rules)


def test_ast_rules_skip_partial_syntax_errors_gracefully() -> None:
    partial_diff = _single_file_diff(
        "app/broken.py",
        [
            "if unclosed_call(",
            "    x = 1",
        ],
    )
    parsed = parse_diff(partial_diff)
    assert run_ast_rules(parsed.files[0]) == []


def test_dependency_rules_requirements_pyproject_package_json_and_drift() -> None:
    req_diff = _single_file_diff(
        "requirements.txt",
        [
            "requests",
            "fastapi==0.115.0",
            "httpx>=0.27.0",
            "mylib @ http://evil.example/mylib.whl",
            "custompkg @ git+https://github.com/org/repo.git@main",
        ],
    )
    pyproject_diff = _single_file_diff(
        "pyproject.toml",
        [
            "[project]",
            'name = "demo"',
            "dependencies = [",
            '  "click",',
            '  "pydantic>=2.7.0",',
            '  "bad @ http://insecure.example/pkg.tgz",',
            "]",
        ],
    )
    pkg_diff = _single_file_diff(
        "frontend/package.json",
        [
            "{",
            '  "dependencies": {',
            '    "lodash": "latest",',
            '    "react": "^18.3.1",',
            '    "evil": "http://insecure.example/evil.tgz",',
            '    "forked": "git+https://github.com/org/fork.git"',
            "  }",
            "}",
        ],
    )
    analysis = analyze_diff(parse_diff(req_diff + pyproject_diff + pkg_diff))
    found = {(f.rule_id, f.file_path, f.severity) for f in analysis.findings}

    assert ("DEP001", "requirements.txt", "warning") in found
    assert ("DEP002", "requirements.txt", "critical") in found
    assert ("DEP002", "requirements.txt", "warning") in found
    assert ("DEP001", "pyproject.toml", "warning") in found
    assert ("DEP002", "pyproject.toml", "critical") in found
    assert ("DEP001", "frontend/package.json", "warning") in found
    assert ("DEP002", "frontend/package.json", "critical") in found
    assert ("DEP002", "frontend/package.json", "warning") in found
    # No lockfile included -> DEP003 drift hint
    assert ("DEP003", "frontend/package.json", "info") in found

    # Adding a lockfile clears DEP003
    lock_diff = _single_file_diff("frontend/package-lock.json", ["{}"])
    with_lock = analyze_diff(parse_diff(pkg_diff + lock_diff))
    assert all(f.rule_id != "DEP003" for f in with_lock.findings)


def test_diff_policy_suppress_and_all_exporters_api(client) -> None:
    diff_text = _single_file_diff(
        "app/service.py",
        [
            "def f(items=[]):",
            '    print("hello")',
            "    return eval(items[0])",
        ],
    )
    bad_policy = client.post(
        "/api/v1/reviews/diff",
        json={"title": "Bad Policy", "diff_text": diff_text, "policy_yaml": "fail_on_risk_score: 999"},
    )
    assert bad_policy.status_code == 400

    policy_yaml = """
severity_overrides:
  HYG001: info
fail_on_risk_score: 30
"""
    create_resp = client.post(
        "/api/v1/reviews/diff",
        json={"title": "Policy | Test", "diff_text": diff_text, "policy_yaml": policy_yaml},
    )
    assert create_resp.status_code == 201
    review = create_resp.json()
    rid = review["id"]
    assert review["policy_passed"] is False
    assert review["fail_on_risk_score"] == 30
    assert review["risk_score"] == 35  # SEC001(25) + AST002(8) + HYG001->info(2)
    assert all(len(f["fingerprint"]) == 64 for f in review["findings"])
    assert all(f["is_suppressed"] is False for f in review["findings"])

    # Suppress the AST002 finding (8 pts) -> score drops 35 -> 27 (still >= 30? No, < 30 PASS!)
    ast002 = next(f for f in review["findings"] if f["rule_id"] == "AST002")
    sup_resp = client.patch(
        f"/api/v1/findings/{ast002['id']}/suppress",
        json={"is_suppressed": True, "suppression_reason": "Intentional cache"},
    )
    assert sup_resp.status_code == 200
    sup_data = sup_resp.json()
    assert sup_data["is_suppressed"] is True
    assert sup_data["suppression_reason"] == "Intentional cache"
    assert sup_data["review_risk_score"] == 27
    assert sup_data["review_policy_passed"] is True

    # Missing finding -> 404
    assert client.patch("/api/v1/findings/99999/suppress", json={"is_suppressed": True}).status_code == 404

    # SARIF 2.1.0 export
    sarif_resp = client.get(f"/api/v1/reviews/{rid}/export", params={"format": "sarif"})
    assert sarif_resp.status_code == 200
    assert "application/sarif+json" in sarif_resp.headers["content-type"]
    sarif = sarif_resp.json()
    assert sarif["version"] == "2.1.0"
    assert sarif["$schema"].endswith("sarif-2.1.0.json")
    run = sarif["runs"][0]
    assert run["tool"]["driver"]["name"] == "PullLint"
    assert len(run["results"]) == 3
    suppressed_sarif = next(r for r in run["results"] if r["ruleId"] == "AST002")
    assert suppressed_sarif["suppressions"][0]["justification"] == "Intentional cache"
    assert suppressed_sarif["partialFingerprints"]["pulllint/v1"] == ast002["fingerprint"]

    # Markdown export (escaped pipe, policy status, suppressed count)
    md_resp = client.get(f"/api/v1/reviews/{rid}/export", params={"format": "markdown"})
    assert md_resp.status_code == 200
    assert "text/markdown" in md_resp.headers["content-type"]
    md = md_resp.text
    assert "## PullLint Review — Policy \\| Test" in md
    assert "PASS (threshold: < 30)" in md
    assert "1 muted" in md
    assert "`SEC001`" in md

    # JSON export
    json_resp = client.get(f"/api/v1/reviews/{rid}/export", params={"format": "json"})
    assert json_resp.status_code == 200
    exported = json_resp.json()
    assert exported["schema_version"] == "1.0"
    assert exported["summary"]["active_findings"] == 2
    assert exported["summary"]["suppressed_findings"] == 1
    assert exported["review"]["policy_passed"] is True
    assert json.dumps(exported)

    # Unsuppress restores score and fails policy again
    unsup_resp = client.patch(
        f"/api/v1/findings/{ast002['id']}/suppress",
        json={"is_suppressed": False},
    )
    assert unsup_resp.status_code == 200
    assert unsup_resp.json()["is_suppressed"] is False
    assert unsup_resp.json()["suppression_reason"] is None
    assert unsup_resp.json()["review_risk_score"] == 35
    assert unsup_resp.json()["review_policy_passed"] is False

    # Invalid format -> 422
    assert client.get(f"/api/v1/reviews/{rid}/export", params={"format": "xml"}).status_code == 422
    assert client.get("/api/v1/reviews/99999/export", params={"format": "sarif"}).status_code == 404


def test_github_pr_autofetches_base_pulllint_yml(client, monkeypatch) -> None:
    policy_text = "disabled_rules:\n  - HYG001\nfail_on_risk_score: 50\n"
    encoded_policy = base64.b64encode(policy_text.encode("utf-8")).decode("ascii")
    pr_diff = _single_file_diff("app/demo.py", ['print("muted by repo policy")', "return eval(x)"])

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/repos/acme/pol/contents/.pulllint.yml":
            assert request.url.params.get("ref") == "base-sha-1"
            return httpx.Response(
                200,
                headers={"content-type": "application/json"},
                json={"encoding": "base64", "content": encoded_policy},
            )
        accept = request.headers.get("accept", "")
        if "v3.diff" in accept:
            return httpx.Response(200, text=pr_diff)
        return httpx.Response(
            200,
            json={
                "title": "PR with repo policy",
                "state": "open",
                "html_url": "https://github.com/acme/pol/pull/7",
                "user": {"login": "dev"},
                "base": {"ref": "main", "sha": "base-sha-1"},
                "head": {"ref": "feat/x", "sha": "head-sha-2"},
            },
        )

    transport = httpx.MockTransport(handler)
    original_fetch = reviews_route.fetch_pull_request

    async def mocked_fetch(pr_url: str, **kwargs):
        return await original_fetch(pr_url, token="tok", transport=transport, **kwargs)

    monkeypatch.setattr(reviews_route, "fetch_pull_request", mocked_fetch)

    resp = client.post(
        "/api/v1/reviews/github",
        json={"pr_url": "https://github.com/acme/pol/pull/7"},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["policy_yaml"] == policy_text
    assert data["fail_on_risk_score"] == 50
    assert data["policy_passed"] is True
    assert all(f["rule_id"] != "HYG001" for f in data["findings"])
    assert any(f["rule_id"] == "SEC001" for f in data["findings"])


def test_additive_migration_upgrades_v1_schema() -> None:
    eng = create_engine("sqlite:///:memory:", future=True)
    with eng.begin() as conn:
        conn.execute(text("CREATE TABLE reviews (id INTEGER PRIMARY KEY, title TEXT)"))
        conn.execute(text("CREATE TABLE review_findings (id INTEGER PRIMARY KEY, rule_id TEXT)"))

    _apply_additive_migrations(eng)
    _apply_additive_migrations(eng)  # idempotent

    with eng.connect() as conn:
        rev_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(reviews)"))}
        find_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(review_findings)"))}

    assert {"policy_yaml", "policy_passed", "fail_on_risk_score"}.issubset(rev_cols)
    assert {"fingerprint", "is_suppressed", "suppression_reason"}.issubset(find_cols)
    eng.dispose()
