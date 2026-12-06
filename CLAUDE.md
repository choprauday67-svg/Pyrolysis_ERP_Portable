# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Pyrolysis ERP for Harit Mangal Industries: an Express 5 (CommonJS, Node ≥18) API plus a static frontend, **being migrated module by module to FastAPI (`backend_py/`, Phase 5; plan and parity rules in `docs/FASTAPI_MIGRATION.md`)**. Deployed on Vercel against Neon PostgreSQL. **PostgreSQL is the only supported database** (SQLite support was removed in Phase 4); local development uses a Neon branch or a local PostgreSQL, never the production branch.

## Commands

Run from `backend/` (the root `package.json` mirrors the same scripts with `backend/` prefixes):

```bash
npm install
npm run db:schema       # apply schema.pg.sql to the database in DATABASE_URL (new database only)
ADMIN_EMAIL=… ADMIN_PASSWORD=… npm run admin:create   # create/promote an admin
npm start               # node server.js on PORT (default 5000); needs DATABASE_URL
npm run dev             # nodemon
npm test                # node tests/run_all.js
```

FastAPI service (from `backend_py/`, reads the same `backend/.env`; needs the same strong `JWT_SECRET` as Express — it has no random dev fallback):

```bash
python -m venv .venv && .venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\python -m uvicorn app.main:app --port 8000 --no-server-header
```

Express forwards migrated prefixes to it (`FASTAPI_URL`, default `http://127.0.0.1:8000`); without it those routes return 502.

Tests are plain Node scripts (no framework); each exits non-zero on failure. Run one suite with e.g. `node tests/rbac.test.js`.

**The API suites (`rbac`, `users`, `system`) make HTTP calls to `localhost:5000` and need the server already running and seeded, and the FastAPI service running for migrated routes (customers, suppliers, expenses, rates, settings, inventory, sales, batches/production, users, invoices, bookings, dashboard, analytics, reports, and sign-in itself)** — otherwise they fail with `ECONNREFUSED`. Only `pdf.test.js` is self-contained. Tests log in with the demo accounts (`admin@`, `employee@`, `accountant@`, `buyer@pyrolysis.com`, passwords `<role>123`), which the server creates at startup only when run with `SEED_DEMO_USERS=true` (never in production; use a development database). Tests and test data must never target the production branch. Tests that sign their own tokens read `JWT_SECRET` from `backend/.env` (`tests/testJwtSecret.js`), so the server and tests must share it.

No lint or build step exists for the backend.

## Architecture

### Request flow
`server.js` mounts `routes/*` → `controllers/*` → `models/*` → `config/db.js`. What remains in Node: the three PDF downloads (`services/invoicePdfService.js`, pdfkit in `reportController`) and market trends (`services/marketTrendService.js`); all other business logic is in `backend_py/app/`. `server.js` exports `app`; it only calls `listen()` when run directly. `api/index.js` re-exports it as the Vercel serverless function.

Some routers are mounted twice as aliases (`/api/auth` and `/api`, `/api/production` and `/api/batches`; also bare `POST /login` and `POST /register`) — these now live in FastAPI (`app/routers/auth.py` `make_router`, `app/routers/batches.py`); keep every alias working when changing them.

### FastAPI migration (Phase 5, strangler pattern)
Migrated so far: **`/api/customers`, `/api/suppliers`, `/api/expenses`, `/api/rates`, `/api/settings`, `/api/inventory`, `/api/sales`, `/api/batches` + `/api/production`, `/api/users`, auth (`/api/auth/*`, `/api/login`, `/api/register`, `/api/me`, `POST /login`, `POST /register`), `/api/invoices` except `GET /api/invoices/:id/pdf`, `/api/bookings` except `GET /api/bookings/:id/invoice`, `/api/dashboard`, `/api/analytics`, and `/api/reports` except `GET /api/reports/gst-sales/export/pdf` (the three PDFs stay in Express, listed in the proxy's `EXPRESS_ONLY` and as `vercel.json` rewrites ahead of the prefix rules)**. Express serves only those PDFs and `/api/market-trends`. Single paths are listed in `FASTAPI_PATHS`/`FASTAPI_POST_PATHS` (proxy) and `MIGRATED_PATHS` (`middleware.py`). Port SQL with `app/sqlcompat.py` `execute()` (same `?` SQL, node-pg-style untyped text params). For a migrated prefix there is no Express router: `middleware/fastapiProxy.js` (mounted before the body parsers) streams the request to FastAPI, and on Vercel `vercel.json` rewrites the prefix to `api/pyapi.py` before the `/api/(.*)` rule. When migrating a module, in one commit: port it to `backend_py/app/routers/`, delete its Express route/controller/model, and add the prefix to `FASTAPI_PREFIXES` (proxy), `MIGRATED_PREFIXES` (`backend_py/app/middleware.py`) and the `vercel.json` rewrites. Responses must stay byte-compatible with Express: `app/jsonutil.py` (JS Date JSON, NUMERIC → number), `app/auth.py` (same 401/403/503 messages, role from DB, `tv` check), `app/middleware.py` (body limit, inputGuard, headers, Express-style 404). Use `app/db.py` `transaction()` and `advisory_lock()` (same `hashtext` keys as Node's `tx.lock`). Tables are declared in `app/tables.py`, never created from it. Stub-database parity harnesses must never be able to reach a real database (target guard; see `docs/FASTAPI_MIGRATION.md`, checks item 5). Alembic has only an empty baseline; **don't run `alembic stamp/upgrade`** (it creates `alembic_version`, a schema change needing approval).

### Database layer (`backend/config/db.js`)
PostgreSQL via `pg`, connection string from `DATABASE_URL` (or `POSTGRES_URL`). Loading the module without one throws, so the server fails fast.

All models use a single mysql2-style interface:
- `db.execute(sql, params)` → `[rows]` for SELECT/WITH, `[{ insertId, affectedRows }]` otherwise.
- Write SQL with **`?` placeholders**; the adapter rewrites `?` → `$n` and appends `RETURNING id` to INSERTs (except tables listed in `TABLES_WITHOUT_ID`: `settings`, `live_rates`, `invoice_sequences` — add any new id-less table there). Compute date boundaries with `utils/dateRange.js` (business time zone, default Asia/Kolkata) and pass them as `'YYYY-MM-DD'` parameters; use `LOWER(col) LIKE ?` for case-insensitive search. `strftime('%Y-%m', col)` is a compatibility function kept for existing queries (`schema.pg.sql`, `migrations/002_pg_compat_functions.sql`); the app no longer creates it at startup.
- Values come back as: NUMERIC/BIGINT as JS numbers, DATE as `'YYYY-MM-DD'` (timestamps stay `Date`).
- **Money:** round and tax with `backend_py/app/money.py` (`round2`, `gst_breakdown`, `sum_money`; port of the removed `utils/money.js`), which work in integer paise with JS double semantics. Don't use `Math.round(x * 100) / 100` or `toFixed` for stored amounts: binary floats mis-round half-paisa values (9% of ₹105.50 came out as 9.49). Bookings and the invoices created from them use the same `gstBreakdown` (9% CGST + 9% SGST, each rounded), so invoice total = amount paid.
- **Transactions:** `db.withTransaction(async (tx) => { … })` commits when the callback resolves and rolls back when it throws. Every `db.execute` made while it runs — including inside models and services — joins the transaction automatically (AsyncLocalStorage), so models need no `tx` argument. `tx.lock(name)` takes a Postgres advisory lock until commit (used as `'invoice_number'` and `'stock'`). Wrap any multi-statement write in one, keep it short, and don't await HTTP or other slow work inside it.

### Business rules (Phase 3) — keep them server-side
- **Orders** (now `backend_py/app/routers/bookings.py`; only the order invoice PDF stays in `bookingController`): Pending Payment → Pending Approval → Accepted → (Processing) → Shipped → Completed. Accept, reject, reject-payment and verify are separate actions; `PATCH /status` only allows the forward moves in `STATUS_RULES`. Reject/cancel only before shipping; a paid order closed that way gets `refund_due = 1` and its invoice is cancelled. Every change goes through `_transition` (compare-and-set on the expected status → 409 when someone else changed it first) and is logged with `_log_event` in `booking_events`. Shipping checks stock with `app/stock.py` (the only stock calculation, also used by the dashboard) and deducts it (`sales` row + `stock_deducted`) in one transaction under the `stock` lock.
- **Invoices** (now `backend_py/app/routers/invoices.py`; the PDF download stays in `invoiceController`): `Draft` (temporary `DRAFT-…` number, editable/deletable) → issued (`Pending`/`Paid`/`Overdue`, content locked, only payment status changes) → `Cancelled` (keeps its number, records reason). Numbers come only from `app/invoice_numbering.py` (`invoice_sequences` counter, `invoice_number` advisory lock, never reused); call it inside the same transaction as the insert. Order-created invoices use the shared `create_invoice_row`/`create_item_row`/`cancel_invoice_row` in `app/routers/invoices.py`.
- **GST**: `utils/gst.js` / `app/gst.py` — IGST when the place of supply (buyer GSTIN / billing state) differs from the company state (first two digits of `COMPANY_GST`, default 23 = Madhya Pradesh). The server computes tax from `tax_percent`; client-sent amounts are a preview only.
- **Revenue** (`backend_py/app/finance.py`, port of the removed `services/financialService.js`): revenue = net sales (taxable value) of issued invoices, excluding GST; gross billed, GST output, collected and receivables are reported beside it. Draft and Cancelled are always excluded.
- **Batches** (now `backend_py/app/routers/batches.py`): status only moves forward (Planned → In-Progress → Completed); Completed needs oil/carbon/steel outputs.
- Users with orders or verified payments can't be deleted (409) — deactivate them.

### Schema management
- `schema.pg.sql` is the full schema for a new database (`npm run db:schema` → `apply_schema_pg.js`). The app never changes the schema at startup.
- Every change also needs a numbered, additive script in `backend/migrations/` for existing databases (production, staging). Apply it to a staging branch first, then to production after a Neon backup branch, **before** deploying code that depends on it.

### Auth / RBAC (`middleware/auth.js`; FastAPI: `app/auth.py`, `app/security.py`, `app/throttle.py`)
Since step 4, sign-in, registration and user management are FastAPI (`app/routers/auth.py`, `app/routers/users.py`) and **FastAPI issues all tokens**; Node only verifies them for the routes it still serves. Keep the two verifiers equivalent.
JWT bearer tokens (HS256, 12 h by default). `protect` verifies the token, then loads the user from the database on every request: inactive or deleted users are rejected, **the role comes from the database, not the token**, and the token's `tv` claim must equal `users.token_version` (bumped on role, status or password change, which ends existing sessions). `authorize(...roles)` gates by role; `admin` is Admin-only. **Admin passes every `authorize` check.** Roles are `Admin`, `Accountant`, `Production Employee`, `Buyer`; legacy names (`worker`, `employee`, `customer`) are mapped by `normalizeRole`. Public registration always creates a `Buyer`.

`config/jwt.js` is the only place Node reads the secret (FastAPI reads it in `app/config.py` and always requires a strong one): production (`NODE_ENV=production` or Vercel) refuses to start without a strong `JWT_SECRET`; local dev without one uses a random per-process secret. Login/registration are throttled via the `auth_attempts` table (`app/throttle.py`; the proxy passes Express's `req.ip` as `X-Forwarded-For`). New passwords need ≥10 characters (`utils/validation.js`); login never applies the rule, so older passwords still work. `middleware/inputGuard.js` rejects `<`/`>` in any text field of a write request (passwords exempt).

### Background work
`services/marketTrendService.js` runs a `setInterval` (60 s) that updates commodity prices, but only when the server is started directly — it never runs on Vercel.

### PDFs
Invoices and report exports use `pdfmake` with its embedded virtual fonts (`pdfmake/build/vfs_fonts`) so they work serverless without filesystem fonts or Chromium. `templates/invoice.html` is the HTML invoice layout.

### Frontend (`frontend/`)
- All pages are hand-written vanilla JS. `index.html` loads `biz-modules.js`, `marketTrends.js` and `biz-dashboard.js`, which renders the login screen and every role's dashboard into `#root`. `assets/index-*.js` is an unused leftover bundle (only its CSS is loaded); don't edit it.
- The other pages (`analytics.html`, `customers.html`, `invoice.html`, `reports.html`, `users.html`) use Chart.js 4.4 from a CDN. They call the API with relative `/api/...` paths and read the token from `localStorage` (`token`, sometimes `authToken`) and the user from `localStorage.user`.
- `biz-modules.js` is loaded first on every page and defines globals used everywhere: `apiRequest` (redirects to sign-in on 401), `createFlash` (escapes its message), and **`escapeHtml`, which must wrap every server-, user- or localStorage-sourced value interpolated into `innerHTML` or an attribute**.
- Express serves `frontend/` statically with an SPA fallback to `index.html` for non-`/api` paths. On Vercel the same routing is in `vercel.json` rewrites: a new top-level frontend file needs its own rewrite entry there.

## Deployment
- **Vercel** (production): `vercel.json` routes `/api/*` → `api/index.js` and the rest → `frontend/`, and sets security headers (CSP is report-only for now). Needs `DATABASE_URL` (Neon) and `JWT_SECRET`.
- **Vercel (FastAPI)**: migrated prefixes go to `api/pyapi.py` (dependencies from the root `requirements.txt`). Not yet verified on a Vercel deployment — check a preview first.
- **Docker**: `docker-compose.yml` runs Express (`Dockerfile`, port 5000) and the FastAPI service (`backend_py/Dockerfile`, internal port 8000); `DATABASE_URL` and `JWT_SECRET` must be set.
- **Windows**: `start.bat` runs the server with `backend/.env`.

Environment template: `backend/.env.example`.
