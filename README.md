# Pyrolysis ERP - Portable Version

This is a portable version of the Pyrolysis ERP application that can run on any Windows computer with Node.js installed.

## Quick Start

1. **Extract the ZIP file** to any folder on your computer.

2. **Install Node.js** (if not already installed):
   - Download from https://nodejs.org/
   - Install the LTS version

3. **Run the application**:
   - Double-click `start.bat` in the extracted folder
   - Or open Command Prompt, navigate to the folder, and run `start.bat`

4. **Open your browser** and go to `http://localhost:5000`

## First Login

No accounts with default passwords are created any more. Create the first
administrator from the `backend` folder (choose your own password, at least
10 characters):

```
set ADMIN_EMAIL=you@example.com
set ADMIN_PASSWORD=your-own-strong-password
node scripts/create_admin.js
```

For local development and the automated tests only, demo accounts can be
created by setting `SEED_DEMO_USERS=true` in `backend/.env`. They are never
created in production.

Set `JWT_SECRET` (at least 32 random characters) in `backend/.env`; see
`backend/.env.example`.

## Features

- User authentication and authorization
- Inventory management
- Production tracking
- Sales management
- Expense tracking
- Dashboard with analytics
- Customer portal

## Database

The application uses SQLite database (`pyrolysis_erp.db`) which is included and portable.

## Troubleshooting

- If port 5000 is busy, edit `backend/.env` and change PORT
- Ensure Node.js is installed and in PATH
- Check that no other application is using port 5000

## Development

To modify the application:
- Frontend: `frontend/` folder (React/Vite)
- Backend: `backend/` folder (Node.js/Express)
- Database schema: `backend/database.sql`

Run `npm install` in each folder before development.