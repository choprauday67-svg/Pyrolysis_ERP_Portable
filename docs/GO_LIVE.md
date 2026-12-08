# Go-live: client Admin, Vercel switch, deploy

State on 2026-12-08: the Production database (`production`, endpoint
`ep-rapid-butterfly-ae30p6ek`) is empty, migrated (001–007) and has the
data-only role `prod_app`. Backup: `backup-production-pre-cleanup-20261208`.
Production on Vercel still runs the old code until step 4.

Do the steps in this order. No secret goes into chat, email or a file.

## 1. Give `prod_app` a password only you know (Neon console)

The password Neon generated when the role was created passed through the
assistant's session, so replace it:

1. console.neon.tech → project **Pyrolysis ERP** → **Branches** → `production`
   → **Roles** → `prod_app` → **Reset password** → confirm.
2. **Connect** (top right) → branch `production`, database `neondb`,
   role `prod_app`, **Connection pooling on** → copy the connection string.
   Keep the tab open; you paste it twice below (steps 2 and 3).

## 2. Create the client's Admin (on your machine)

Open a new PowerShell window and paste this block. It asks for the connection
string and the password with hidden input, checks the database is Production,
creates the Admin and clears everything from the window's memory at the end.

```powershell
Set-Location 'C:\Users\chopr\Desktop\Harit Mangal\remediation\backend_py'
function ConvertFrom-Secret([Security.SecureString]$s) { $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($p) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p) } }
$url = Read-Host 'Production connection string (prod_app, pooled) [hidden]' -AsSecureString
$env:ADMIN_EMAIL = Read-Host 'Client Admin email'
$env:ADMIN_NAME = Read-Host 'Client Admin name'
$p1 = Read-Host 'Admin password, 10+ characters [hidden]' -AsSecureString
$p2 = Read-Host 'Repeat the password [hidden]' -AsSecureString
$tmpJwt = -not $env:JWT_SECRET   # create_admin signs no tokens; the app settings just need a value
if ($tmpJwt) { $env:JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N') }
try {
    $env:PROD_DATABASE_URL = ConvertFrom-Secret $url
    $a = ConvertFrom-Secret $p1; $b = ConvertFrom-Secret $p2
    if ($a -cne $b) { Write-Host 'Passwords do not match; nothing was changed.' -ForegroundColor Yellow }
    else {
        $env:ADMIN_PASSWORD = $a
        .venv\Scripts\python.exe scripts\create_admin.py --url-env PROD_DATABASE_URL --expect-host ep-rapid-butterfly-ae30p6ek
    }
} finally {
    $a = $null; $b = $null; $url = $null; $p1 = $null; $p2 = $null
    Remove-Item Env:PROD_DATABASE_URL, Env:ADMIN_PASSWORD, Env:ADMIN_EMAIL, Env:ADMIN_NAME -ErrorAction SilentlyContinue
    if ($tmpJwt) { Remove-Item Env:JWT_SECRET -ErrorAction SilentlyContinue }
}
```

Expected output: `Target: host ep-rapid-butterfly-ae30p6ek-pooler…` then
`Admin account created (id 1).` It refuses any other database, a password under
10 characters, and an email that already has an account (nothing is changed then).

Better still, the client runs this block on their own machine (it needs a copy
of the repository with `backend_py\.venv` set up, see README), so their password
is typed only by them. There is no "change my password" screen: a second Admin
resets passwords from Users → Edit.

## 3. Point Vercel Production at `prod_app`

vercel.com → project **pyrolysis-erp-portable** → **Settings → Environment
Variables**:

- `DATABASE_URL` (Production) → **Edit** → paste the `prod_app` connection string → Save.
- `JWT_SECRET` (Production) must be a long random value (at least 32 characters)
  and different from Preview's. If unsure, replace it, for example with the
  output of `python -c "import secrets; print(secrets.token_urlsafe(48))"`.
- Leave `ZOHO_*` unset for now (Zoho stays off).

These take effect with the next deployment (step 4), not on the running one.

## 4. Push and deploy

Production deploys from `main`. From `C:\Users\chopr\Desktop\Harit Mangal\remediation`:

```powershell
git push origin phase-1-security
```

Then on GitHub open a pull request `phase-1-security` → `main`, check that the
Vercel Preview build on the pull request succeeds, and merge it. The merge
starts the Production deployment. (Command-line alternative:
`git checkout main`, `git pull`, `git merge --no-ff phase-1-security`,
`git push origin main`.)

## 5. Check Production (5 minutes)

On the production URL, as the client Admin:

1. Sign in; the Overview opens without errors.
2. **Settings → Payment details:** enter the real UPI ID (exactly as in Zoho
   Invoice) → Save. Leave the bank fields empty until the real ones are known
   (buyers then see UPI and Cash only).
3. **Settings:** check company name, address, GSTIN and phone.
4. **Rates:** set today's prices.
5. **Users:** create the Accountant account(s).
6. Optional: open every screen once with the browser console open and confirm
   there are no CSP errors (audit M7).

If the deployment fails, Vercel keeps serving the previous deployment; use
**Deployments → … → Instant Rollback** to go back explicitly. The database
backup is the branch `backup-production-pre-cleanup-20261208`.
