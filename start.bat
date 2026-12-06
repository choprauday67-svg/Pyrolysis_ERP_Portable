@echo off
echo Starting Pyrolysis ERP Application...
REM Needs backend\.env with DATABASE_URL (PostgreSQL / Neon) and JWT_SECRET.
REM Phase 5: the FastAPI service (backend_py, see README) serves migrated routes.
if exist backend_py\.venv\Scripts\python.exe (
  start "Pyrolysis FastAPI" /D backend_py .venv\Scripts\python.exe -m uvicorn app.main:app --port 8000 --no-server-header
) else (
  echo WARNING: backend_py\.venv not found - /api/customers will not work. See README.
)
cd backend
node server.js
pause