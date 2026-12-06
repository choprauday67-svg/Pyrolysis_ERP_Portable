# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Pyrolysis ERP for Harit Mangal Industries: an Express 5 (CommonJS, Node ≥18) API plus a static frontend. Deployed on Vercel against Neon PostgreSQL; runs locally on SQLite.

## Commands

Run from `backend/` (the root `package.json` mirrors the same scripts with `backend/` prefixes):

```bash
npm install
node seed.js            # seed local SQLite with demo users (refuses to run against Postgres/production)
node reset_and_seed.js  # DELETEs all transactional data, then reseeds — destructive, local SQLite only
ADMIN_EMAIL=… ADMIN_PASSWORD=… node scripts/create_admin.js   # create/promote an admin (SQLite or Postgres)
npm start               # node server.js on PORT (default 5000)
npm run dev             # nodemon
npm test                # node tests/run_all.js
```

Tests are plain Node scripts (no framework); each exits non-zero on failure. Run one suite with e.g. `node tests/rbac.test.js`.

**The API suites (`rbac`, `users`, `system`) make HTTP calls to `localhost:5000` and need the server already running and seeded** — otherwise they fail with `ECONNREFUSED`. Only `pdf.test.js` is self-contained. Tests log in with the demo accounts (`admin@`, `employee@`, `accountant@`, `buyer@pyrolysis.com`, passwords `<role>123`), which exist only when the server ran with `SEED_DEMO_USERS=true`. Tests that sign their own tokens read `JWT_SECRET` from `backend/.env` (`tests/testJwtSecret.js`), so the server and tests must share it.

No lint or build step exists for the backend.

## Architecture

### Request flow
`server.js` mounts `routes/*` → `controllers/*` → `models/*` → `config/db.js`. Cross-cutting business logic (GST/financial calculations, inventory movements, invoice PDFs, simulated commodity prices) lives in `services/`. `server.js` exports `app`; it only calls `listen()` when run directly. `api/index.js` re-exports it as the Vercel serverless function.

Some routers are mounted twice as aliases (`/api/auth` and `/api`, `/api/production` and `/api/batches`; also bare `/login` and `/register`) — keep both working when changing them.

### Dual database adapter (`backend/config/db.js`)
The driver is chosen at load time: **PostgreSQL** (`pg`) if `DATABASE_URL` or `POSTGRES_URL` is set, else **SQLite** (`better-sqlite3`, file at `DB_PATH` or `backend/pyrolysis_erp.db`; `/tmp` on Vercel/Lambda).

All models use a single mysql2-style interface:
- `db.execute(sql, params)` → `[rows]` for SELECT/WITH/PRAGMA, `[{ insertId, affectedRows }]` otherwise.
- Write SQL in **SQLite dialect with `?` placeholders**. In Postgres mode the adapter rewrites `?` → `$n` and appends `RETURNING id` to INSERTs (except tables listed in `TABLES_WITHOUT_ID`: `settings`, `live_rates`, `invoice_sequences` — add any new id-less table there). New SQL must stay portable across both engines: no `date('now', …)`, `substr()` on dates or `LIKE` on numbers. Compute date boundaries with `utils/dateRange.js` (business time zone, default Asia/Kolkata) and pass them as `'YYYY-MM-DD'` parameters; use `LOWER(col) LIKE ?` for case-insensitive search. `strftime('%Y-%m', col)` works on both because Postgres has a compatibility function (`schema.pg.sql`, `migrations/002_pg_compat_functions.sql`); the app no longer creates it at startup.
- Postgres values come back in SQLite's shapes: NUMERIC/BIGINT as JS numbers, DATE as `'YYYY-MM-DD'` (timestamps stay `Date`).
- **Money:** round and tax with `utils/money.js` (`round2`, `gstBreakdown`, `sumMoney`), which work in integer paise. Don't use `Math.round(x * 100) / 100` or `toFixed` for stored amounts: binary floats mis-round half-paisa values (9% of ₹105.50 came out as 9.49). Bookings and the invoices created from them use the same `gstBreakdown` (9% CGST + 9% SGST, each rounded), so invoice total = amount paid.
- **Transactions:** `db.withTransaction(async (tx) => { … })` commits when the callback resolves and rolls back when it throws. Every `db.execute` made while it runs — including inside models and services — joins the transaction automatically (AsyncLocalStorage), so models need no `tx` argument. `tx.lock(name)` takes a Postgres advisory lock until commit (used as `'invoice_number'` and `'stock'`); SQLite transactions are serialised anyway. Wrap any multi-statement write in one, keep it short, and don't await HTTP or other slow work inside it.

### Business rules (Phase 3) — keep them server-side
- **Orders** (`bookingController`): Pending Payment → Pending Approval → Accepted → (Processing) → Shipped → Completed. Accept, reject, reject-payment and verify are separate actions; `PATCH /status` only allows the forward moves in `STATUS_RULES`. Reject/cancel only before shipping; a paid order closed that way gets `refund_due = 1` and its invoice is cancelled. Every change goes through `Booking.transition` (compare-and-set on the expected status → 409 when someone else changed it first) and is logged with `Booking.logEvent` in `booking_events`.
- **Invoices** (`invoiceController`): `Draft` (temporary `DRAFT-…` number, editable/deletable) → issued (`Pending`/`Paid`/`Overdue`, content locked, only payment status changes) → `Cancelled` (keeps its number, records reason). Numbers come only from `services/invoiceNumbering.js` (`invoice_sequences`, never reused); call it inside the same transaction as the insert.
- **GST**: `utils/gst.js` — IGST when the place of supply (buyer GSTIN / billing state) differs from the company state (first two digits of `COMPANY_GST`, default 23 = Madhya Pradesh). The server computes tax from `tax_percent`; client-sent amounts are a preview only.
- **Revenue** (`services/financialService.js`): revenue = net sales (taxable value) of issued invoices, excluding GST; gross billed, GST output, collected and receivables are reported beside it. Draft and Cancelled are always excluded.
- **Batches**: status only moves forward (Planned → In-Progress → Completed); Completed needs oil/carbon/steel outputs.
- Users with orders or verified payments can't be deleted (409) — deactivate them.

### Schema management — three places
- **SQLite**: `database.sql` builds the base schema on a fresh DB (`initSqliteSchema` in `db.js`), then `ensureSchema()` in `server.js` runs non-destructive migrations (`CREATE TABLE IF NOT EXISTS`, `PRAGMA table_info` + `ALTER TABLE ADD COLUMN`, plus a one-off bookings table rebuild, after which `config/sqliteSchema.js` adds the Phase 3 columns and tables).
- **PostgreSQL**: `schema.pg.sql`, applied manually with `node apply_schema_pg.js`. `ensureSchema()` is a no-op in PG mode.
- A schema change usually has to be made in `database.sql`/`ensureSchema()` **and** `schema.pg.sql`, plus a numbered, additive script in `backend/migrations/` for the existing production database. Apply a migration **before** deploying code that depends on it.

`migrate_sqlite_to_pg.js` and `verify_data_parity.js` are one-time migration tools; `rollback_to_sqlite.md` describes reverting to SQLite.

### Auth / RBAC (`middleware/auth.js`)
JWT bearer tokens (HS256, 12 h by default). `protect` verifies the token, then loads the user from the database on every request: inactive or deleted users are rejected, **the role comes from the database, not the token**, and the token's `tv` claim must equal `users.token_version` (bumped on role, status or password change, which ends existing sessions). `authorize(...roles)` gates by role; `admin` is Admin-only. **Admin passes every `authorize` check.** Roles are `Admin`, `Accountant`, `Production Employee`, `Buyer`; legacy names (`worker`, `employee`, `customer`) are mapped by `normalizeRole`. Public registration always creates a `Buyer`.

`config/jwt.js` is the only place the secret is read: production (`NODE_ENV=production` or Vercel) refuses to start without a strong `JWT_SECRET`; local dev without one uses a random per-process secret. Login/registration are throttled via the `auth_attempts` table (`services/authThrottle.js`). New passwords need ≥10 characters (`utils/validation.js`); login never applies the rule, so older passwords still work. `middleware/inputGuard.js` rejects `<`/`>` in any text field of a write request (passwords exempt).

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
- **Docker**: `Dockerfile` / `docker-compose.yml` run `backend/server.js` on port 5000 with a mounted SQLite file.
- **Windows portable**: `start.bat`.

Environment template: `backend/.env.example`. `README.md` describes the older SQLite-only portable build and is partly out of date.
