# Pyrolysis ERP

ERP for Harit Mangal Industries: an Express API (`backend/`), a FastAPI
service that takes over the API module by module (`backend_py/`, see
`docs/FASTAPI_MIGRATION.md`) and a static frontend (`frontend/`). Production runs on Vercel with a Neon PostgreSQL
database. **PostgreSQL is the only supported database.**

## Quick Start

1. Install Node.js 18 or later (LTS) from https://nodejs.org/.
2. Get a PostgreSQL connection string: a Neon development/staging branch, or a
   local PostgreSQL. Never point development or tests at the production branch.
3. Copy `backend/.env.example` to `backend/.env` and set at least:
   - `DATABASE_URL` — the PostgreSQL connection string
   - `JWT_SECRET` — at least 32 random characters
4. From the `backend` folder:

   ```
   npm install
   npm run db:schema
   npm start
   ```

   `npm run db:schema` creates the tables in a **new, empty** database. For an
   existing database apply the scripts in `backend/migrations/` in order instead.
   On Windows you can also double-click `start.bat`.
5. Start the FastAPI service (Python 3.11+) in a second terminal, from the
   `backend_py` folder:

   ```
   python -m venv .venv
   .venv\Scripts\pip install -r requirements.txt
   .venv\Scripts\python -m uvicorn app.main:app --port 8000 --no-server-header
   ```

   Express forwards the migrated routes (currently customers, suppliers,
   expenses, rates, settings, inventory, sales, batches, users,
   sign-in/registration, invoices, orders, dashboard, analytics and reports — everything except the PDF downloads and market trends) to it, so signing in needs it running.
6. Open `http://localhost:5000`.

The server refuses to start without `DATABASE_URL`.

## First Login

No accounts with default passwords are created. Create the first administrator
from the `backend` folder (choose your own password, at least 10 characters):

```
set ADMIN_EMAIL=you@example.com
set ADMIN_PASSWORD=your-own-strong-password
npm run admin:create
```

For local development and the automated tests only, demo accounts can be
created by setting `SEED_DEMO_USERS=true` in `backend/.env` (use a development
database). They are never created in production.

## Features

- User authentication and role-based access
- Orders, payments and GST invoices
- Inventory and production batches
- Sales and expense tracking
- Dashboard, analytics and reports

## Database

- Full schema for a new database: `backend/schema.pg.sql`
- Changes for existing databases: `backend/migrations/` (apply before deploying
  code that needs them)
- Read-only data checks: `backend/scripts/*.sql`

## Troubleshooting

- `DATABASE_URL is not set`: add it to `backend/.env`.
- If port 5000 is busy, change `PORT` in `backend/.env`.

## Development

- Frontend: `frontend/` (plain HTML/JavaScript)
- Backend: `backend/` (Node.js/Express) and `backend_py/` (FastAPI, Phase 5)
- Developer notes: `CLAUDE.md`; known issues: `docs/KNOWN_ISSUES.md`
