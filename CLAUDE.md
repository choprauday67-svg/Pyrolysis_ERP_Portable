# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Pyrolysis ERP for Harit Mangal Industries: a **FastAPI** backend (`backend_py/`, Python 3.11, Pydantic v2, SQLAlchemy 2 Core over psycopg 3) plus a React + Vite + TypeScript frontend (`web/`, served since Phase 6; the old vanilla-JS `frontend/` is kept unserved until a preview is checked). Deployed on Vercel against Neon PostgreSQL. **PostgreSQL is the only supported database**; local development uses a Neon branch or a local PostgreSQL, never the production branch. The API was migrated from Express 5 in Phase 5 (done; Express and every Node dependency are removed) and must stay **contract-identical to the old Express API** (URLs, status codes, JSON shapes and messages the frontend shows) — see `docs/FASTAPI_MIGRATION.md` for the parity rules and `docs/KNOWN_ISSUES.md` for deliberate differences and the checks still pending for the final audit.

## Commands

From `backend_py/` (reads `backend/.env`, then the environment; needs `DATABASE_URL` and a strong `JWT_SECRET` — there is no random dev fallback):

```bash
python -m venv .venv && .venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\python -m uvicorn app.main:app --port 5000 --no-server-header   # API + frontend on :5000 (start.bat does this)
.venv\Scripts\python scripts/apply_schema.py      # apply backend/schema.pg.sql (new, empty database only)
ADMIN_EMAIL=… ADMIN_PASSWORD=… .venv\Scripts\python scripts/create_admin.py --url-env TARGET_DATABASE_URL --expect-host ep-…   # create/promote an admin; refuses any host but the one named
.venv\Scripts\python scripts/migration_status.py --label staging --url-env STAGING_DATABASE_URL   # read-only: which of migrations 001–005 a database has (explicit URL only)
```

There is no automated test suite and no lint/build step (the Node suites went with Express). Checks are done with FastAPI's `TestClient` (httpx, a runtime dependency since the Zoho client) against a **guarded fake database** — a harness must never be able to reach a real database (target guard: `DATABASE_URL` replaced by a blocked URL, `create_engine`/`get_engine` raising; see `docs/FASTAPI_MIGRATION.md`, checks item 5). Demo accounts (`admin@`, `accountant@`, `buyer@pyrolysis.com`, passwords `<role>123`) are created at startup only with `SEED_DEMO_USERS=true` outside production. Never point tests or test data at the production branch.

## Architecture

### Request flow
`app/main.py` builds the app: `SecurityMiddleware` (security headers, path normalisation — routes are case-insensitive and ignore a trailing slash like Express, via `MIGRATED_PREFIXES`/`LITERAL_SEGMENTS` in `app/middleware.py`; Express-style 404 HTML and 500 JSON) and `BodyMiddleware` (`BODY_LIMIT` 100 kb, 400 malformed JSON, 413, and the inputGuard port rejecting `<`/`>` in write requests, passwords exempt; the parsed body is `request.state.body`, `UNDEFINED` when absent). Routers live in `app/routers/` (one per former Express router; some prefixes are mounted twice as aliases: `/api/auth` and `/api` plus bare `POST /login`/`POST /register` via `auth.make_router`, `/api/production` and `/api/batches` — keep every alias working). `app/frontend.py` is registered last: static files from `web/dist` (or `STATIC_ROOT`) with an SPA fallback to `index.html` (unknown `/api/*` → 404, 503 when the build is missing); the classic `*.html` pages redirect (301) to `/dashboard/...`. `/api/health` answers `{status, routes, db}`.

Handlers validate manually and answer with `api_response`/`error_response` (`app/jsonutil.py`) — never let FastAPI's 422 or `{"detail": …}` reach a client. JS semantics needed for parity (`Number()`, `String()`, `parseInt`, `toFixed`, truthiness, JS Date JSON) are in `app/jsonutil.py`, `app/dates.py`, `app/intl.py`.

### Database layer (`app/db.py`, `app/sqlcompat.py`)
Connection string from `DATABASE_URL` (or `POSTGRES_URL`); TLS except localhost; `NullPool` on Vercel.
- Port or write SQL with `execute(conn, sql, params)`: **`?` placeholders**, params sent as untyped text like node-pg; returns a list of dict rows for SELECT/WITH and `{insertId, affectedRows}` otherwise (`RETURNING id` is appended to INSERTs except tables in `TABLES_WITHOUT_ID`: `settings`, `live_rates`, `invoice_sequences` — add any new id-less table there). Wrap rows with `node_rows` for node-pg-compatible values (NUMERIC/BIGINT → number, DATE → `'YYYY-MM-DD'`, timestamps → datetime serialised as JS Date JSON).
- Date boundaries: `app/dates.py` (business time zone `BUSINESS_TIMEZONE`, default Asia/Kolkata), passed as `'YYYY-MM-DD'` parameters; `LOWER(col) LIKE ?` for case-insensitive search. `strftime('%Y-%m', col)` is a compatibility SQL function from `schema.pg.sql` / `migrations/002`.
- **Money:** `app/money.py` (`round2`, `gst_breakdown`, `sum_money`) works in integer paise with JS double semantics. Don't round stored amounts any other way (binary floats mis-round half-paisa values: 9% of ₹105.50 came out as 9.49). Bookings and the invoices created from them use the same `gst_breakdown`, so invoice total = amount paid.
- **Transactions:** `with transaction() as conn:` commits or rolls back; `advisory_lock(conn, name)` takes `pg_advisory_xact_lock(hashtext(name))` until commit (`'invoice_number'`, `'stock'`). Wrap every multi-statement write in one; keep it short. Tables are declared in `app/tables.py`, never created from it.

### Business rules (Phase 3) — keep them server-side
- **Orders** (`app/routers/bookings.py`): Pending Payment → Pending Approval → Accepted → (Processing) → Shipped → Completed. Accept, reject, reject-payment and verify are separate actions; `PATCH /status` only allows the forward moves in `STATUS_RULES`. Reject/cancel only before shipping; a paid order closed that way gets `refund_due = 1` and its invoice is cancelled. Every change goes through `_transition` (compare-and-set on the expected status → 409 when someone else changed it first) and is logged with `_log_event` in `booking_events`. Shipping checks stock with `app/stock.py` (the only stock calculation, also used by the dashboard) and deducts it (`sales` row + `stock_deducted`) in one transaction under the `stock` lock.
- **Invoices** (`app/routers/invoices.py`): `Draft` (temporary `DRAFT-…` number, editable/deletable) → issued (`Pending`/`Paid`/`Overdue`, content locked, only payment status changes) → `Cancelled` (keeps its number, records reason). Numbers come only from `app/invoice_numbering.py` (`invoice_sequences` counter, `invoice_number` advisory lock, never reused); call it inside the same transaction as the insert. Order-created invoices use the shared `create_invoice_row`/`create_item_row`/`cancel_invoice_row` in `app/routers/invoices.py`.
- **GST**: `app/gst.py` — IGST when the place of supply (buyer GSTIN / billing state) differs from the company state (first two digits of `COMPANY_GST`, default 23 = Madhya Pradesh). The server computes tax from `tax_percent`; client-sent amounts are a preview only.
- **Revenue** (`app/finance.py`): revenue = net sales (taxable value) of issued invoices, excluding GST; gross billed, GST output, collected and receivables are reported beside it. Draft and Cancelled are always excluded.
- **Batches** (`app/routers/batches.py`): status only moves forward (Planned → In-Progress → Completed); Completed needs oil/carbon/steel outputs.
- Users with orders or verified payments can't be deleted (409) — deactivate them.

### Schema management
- `backend/schema.pg.sql` is the full schema for a new database (`scripts/apply_schema.py`). The app never changes the schema at startup.
- Every change also needs a numbered, additive script in `backend/migrations/` for existing databases (production, staging). Apply it to a staging branch first, then to production after a Neon backup branch, **before** deploying code that depends on it.
- Alembic (`backend_py/alembic/`) has only an empty baseline; **don't run `alembic stamp/upgrade`** (it creates `alembic_version`, a schema change needing approval).

### Auth / RBAC (`app/auth.py`, `app/security.py`, `app/throttle.py`)
JWT bearer tokens (HS256, claims `id, role, tv, iat, exp`, 12 h by default via `JWT_EXPIRES_IN`), issued by `app/routers/auth.py`. `get_current_user` verifies the token, then loads the user on every request: inactive or deleted users are rejected, **the role comes from the database, not the token**, and `tv` must equal `users.token_version` (bumped on role, status or password change, which ends existing sessions). `require_roles(...)` gates by role and **Admin passes every check**; `require_admin` is Admin-only. Roles: `Admin`, `Accountant`, `Buyer`; legacy names (`worker`, `employee`, `customer`) are normalised. **`Production Employee` is retired (Phase 6)**: `RETIRED_ROLES` in `app/auth.py` refuses sign-in (403) and existing tokens (401), and `/api/users` won't assign it; the rows are left as they are, and plant work is the Admin's. Public registration always creates a `Buyer`. Passwords: bcrypt cost 10, first 72 bytes (bcryptjs-compatible); new passwords need ≥10 characters (`app/validation.py`); login never applies the rule. Login/registration are throttled via the `auth_attempts` table, keyed on the last `X-Forwarded-For` entry (Express `trust proxy` = 1).
- **Accountant (Phase 6 matrix):** read/write on financial and billing records (invoices, expenses, suppliers, customers, payment verification and rejection, reports); read-only on operational data (all orders and their events, batches/production, inventory, sales, production KPIs, rates); no order actions (accept, reject, status, which are Admin-only), no plant writes, no deletes, no users/settings/rates changes. Keep new endpoints in line with it: `require_roles("Accountant")` for these reads and finance writes, `require_admin` for everything else.

### Prices (`app/routers/rates.py`)
The prices buyers are charged are the Admin-set `live_rates` (`POST /api/rates`, Admin only: price > 0 and ≤ 100000, rounded with `round2`, a new product only from `RATE_PRODUCTS`). Each change writes a `rate_history` row (previous price, who, when) in the same transaction; `GET /api/rates/history` reads it. Needs `backend/migrations/004_phase6_rate_history.sql`, applied before deploying. `commodity_prices` / `/api/market-trends/*` is a random simulator, not used for billing.

### Zoho Invoice (`app/zoho.py`, `app/zoho_sync.py`, Phase 6)
Off unless `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `ZOHO_ORG_ID` are set (`ZOHO_DC` default `in`; `ZOHO_ENABLED=false` switches it off). When on, Zoho is the invoice source: every point that issues an invoice (`POST`/`PUT`/`PATCH /status` in `invoices.py`, order accept in `bookings.py`) calls `zoho_sync.issue()` **before** its transaction and stores Zoho's number and ids (`create_invoice_row` writes the `zoho_*` columns only when given, so the code runs before migration 005); if the transaction fails or loses its compare-and-set, the Zoho invoice is voided (`zoho.void_quietly`). Cancel voids in Zoho first; Paid records a payment after the ERP change (`payment_pending` / `void_pending` on failure, retried by `POST /api/invoices/:id/zoho-sync`); the PDF comes from Zoho. Zoho errors are `zoho.ZohoError` → 502. Never call Zoho inside a transaction. Tests use `zoho.set_transport(httpx.MockTransport(...))`; never point a harness at a real Zoho organisation. Needs `backend/migrations/005_phase6_zoho.sql`.

### Payment details (`app/payment_details.py`)
The plant's bank/UPI details are `settings` rows (`BANK_ACCOUNT_HOLDER`, `BANK_NAME`, `BANK_ACCOUNT_NO`, `BANK_IFSC`, `BANK_BRANCH`, `UPI_ID`; older aliases still read). One reader serves the invoice PDF and `GET /api/settings/payment-details` (any signed-in user, those fields only); `POST /api/settings/bank-details` is Admin-only (`/dashboard/settings`) and the only writer: `POST /api/settings/bulk` refuses those keys. No defaults anywhere: missing details show a warning, never made-up values.

### Background work (`app/market.py`, `app/runtime.py`)
On a long-running server the lifespan in `app/main.py` checks the database, seeds demo users (only `SEED_DEMO_USERS=true`, never in production: `NODE_ENV=production` or Vercel), then, **only with `MARKET_SIMULATION=true` (off by default since Phase 6)**, runs the simulated market-price feed: one cycle at start and one every 60 s, each started without waiting for the previous one, in a worker thread. It never runs on Vercel or with `DISABLE_STARTUP_TASKS=true`, and runs once **per process** (use one uvicorn worker).

### PDFs (`app/pdf/`)
The invoice / order invoice PDF (`invoice.py` on `engine.py`, a port of the pdfmake 0.3 layout with the same Roboto fonts) and the GST sales report (`gst_report.py`, a port of the pdfkit 0.18 subset with Helvetica AFM metrics) are drawn with `reportlab`. They reproduce the old Express PDFs (including the GST report's known defects listed in `docs/KNOWN_ISSUES.md`); fonts in `app/fonts/` (`NOTICE.md`) must not be edited.

### Frontend (`web/`, Phase 6)
React 19 + Vite + TypeScript + Tailwind v4 with the shadcn layout (`@/` = `web/src`, components in `src/components/ui`, `components.json`). Commands from `web/`: `npm run dev` (port 5173, proxies `/api` to uvicorn on :5000), `npm run dev:mock` (fixture API in `mock/api-mock.ts` + `mock/management-mock.ts` + `mock/orders-mock.ts`, sign in as `<role>@mock.test` / `mock-password`; prefer it when no development database is available; PDFs and the .xlsx are drawn by the real `app/pdf` generators via `mock/render_document.py` with `backend_py/.venv`, database blocked), `npm run build` (tsc + vite → `web/dist`, which FastAPI/Docker/Vercel serve), `npm run lint` (oxlint).
- Session storage is the same as the old frontend (`localStorage.token`/`authToken`/`user`); `src/lib/api.ts` ends the session on a 401. Don't change an API response for the UI — add fields only.
- Public-site copy lives in `src/lib/company.ts` (taken from the old About Us section), Unsplash photo IDs in `src/lib/media.ts`, founder photos in `public/assets`.
- `src/components/ui/corbel-sales-dashboard.tsx` + `demo.tsx` are the 21st.dev Corbel template kept as delivered (route `/demo/corbel`); its lint warnings are the template's own. Harit Mangal screens are in `src/pages` and `src/components/dashboard` (invoices, reports + plant log, analytics, customers, users, rates; shared pieces in `kit.tsx`). The UI hides what a role can't do, but the server is the authority.
- Orders: `place-order.tsx` (buyer, `/dashboard/new-order`) and `order-sheet.tsx` (every order action by role; buttons mirror `bookings.py` `STATUS_RULES`, a 409 reloads the order). Mock lifecycle in `mock/orders-mock.ts`. Where buyers pay comes from `GET /api/settings/payment-details`.
- `frontend/` (old vanilla JS, `escapeHtml` rule for `innerHTML`) is unserved and will be removed after a Vercel preview check; don't add features to it.

## Deployment
- **Vercel** (production): `vercel.json` builds `web/` (`buildCommand`), rewrites every `/api/*` path to the Python function `api/pyapi.py` (dependencies from the root `requirements.txt`, bundle includes `backend_py/app/**`), `/assets/*` and every other path to `web/dist`, redirects the classic pages, and sets security headers (CSP is report-only for now). Needs `DATABASE_URL` (Neon) and `JWT_SECRET`; the `ZOHO_*` keys optionally. The FastAPI + `web/dist` setup is **not yet verified on a Vercel deployment** — check a preview first. Production needs migrations **001–005** (none recorded as applied there; staging has all five) after a Neon backup branch and before deploying; 003 in the cutover window (it seeds `invoice_sequences`). Status table at the top of `docs/KNOWN_ISSUES.md`.
- **Docker**: multi-stage `Dockerfile` (Node stage builds `web/dist`, Python stage runs uvicorn on port 5000); `docker-compose.yml` needs `DATABASE_URL` and `JWT_SECRET`.
- **Windows**: `start.bat` builds `web/dist` if missing and runs uvicorn on port 5000 from `backend_py/.venv` with `backend/.env`.

Environment template: `backend/.env.example`.
