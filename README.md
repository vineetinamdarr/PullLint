# PullLint

**Automated PR Risk & IssueSniper Workbench.** PullLint analyzes public GitHub Pull Requests or raw `git diff` payloads using deterministic Python static-analysis rules, AST inspection, dependency-diff checks, and optional `.pulllint.yml` repository policies—paired with **IssueSniper** for discovering unclaimed, high-fit issues and **Gemini (`gemini-3.5-flash-lite`)** briefings. It computes a **0–100 PR Risk Score**, supports **ETag-cached ingestion**, **async SSE jobs**, **HMAC-verified GitHub webhooks**, **baseline finding suppression**, **audit logs**, and **SARIF 2.1.0 / Markdown / JSON exports**.

## Highlights

- **PR Risk & Diff Review:** Analyze GitHub PR URLs or pasted diffs with inline severity callouts, baseline suppression, and risk recalculation.
- **IssueSniper Workspace:** Surfaces unclaimed issues with a 4-part fit breakdown, watched-repo activity/response context, and `New -> Working -> PR Opened -> Merged` workflow tracking.
- **GitHub OAuth & User Persistence:** Account-scoped watchlists, tracked issues, review history, and encrypted token handling (with anonymous diff/sample scans still available).
- **Graphite & Mint UI:** Built with React, TypeScript, Tailwind CSS, Space Grotesk, IBM Plex Sans, and JetBrains Mono—including a `GlyphLottery` headline animation and a `DotGrid` backdrop on unauthenticated landing views.

## Screenshots

> _Replace these placeholders with screenshots of your local run._

- `docs/screenshots/workbench.png` — Review workbench (GitHub PR URL, Raw Diff, optional `.pulllint.yml`, live SSE toggle)
- `docs/screenshots/diff-split.png` — Split diff viewer with inline finding callouts & Mute/Restore controls
- `docs/screenshots/sniper-queue.png` — IssueSniper queue with fit scores, workflow controls, and Gemini briefings

## Architecture

```mermaid
flowchart LR
    UI["React + Vite + Tailwind\n(Review · IssueSniper · DiffViewer · BriefingDrawer)"]
    API["FastAPI (/api/v1)\nOAuth / Auth Guard · Jobs · SSE · Webhooks"]
    GH["GitHub REST API\n(ETag Cache + Paginated Files + .pulllint.yml)"]
    Gemini["Gemini API\n(gemini-3.5-flash-lite Briefings)"]
    Parser["diff_parser.py\n(files · hunks · exact line nums)"]
    Engine["rule_engine.py\n(SCR · SEC · HYG · CMP · AST · DEP + Policy)"]
    Export["exporters.py\n(SARIF 2.1.0 · Markdown · JSON)"]
    DB[("SQLite (local) or\nPostgreSQL / Neon\n(Reviews · Watchlists · Audit)")]

    UI -->|REST JSON + SSE| API
    API -->|httpx + If-None-Match| GH
    API -->|Briefings| Gemini
    API --> Parser --> Engine --> DB
    DB --> Export --> UI
    GH -->|HMAC Webhook| API
```

## Project Layout

```text
pulllint/
├── .github/workflows/ci.yml      # Backend (ruff + pytest), Frontend (tsc + build), Docker validation
├── backend/
│   ├── app/
│   │   ├── main.py               # FastAPI app, lifespan DB init/migrations, CORS, /health
│   │   ├── config.py             # Pydantic BaseSettings (loads ../.env and .env)
│   │   ├── auth.py               # GitHub OAuth / session & optional X-PullLint-Key guard
│   │   ├── db.py                 # SQLAlchemy 2.x engine + idempotent additive migrations
│   │   ├── models.py             # Review, ReviewFile, ReviewFinding, GitHubCacheEntry, ReviewJob, Watchlist, WebhookDelivery, AuditLog
│   │   ├── schemas.py            # Pydantic v2 request/response schemas
│   │   ├── routes/
│   │   │   ├── reviews.py        # Sync reviews, jobs + SSE stream, suppress, export, audit
│   │   │   └── webhooks.py       # HMAC-verified GitHub pull_request webhook ingestion
│   │   └── services/
│   │       ├── github_client.py  # URL parser, ETag cache, 406 paginated files, .pulllint.yml fetch
│   │       ├── diff_parser.py    # Multi-file unified diff parser
│   │       ├── policy.py         # .pulllint.yml loader & validator
│   │       ├── jobs.py           # DB-backed async job pipeline & review persistence
│   │       ├── sniper.py         # Issue discovery, noise filtering & fit scoring
│   │       ├── audit.py          # Audit trail writer
│   │       ├── exporters.py      # SARIF 2.1.0, Markdown PR comment, JSON exporters
│   │       ├── rule_engine.py    # Runner, dedup, fingerprinting, deterministic risk score
│   │       └── rules/            # secrets.py, security.py, hygiene.py, complexity.py, ast_checks.py, dependencies.py
│   ├── tests/                    # pytest + pytest-asyncio suite
│   ├── requirements.txt
│   ├── .dockerignore
│   └── Dockerfile
├── frontend/
│   ├── public/
│   │   └── favicon.png           # PullLint app icon
│   ├── index.html                # Fonts, theme-color, title, favicon links
│   ├── src/
│   │   ├── api/client.ts         # Typed API client, auth/session handling, SSE reader, Blob exports
│   │   ├── types/review.ts       # Shared TypeScript interfaces
│   │   ├── data/sampleDiff.ts    # Built-in multi-file sample diff
│   │   ├── utils/format.ts       # Severity, category, risk & date helpers
│   │   ├── components/           # Sidebar, InputPanel, PipelineStrip, SampleDiffPreview, SniperView, GlyphLottery, DotGrid, BriefingDrawer
│   │   ├── App.tsx
│   │   └── main.tsx
│   ├── nginx.conf                # SPA + /api/ & /health proxy (client_max_body_size 6m)
│   ├── .dockerignore
│   ├── package.json
│   └── Dockerfile
├── docker-compose.yml            # PostgreSQL 16 + backend + frontend
├── .env.example
└── .gitignore
```

## Static Analysis Rules & Risk Scoring

Rules execute **only on added (`+`) lines** so developers are never penalized for untouched legacy code or deletions. Every finding receives a deterministic SHA-256 `fingerprint` (`file_path | rule_id | trimmed line`) for baseline suppression.

| Rule ID | Category | Severity | What It Detects |
| --- | --- | --- | --- |
| `SCR001` | Secrets | `critical` | Private key blocks (`BEGIN ... PRIVATE KEY`) |
| `SCR002` | Secrets | `critical` | AWS Access Key IDs (`AKIA...`, `ASIA...`, etc.) |
| `SCR003` | Secrets | `critical` | Provider API tokens (GitHub, Slack, `sk-...`, Stripe live, Google, JWT) |
| `SCR004` | Secrets | `critical` | Hardcoded password / secret / API key assignments (placeholder-aware) |
| `SCR005` | Secrets | `warning` | High-entropy generic token/credential assignments |
| `SEC001` | Security | `critical` | `eval()`, `exec()`, `window.eval()`, `new Function()` |
| `SEC002` | Security | `critical` | SQL string interpolation / concatenation (skips parameterized queries) |
| `SEC003` | Security | `critical` | `shell=True`, `os.system()`, `os.popen()`, `child_process.exec()` |
| `SEC004` | Security | `warning` | Disabled TLS verification (`verify=False`, `rejectUnauthorized: false`) |
| `SEC005` | Security | `critical` | Unsafe deserialization (`pickle.load(s)`, unrestricted `yaml.load`) |
| `SEC006` | Security | `warning` | XSS sinks (`dangerouslySetInnerHTML`, `.innerHTML =`, `document.write`) |
| `SEC007` | Security | `warning` | Weak hash algorithms (`hashlib.md5`, `hashlib.sha1`) |
| `HYG001` | Hygiene | `warning` | Debug output (`print()` in Python, `console.log/debug/trace/dir`) |
| `HYG002` | Hygiene | `info` | `TODO`, `FIXME`, `HACK`, `XXX` comments |
| `HYG003` | Hygiene | `info` | Commented-out executable code |
| `HYG004` | Hygiene | `warning` | Leftover debugger statements (`breakpoint()`, `pdb.set_trace()`, `debugger;`) |
| `HYG005` | Hygiene | `warning` | Bare `except:` or empty `catch {}` handlers |
| `CMP001` | Complexity | `warning` | Deep nesting (4+ levels by indentation width or control-flow depth) |
| `CMP002` | Complexity | `info` | Lines exceeding 120 characters (excluding URL-only lines) |
| `CMP003` | Complexity | `warning` | Oversized hunk (> 50 added lines) |
| `CMP004` | Complexity | `warning` | Oversized added function (> 50 added lines) |
| `AST001` | Complexity | `warning` | Python AST cyclomatic complexity `> 10` or nesting depth `> 4` |
| `AST002` | Hygiene | `warning` | Mutable default arguments (`def f(x=[])`, `{}`, `set()`) |
| `AST003` | Security | `critical` | Dangerous AST call chains (`__import__`, `builtins.*`, multi-line `subprocess(..., shell=True)`) |
| `AST004` | Hygiene | `warning` | Empty/silent `except` blocks (`pass` / `...`) |
| `DEP001` | Hygiene | `warning` | Unpinned dependencies in `requirements*.txt`, `pyproject.toml`, `package.json` |
| `DEP002` | Security | `warning`/`critical` | Direct URL/VCS installs (`critical` for plain `http://`) |
| `DEP003` | Hygiene | `info` | `package.json` modified without a corresponding lockfile update |

**Risk Score Formula (0–100):**

* Start at `0` (recalculated from **active, non-suppressed** findings)
* `critical`: `+25` each · `warning`: `+8` each · `info`: `+2` each
* Large diff bonus (non-cumulative): `+5` if additions `> 300`, `+10` if additions `> 800`
* Cap at `100`
* Rating: `0–24 Low` · `25–59 Medium` · `60–100 High`

## Repository Policy (`.pulllint.yml`)

GitHub PR reviews automatically load `.pulllint.yml` from the PR's **base branch/SHA** (so PRs cannot silently weaken their own rules). Raw diff reviews accept optional `policy_yaml` directly in the request body or UI editor.

```yaml
ignore_paths:
  - "tests/**"
  - "*.lock"

severity_overrides:
  HYG001: info
  DEP001: info

disabled_rules:
  - CMP002

allowlist_patterns:
  - "SAFE_EVAL_FIXTURE"

# Fails policy_passed when risk_score >= threshold
fail_on_risk_score: 60
```

## API Endpoints

When `REQUIRE_AUTH=true`, all `/api/v1/*` routes except `POST /api/v1/webhooks/github` require `X-PullLint-Key: <API_KEY>`. `GET /health` always stays public.

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Service health check |
| `POST` | `/api/v1/reviews/github` | Sync: fetch PR (ETag cached + `.pulllint.yml`), analyze, persist |
| `POST` | `/api/v1/reviews/diff` | Sync: analyze raw diff (`title`, `diff_text`, optional `policy_yaml`) |
| `POST` | `/api/v1/reviews/jobs` | Async (`202`): enqueue background review job |
| `GET` | `/api/v1/reviews/jobs/{job_id}` | Poll job status (`queued` / `running` / `completed` / `failed`), `progress`, `stage` |
| `GET` | `/api/v1/reviews/jobs/{job_id}/stream` | Server-Sent Events (`text/event-stream`) live progress stream |
| `GET` | `/api/v1/reviews` | List saved reviews (newest first; `?search=` and `?min_risk=`) |
| `GET` | `/api/v1/reviews/{id}` | Full review with files, hunks, findings, fingerprints & policy status |
| `DELETE` | `/api/v1/reviews/{id}` | Delete a review (cascades files & findings) |
| `PATCH` | `/api/v1/findings/{id}/suppress` | Mute/unmute a finding (`is_suppressed`, `suppression_reason`) & recalculate risk |
| `GET` | `/api/v1/reviews/{id}/export?format=` | Export report (`sarif`, `markdown`, or `json`) |
| `POST` | `/api/v1/webhooks/github` | HMAC-SHA256 verified GitHub `pull_request` webhook (`X-GitHub-Delivery` idempotent) |
| `GET` | `/api/v1/audit` | List recent audit events (`review.*`, `finding.*`, `job.*`, `webhook.*`) |

### cURL Examples

```bash
# Enqueue an async raw-diff review job
curl -X POST http://localhost:8000/api/v1/reviews/jobs \
  -H "Content-Type: application/json" \
  -d '{
    "source_type": "diff",
    "title": "Security check",
    "diff_text": "diff --git a/app.py b/app.py\n--- /dev/null\n+++ b/app.py\n@@ -0,0 +1,2 @@\n+def f(items=[]):\n+    return eval(items[0])\n",
    "policy_yaml": "fail_on_risk_score: 30\n"
  }'

# Stream SSE progress events for a job
curl -N http://localhost:8000/api/v1/reviews/jobs/<job_id>/stream

# Suppress a finding with a reason (recalculates review risk & policy status)
curl -X PATCH http://localhost:8000/api/v1/findings/1/suppress \
  -H "Content-Type: application/json" \
  -d '{"is_suppressed": true, "suppression_reason": "Reviewed false positive"}'

# Export SARIF 2.1.0 for GitHub Code Scanning (or markdown / json)
curl "http://localhost:8000/api/v1/reviews/1/export?format=sarif" -o pulllint.sarif.json
curl "http://localhost:8000/api/v1/reviews/1/export?format=markdown"
curl "http://localhost:8000/api/v1/reviews/1/export?format=json"

# Inspect audit log (include -H "X-PullLint-Key: $API_KEY" if REQUIRE_AUTH=true)
curl http://localhost:8000/api/v1/audit
```

### GitHub Code Scanning (SARIF 2.1.0)

Exports from `?format=sarif` conform to **SARIF 2.1.0** with `driver.rules`, `partialFingerprints["pulllint/v1"]`, and native `suppressions` entries for muted findings, ready to upload with `github/codeql-action/upload-sarif@v3`.

### GitHub Webhooks

Configure a repository webhook pointing to `POST /api/v1/webhooks/github` (`application/json`) with the same secret set in `GITHUB_WEBHOOK_SECRET`:

* Verifies `X-Hub-Signature-256` using HMAC-SHA256 (`401` on invalid/missing signature, `503` if secret unconfigured).
* Responds `200 pong` to `ping`, ignores unsupported events/actions (`202`), and enqueues a review job for `pull_request` actions `opened`, `synchronize`, and `reopened`.
* Deduplicates replays via `X-GitHub-Delivery` (`webhook_deliveries` table), returning `200 duplicate` without creating extra jobs.

## Environment Variables

Copy `.env.example` to `.env` at the repo root (both Docker Compose and local `uvicorn` from `backend/` read it automatically).

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `sqlite:///./pulllint.db` | SQLite (zero-config local) or PostgreSQL / Neon (`postgresql+psycopg://...`) |
| `GITHUB_TOKEN` | *(empty)* | Optional PAT for private repos or higher GitHub API rate limits |
| `GITHUB_API_BASE_URL` | `https://api.github.com` | Override for GitHub Enterprise Server |
| `GITHUB_TIMEOUT_SECONDS` | `20.0` | Upstream GitHub API timeout |
| `GITHUB_CACHE_TTL_SECONDS` | `300` | TTL before conditional `If-None-Match` (`ETag`) revalidation |
| `GITHUB_WEBHOOK_SECRET` | *(empty)* | HMAC-SHA256 secret for `POST /api/v1/webhooks/github` |
| `GEMINI_API_KEY` | *(empty)* | Enables `gemini-3.5-flash-lite` issue & PR briefings |
| `REQUIRE_AUTH` | `false` | Enforce `X-PullLint-Key` on `/api/v1/*` routes |
| `API_KEY` | *(empty)* | Expected key value when `REQUIRE_AUTH=true` |
| `MAX_DIFF_SIZE_BYTES` | `5242880` | Max diff payload size (5 MB; Nginx allows `6m` for JSON overhead) |
| `CORS_ORIGINS` | `localhost:5173,3000` | Comma-separated or JSON array of allowed origins |
| `VITE_API_BASE_URL` | *(empty)* | Leave empty to use Vite/Nginx `/api` proxies |

## Quick Start (Local Development)

### 1. Backend

```bash
cd backend
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS / Linux:      source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

### 2. Frontend

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` (proxied seamlessly to `http://127.0.0.1:8000`). Click **Try sample diff** (or **Load Sample Diff** in the review modal) to watch the live SSE job pipeline and inspect inline findings.

## Run with Docker Compose (PostgreSQL)

```bash
cp .env.example .env
docker compose up --build
```

* Dashboard: `http://localhost:3000` (Nginx proxies `/api/` and `/health` with `client_max_body_size 6m`)
* Backend API: `http://localhost:8000` (`http://localhost:8000/docs`)
* PostgreSQL 16: persisted in `postgres_data`

## Testing & Build Verification

```bash
# Backend syntax & tests (from repo root)
backend/.venv/Scripts/python.exe -m compileall -q backend/app backend/tests
backend/.venv/Scripts/python.exe -m pytest backend/tests -v

# Frontend type-check & production build
cd frontend
npx tsc --noEmit
npm run build
```
