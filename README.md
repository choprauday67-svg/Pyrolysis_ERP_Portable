# Pyrolysis ERP

ERP for Harit Mangal Industries: a FastAPI backend (`backend_py/`) and a
static frontend (`frontend/`). Production runs on Vercel with a Neon
PostgreSQL database. **PostgreSQL is the only supported database.**
(The former Express backend was replaced in Phase 5; see
`docs/FASTAPI_MIGRATION.md`.)

## Quick Start

1. Install Python 3.12 (the version Vercel and Docker use) from https://www.python.org/.
2. Get a PostgreSQL connection string: a Neon development/staging branch, or a
   local PostgreSQL. Never point development or tests at the production branch.
3. Copy `backend/.env.example` to `backend/.env` and set at least:
   - `DATABASE_URL` — the PostgreSQL connection string
   - `JWT_SECRET` — at least 32 random characters
4. From the `backend_py` folder:

   ```
   python -m venv .venv
   .venv\Scripts\pip install -r requirements.txt
   .venv\Scripts\python scripts\apply_schema.py
   .venv\Scripts\python -m uvicorn app.main:app --port 5000 --no-server-header
   ```

   `scripts\apply_schema.py` creates the tables in a **new, empty** database.
   For an existing database apply the scripts in `backend/migrations/` in
   order instead. On Windows you can also double-click `start.bat` (after
   creating the virtual environment).
5. Open `http://localhost:5000`.

The server refuses to start without `DATABASE_URL` and a strong `JWT_SECRET`.

## First Login

No accounts with default passwords are created. Create the first administrator
from the `backend_py` folder (choose your own password, at least 10 characters):

```
set TARGET_DATABASE_URL=postgresql://...the database to change...
set ADMIN_EMAIL=you@example.com
set ADMIN_PASSWORD=your-own-strong-password
.venv\Scripts\python scripts\create_admin.py --url-env TARGET_DATABASE_URL --expect-host <its host or Neon endpoint id>
REM add --promote-existing only to turn an EXISTING account into an Admin (it replaces that password)
```

The script never picks the database from `DATABASE_URL` or `backend/.env`: it
refuses to connect unless the URL's host matches `--expect-host`.

For local development only, demo accounts can be created by setting
`SEED_DEMO_USERS=true` in `backend/.env` (use a development database). They
are never created in production.

## Features

- User authentication and role-based access
- Orders, payments and GST invoices (PDF downloads)
- Inventory and production batches
- Sales and expense tracking
- Dashboard, analytics, reports (CSV, Excel, PDF) and simulated market prices

## Database

- Full schema for a new database: `backend/schema.pg.sql`
- Changes for existing databases: `backend/migrations/` (apply before deploying
  code that needs them)
- Read-only data checks: `backend/scripts/*.sql`

## Troubleshooting

- `DATABASE_URL is not set`: add it to `backend/.env`.
- If port 5000 is busy, start uvicorn with another `--port`.

## Development

- Frontend: `frontend/` (plain HTML/JavaScript) — what is served today
- New frontend (Phase 6, in progress, not served yet): `web/` — React +
  Vite + TypeScript + Tailwind. `npm install` then `npm run dev` (proxies
  `/api` to uvicorn on port 5000) or `npm run dev:mock` (no backend needed).
  See `web/README.md`.
- Backend: `backend_py/` (FastAPI); `backend/` now holds only the SQL schema,
  migrations, data checks and the `.env` file
- Developer notes: `CLAUDE.md`; known issues: `docs/KNOWN_ISSUES.md`
