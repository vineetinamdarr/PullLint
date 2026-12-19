# PullLint

**Automated PR & Static Code Review Dashboard.** PullLint ingests public GitHub Pull Requests or raw `git diff` payloads, runs a deterministic Python static-analysis engine strictly over **added lines**, computes a **0–100 PR Risk Score**, persists review history, and renders an interactive **Unified / Split** diff viewer with inline annotations.

## Screenshots

> _Replace these placeholders with screenshots of your local run._

- `docs/screenshots/workbench.png` — Empty state workbench (GitHub PR URL & Raw Diff input panel)
- `docs/screenshots/diff-split.png` — Split diff viewer with inline finding callouts
- `docs/screenshots/findings-list.png` — Filterable findings table linked to jump-to-line

## Architecture

```mermaid
flowchart LR
    UI["React + Vite + Tailwind\n(Sidebar, DiffViewer, FindingsList)"]
    API["FastAPI (/api/v1)\nCORS · Validation · Async HTTP"]
    GH["GitHub REST API\n(PR metadata + v3.diff)"]
    Parser["diff_parser.py\n(files · hunks · exact line nums)"]
    Engine["rule_engine.py\n(SCR · SEC · HYG · CMP + Risk Score)"]
    DB[("SQLite (local)\nor PostgreSQL (Docker)")]

    UI -->|REST JSON| API
    API -->|httpx + optional token| GH
    API --> Parser --> Engine --> DB
    DB --> API --> UI
```

## Project Layout

```text
pulllint/
├── backend/
│   ├── app/
│   │   ├── main.py               # FastAPI app, lifespan DB init, CORS, /health
│   │   ├── config.py             # Pydantic BaseSettings
│   │   ├── db.py                 # SQLAlchemy 2.x engine (SQLite FK pragma + Postgres)
│   │   ├── models.py             # Review, ReviewFile, ReviewFinding ORM models
│   │   ├── schemas.py            # Pydantic v2 request/response schemas
│   │   ├── routes/reviews.py     # /api/v1 REST endpoints
│   │   └── services/
│   │       ├── github_client.py  # URL validation + async GitHub API client
│   │       ├── diff_parser.py    # Multi-file unified diff parser
│   │       ├── rule_engine.py    # Runner + deterministic 0-100 Risk Score
│   │       └── rules/            # secrets.py, security.py, hygiene.py, complexity.py
│   ├── tests/                    # pytest + pytest-asyncio suite
│   ├── requirements.txt
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── api/client.ts         # Typed API client
│   │   ├── types/review.ts       # Shared TypeScript interfaces
│   │   ├── data/sampleDiff.ts    # Built-in multi-file sample diff
│   │   ├── utils/format.ts       # Severity, category, risk & date helpers
│   │   ├── components/           # Sidebar, InputPanel, SummaryHeader, DiffViewer, FindingsList
│   │   ├── App.tsx
│   │   └── main.tsx
│   ├── nginx.conf
│   ├── package.json
│   └── Dockerfile
├── docker-compose.yml
├── .env.example
└── .gitignore
```

## Static Analysis Rules & Risk Scoring

Rules execute **only on added (`+`) lines** so developers are never penalized for untouched legacy code or deletions.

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

**Risk Score Formula (0–100):**
- Start at `0`
- `critical`: `+25` each · `warning`: `+8` each · `info`: `+2` each
- Large diff bonus (non-cumulative): `+5` if additions > `300`, `+10` if additions > `800`
- Cap at `100`
- Rating: `0–24 Low` · `25–59 Medium` · `60–100 High`

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Service health check |
| `POST` | `/api/v1/reviews/github` | Fetch a GitHub PR URL, analyze, persist, and return full review |
| `POST` | `/api/v1/reviews/diff` | Analyze a pasted unified diff payload and persist |
| `GET` | `/api/v1/reviews` | List saved reviews (newest first; supports `?search=` and `?min_risk=`) |
| `GET` | `/api/v1/reviews/{id}` | Full review with parsed files, hunks, and findings |
| `DELETE` | `/api/v1/reviews/{id}` | Delete a saved review (cascades files & findings) |

### cURL Examples

```bash
# Health check
curl http://localhost:8000/health

# Analyze a public GitHub Pull Request
curl -X POST http://localhost:8000/api/v1/reviews/github \
  -H "Content-Type: application/json" \
  -d '{"pr_url": "https://github.com/octocat/Hello-World/pull/1"}'

# Analyze a raw unified diff
curl -X POST http://localhost:8000/api/v1/reviews/diff \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Quick security check",
    "diff_text": "diff --git a/app.py b/app.py\n--- /dev/null\n+++ b/app.py\n@@ -0,0 +1,2 @@\n+def run(x):\n+    return eval(x)\n"
  }'

# Filter history by keyword and minimum risk score
curl "http://localhost:8000/api/v1/reviews?search=security&min_risk=25"

# Fetch or delete a review by ID
curl http://localhost:8000/api/v1/reviews/1
curl -X DELETE http://localhost:8000/api/v1/reviews/1
```

## Quick Start (Local Development)

Zero-config SQLite works out of the box—no database server required.

### 1. Backend

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Interactive OpenAPI docs: `http://localhost:8000/docs`

### 2. Frontend

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. The Vite dev server proxies `/api` and `/health` to `http://127.0.0.1:8000`, so requests work with zero CORS configuration. Click **Load Sample Diff** → **Analyze Diff** to test every rule category immediately.

### Optional Environment Variables

Copy `.env.example` to `.env` if you want to set:
- `GITHUB_TOKEN` — higher GitHub API rate limits or private repository access
- `DATABASE_URL` — switch from SQLite to PostgreSQL (`postgresql+psycopg://...`)
- `CORS_ORIGINS` — customize allowed origins
- `VITE_API_BASE_URL` — set only if serving the frontend from a different origin without a proxy

## Run with Docker Compose (PostgreSQL)

```bash
cp .env.example .env
docker compose up --build
```

- Dashboard: `http://localhost:3000` (Nginx proxies `/api/` and `/health` to the backend container)
- Backend API: `http://localhost:8000`
- PostgreSQL 16: persisted in the `postgres_data` volume

## Running Tests & Production Build

```bash
# Backend tests (from repo root)
backend/.venv/Scripts/python.exe -m pytest backend/tests -v   # Windows
# backend/.venv/bin/python -m pytest backend/tests -v       # macOS / Linux

# Frontend type-check & production build
cd frontend
npm run build
```
