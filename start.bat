@echo off
echo Starting Pyrolysis ERP (FastAPI) on http://localhost:5000 ...
REM Needs backend\.env with DATABASE_URL (PostgreSQL / Neon) and JWT_SECRET,
REM and the backend_py virtual environment (see README).
if not exist backend_py\.venv\Scripts\python.exe (
  echo backend_py\.venv not found. See README: Getting started.
  pause
  exit /b 1
)
cd backend_py
.venv\Scripts\python.exe -m uvicorn app.main:app --port 5000 --no-server-header
pause
