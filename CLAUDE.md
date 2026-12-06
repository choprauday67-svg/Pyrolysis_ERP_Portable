# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Pyrolysis ERP for Harit Mangal Industries: an Express 5 (CommonJS, Node ≥18) API plus a static frontend. Deployed on Vercel against Neon PostgreSQL; runs locally on SQLite.

## Commands

Run from `backend/` (the root `package.json` mirrors the same scripts with `backend/` prefixes):

```bash
npm install
node seed.js            # seed local SQLite (admin@pyrolysis.com / admin123 and other role users)
node reset_and_seed.js  # DELETEs all transactional data, then reseeds — destructive
npm start               # node server.js on PORT (default 5000)
npm run dev             # nodemon
npm test                # node tests/run_all.js
```

Tests are plain Node scripts (no framework); each exits non-zero on failure. Run one suite with e.g. `node tests/rbac.test.js`.

**The API suites (`rbac`, `users`, `system`) make HTTP calls to `localhost:5000` and need the server already running and seeded** — otherwise they fail with `ECONNREFUSED`. Only `pdf.test.js` is self-contained. Tests log in with the seeded accounts (`admin@`, `employee@`, `accountant@`, `buyer@pyrolysis.com`, passwords `<role>123`).

No lint or build step exists for the backend.

## Architecture

### Request flow
`server.js` mounts `routes/*` → `controllers/*` → `models/*` → `config/db.js`. Cross-cutting business logic (GST/financial calculations, inventory movements, invoice PDFs, simulated commodity prices) lives in `services/`. `server.js` exports `app`; it only calls `listen()` when run directly. `api/index.js` re-exports it as the Vercel serverless function.

Some routers are mounted twice as aliases (`/api/auth` and `/api`, `/api/production` and `/api/batches`; also bare `/login` and `/register`) — keep both working when changing them.

### Dual database adapter (`backend/config/db.js`)
The driver is chosen at load time: **PostgreSQL** (`pg`) if `DATABASE_URL` or `POSTGRES_URL` is set, else **SQLite** (`better-sqlite3`, file at `DB_PATH` or `backend/pyrolysis_erp.db`; `/tmp` on Vercel/Lambda).

All models use a single mysql2-style interface:
- `db.execute(sql, params)` → `[rows]` for SELECT/WITH/PRAGMA, `[{ insertId, affectedRows }]` otherwise.
- Write SQL in **SQLite dialect with `?` placeholders**. In Postgres mode the adapter rewrites `?` → `$n`, appends `RETURNING id` to INSERTs (falling back without it for tables lacking `id`), and installs a Postgres `strftime()` shim so SQLite date formatting works. New SQL must stay portable across both engines.

### Schema management — three places
- **SQLite**: `database.sql` builds the base schema on a fresh DB (`initSqliteSchema` in `db.js`), then `ensureSchema()` in `server.js` runs non-destructive migrations (`CREATE TABLE IF NOT EXISTS`, `PRAGMA table_info` + `ALTER TABLE ADD COLUMN`, plus a one-off bookings table rebuild).
- **PostgreSQL**: `schema.pg.sql`, applied manually with `node apply_schema_pg.js`. `ensureSchema()` is a no-op in PG mode.
- A schema change usually has to be made in `database.sql`/`ensureSchema()` **and** `schema.pg.sql`.

`migrate_sqlite_to_pg.js` and `verify_data_parity.js` are one-time migration tools; `rollback_to_sqlite.md` describes reverting to SQLite.

### Auth / RBAC (`middleware/auth.js`)
JWT bearer tokens. `protect` verifies the token; `authorize(...roles)` gates by role; `admin` is Admin-only. **Admin passes every `authorize` check.** Roles are `Admin`, `Accountant`, `Production Employee`, `Buyer`; legacy names (`worker`, `employee`, `customer`) are mapped by `normalizeRole`, which is exported and used in token signing too. Public registration always creates a `Buyer`. `JWT_SECRET` falls back to a hardcoded default if unset — production must set it.

### Background work
`services/marketTrendService.js` runs a `setInterval` (60 s) that updates commodity prices, but only when the server is started directly — it never runs on Vercel.

### PDFs
Invoices and report exports use `pdfmake` with its embedded virtual fonts (`pdfmake/build/vfs_fonts`) so they work serverless without filesystem fonts or Chromium. `templates/invoice.html` is the HTML invoice layout.

### Frontend (`frontend/`)
- `index.html` + `assets/index-*.js|css` is a **compiled React/Vite bundle; its source is not in this repo**. Don't hand-edit the minified bundle.
- The remaining pages (`analytics.html`, `customers.html`, `invoice.html`, `reports.html`, `users.html`) and scripts (`biz-dashboard.js`, `biz-modules.js`, `marketTrends.js`, `biz-styles.css`) are hand-written vanilla JS, using Chart.js 4.4 from a CDN. They call the API with relative `/api/...` paths and read the token from `localStorage` (`token`, sometimes `authToken`) and the user from `localStorage.user`.
- Express serves `frontend/` statically with an SPA fallback to `index.html` for non-`/api` paths. On Vercel the same routing is in `vercel.json` rewrites: a new top-level frontend file needs its own rewrite entry there.

## Deployment
- **Vercel** (production): `vercel.json` routes `/api/*` → `api/index.js` and the rest → `frontend/`. Needs `DATABASE_URL` (Neon) and `JWT_SECRET`.
- **Docker**: `Dockerfile` / `docker-compose.yml` run `backend/server.js` on port 5000 with a mounted SQLite file.
- **Windows portable**: `start.bat`.

Environment template: `backend/.env.example`. `README.md` describes the older SQLite-only portable build and is partly out of date.
