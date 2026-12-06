@echo off
echo Starting Pyrolysis ERP Application...
REM Needs backend\.env with DATABASE_URL (PostgreSQL / Neon) and JWT_SECRET.
cd backend
node server.js
pause