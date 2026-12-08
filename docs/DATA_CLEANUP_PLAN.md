# Data cleanup plan: Staging and Production (done 2026-12-08)

Status: **Staging rehearsal done 2026-12-08** (backup branch
`backup-staging-pre-cleanup-20261208`, 006/007 applied, section 4 script run, Admin
created; see `KNOWN_ISSUES.md` → Staging rehearsal). Decisions D1–D4 taken: restart
invoice numbers, keep company settings but remove bank/UPI rows, clear market history,
no self-service password change. **Production done 2026-12-08** (backup branch
`backup-production-pre-cleanup-20261208`, cleanup, 001–007, data-only role `prod_app`);
remaining: Admin and deploy, see `docs/GO_LIVE.md`. Every step that writes to a database is marked
**[approval]** and needs an explicit "yes" for that step and that database.

Both databases hold only fake/test data (owner's statement, 2026-12-07). The goal is
to remove every business record and every test account, keep the schema and
technical configuration, and hand the client one Admin account they control.

Neon project `Pyrolysis ERP` (`super-mud-82811246`), Postgres 18:

| Database   | Branch name      | Branch id                 | Notes |
|------------|------------------|---------------------------|-------|
| Production | `production`     | `br-solitary-dust-aecmal5c` | default/primary branch, **not protected** |
| Staging    | `staging-phase0` | `br-lively-snow-aevtnuco`   | child of production (2026-12-06), endpoint `ep-proud-river-aeif02oi` |

## 1. What is there now (read-only counts, 2026-12-07)

Exact `count(*)` per table in `public`:

| Table                     | Staging | Production | Kind | Plan |
|---------------------------|--------:|-----------:|------|------|
| users                     | 155 | 146 | test accounts | **delete all**, then create 1 Admin |
| bookings                  | 127 | 75  | business | delete |
| booking_events            | 66  | —   | business (order history) | delete |
| invoices                  | 87  | 19  | business | delete |
| invoice_items             | 93  | 19  | business | delete |
| invoice_sequences         | 4   | —   | invoice-number counters | delete (numbering restarts at 0001) — **decision D1** |
| sales                     | 26  | 21  | business | delete |
| expenses                  | 11  | 11  | business | delete |
| inventory                 | 13  | 13  | business | delete |
| batches                   | 14  | 13  | business | delete |
| customers                 | 6   | 6   | business | delete |
| suppliers                 | 5   | 5   | business | delete |
| rate_history              | 3   | —   | price-change log | delete, then re-seed 1 row per live rate |
| commodity_price_history   | 4,110 | 4,002 | market-trend history (random simulator output) | delete — **decision D3** |
| auth_attempts             | 37  | —   | sign-in throttle log | delete |
| workers / salary_advances / advance_actions / payroll_records / zoho_void_failures | — | — | tables from 006/007, not created yet | empty when created |
| settings                  | 11  | 11  | configuration | **keep** — **decision D2** |
| live_rates                | 3   | 3   | configuration (current prices) | **keep** (client updates prices) |
| commodity_prices          | 4   | 4   | configuration | **keep** |

`—` = table does not exist there. Production has none of the tables from
migrations 001–007 (H2): it is still on the original schema.

Users by role: Staging 30 Admin, 53 Accountant, 69 Buyer, 3 Production
Employee; Production 28 Admin, 48 Accountant, 67 Buyer, 3 Production Employee.

Settings keys (values not read into this document): `COMPANY_NAME`,
`COMPANY_ADDRESS`, `COMPANY_GST`, `COMPANY_PHONE`, `TYRE_LIMIT`, `OIL_LIMIT`,
`CARBON_LIMIT`, `OIL_PRICE`, `CARBON_PRICE`, `STEEL_PRICE`, `ENERGY_VALUE`.
No bank details are stored yet (buyers see "bank details not set up").

Zoho: 0 invoices on Staging carry a `zoho_invoice_id`; Production has no Zoho
columns yet. Nothing needs voiding in Zoho.

Migration history: the database has **no migrations table**. Applied
migrations are recognised from the schema by
`backend_py/scripts/migration_status.py`, so cleanup does not affect it as long
as no table or column is dropped (this plan drops none).

Database roles (kept): `staging_app_phase1` (Staging app role), `token_roles`
and Neon's own roles.

## 2. Dependencies (foreign keys)

Read from `pg_constraint` (delete rule in brackets: c = CASCADE, n = SET NULL, r = RESTRICT):

```
Staging                                              Production
booking_events.booking_id      -> bookings  (c)      bookings.user_id         -> users     (c)  ← becomes RESTRICT in 003
booking_events.actor_id        -> users     (n)      bookings.payment_verified_by -> users (n)
bookings.user_id               -> users     (r)      bookings.invoice_id      -> invoices  (n)
bookings.payment_verified_by   -> users     (n)      invoice_items.invoice_id -> invoices  (c)
bookings.invoice_id            -> invoices  (n)      invoices.customer_id     -> customers (n)
invoice_items.invoice_id       -> invoices  (c)      inventory.supplier_id    -> suppliers (n)
invoices.customer_id           -> customers (n)      commodity_price_history.commodity -> commodity_prices (c)
inventory.supplier_id          -> suppliers (n)
sales.booking_id               -> bookings  (n)
rate_history.changed_by        -> users     (n)
commodity_price_history.commodity -> commodity_prices (c)
```

After 006/007 also: `salary_advances.worker_id/expense_id`,
`advance_actions.advance_id/worker_id`, `payroll_records.worker_id/expense_id`
(RESTRICT), `bookings.refunded_by` (SET NULL).

H2 check done: Production's key is named exactly `bookings_user_id_fkey`, so
migration 003 drops it by name and replaces it with the RESTRICT key. The
"differently named CASCADE key" risk noted in `KNOWN_ISSUES.md` does not apply.

Because every table that references `users`, `bookings`, `invoices`,
`customers` or `suppliers` is itself cleared, a single `TRUNCATE` of the whole
list (without `CASCADE`) satisfies every key. Leaving out `CASCADE` is deliberate:
if a table that references a cleared table were missing from the list, Postgres
refuses instead of silently emptying it. The kept tables (`settings`,
`live_rates`, `commodity_prices`) are referenced only by tables that are cleared.

## 3. Backups [approval]

Before any delete, one Neon branch per database, taken from its current state:

| New branch | Parent | Purpose |
|------------|--------|---------|
| `backup-production-pre-cleanup-YYYYMMDD` | `production` | full restore point (also covers H2 migrations) |
| `backup-staging-pre-cleanup-YYYYMMDD`    | `staging-phase0` | full restore point |

(Neon console → Branches → Create branch, "current data"; or the Neon MCP
`create_branch` with the parent id.) A branch is a copy-on-write snapshot. It
needs no compute, and restoring is "reset from" or pointing the endpoint at it.
Optional second copy: `pg_dump --format=custom` of each into storage the owner
controls (run by the owner; the connection string never goes through chat).

Keep both backup branches at least until the client has used the system for a
full billing cycle; then delete them (the owner deletes them; no automation).

## 4. Cleanup script (same SQL for both databases) [approval]

Runs as the **owner role** (it truncates), in one transaction, and skips
tables that do not exist on that database yet:

```sql
BEGIN;

DO $$
DECLARE
  t    text;
  list text := '';
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'booking_events', 'sales', 'invoice_items', 'bookings', 'invoices', 'invoice_sequences',
    'inventory', 'batches', 'payroll_records', 'advance_actions', 'salary_advances', 'workers',
    'expenses', 'customers', 'suppliers', 'rate_history', 'commodity_price_history',
    'auth_attempts', 'zoho_void_failures', 'users'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      list := list || CASE WHEN list = '' THEN '' ELSE ', ' END || quote_ident(t);
    END IF;
  END LOOP;
  EXECUTE 'TRUNCATE TABLE ' || list || ' RESTART IDENTITY';
END $$;

-- remove any bank/UPI rows (decision D2: fake details out; the client enters real ones)
DELETE FROM settings WHERE setting_key IN ('BANK_ACCOUNT_HOLDER','BANK_NAME','BANK_ACCOUNT_NO',
  'BANK_ACCOUNT_NUMBER','BANK_IFSC','BANK_IFSC_CODE','BANK_BRANCH','UPI_ID','COMPANY_UPI');

-- one history row per current live rate (what schema.pg.sql seeds), if the table exists
DO $$
BEGIN
  IF to_regclass('public.rate_history') IS NOT NULL THEN
    INSERT INTO rate_history (product_type, unit_price, previous_price, changed_at)
    SELECT product_type, unit_price, NULL, updated_at FROM live_rates;
  END IF;
END $$;

-- check before COMMIT: every cleared table must report 0
SELECT table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text::int AS rows
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;

COMMIT;   -- or ROLLBACK if anything other than settings / live_rates / commodity_prices / rate_history is non-zero
```

`RESTART IDENTITY` resets the id sequences, so the first real order is
`#BK-0001`. With `invoice_sequences` cleared, the first invoice of the month
is `…-0001` (decision D1).

## 5. Order of work

**Staging** (rehearsal):
1. [approval] Backup branch of `staging-phase0`.
2. [approval] Apply 006 and 007 (`migration_status.py --label staging` before and after).
3. [approval] Run the section 4 script; check the counts.
4. [approval] Create the Admin (section 6) and run the final release checks against Staging/Preview.

**Production** (only after Staging passed):
1. [approval] Backup branch of `production`.
2. [approval] Run the section 4 script (cleaning first keeps 003's checks and backfills trivial).
3. [approval] Apply 001 → 007 in order, then `migration_status.py --label production` must report all applied.
4. [approval] M9: create the data-only role (`KNOWN_ISSUES.md`) and switch Production's `DATABASE_URL` to it.
5. [approval] Create the client's Admin (section 6).
6. [approval] Deploy; then smoke test: sign in, place an order as a test buyer, and cancel it.
   That test buyer and order are real rows afterwards: delete them by hand (approval) or keep them as cancelled history.

## 6. Initial Admin for the client

No default password exists anywhere in the code; the only way in is
`backend_py/scripts/create_admin.py`, which:
- refuses unless the database is named twice (`--url-env` + `--expect-host`) and never prints the connection string or password,
- reads the password from the environment only and enforces the password policy,
- refuses an existing email unless `--promote-existing` is given.

Recommended (the client's password never passes through anyone else):

```powershell
# on the client's own machine, in backend_py/, in a fresh PowerShell window
$env:PROD_DATABASE_URL = '<owner connection string from the Neon console>'
$env:ADMIN_NAME = '<client name>'; $env:ADMIN_EMAIL = '<client email>'
$env:ADMIN_PASSWORD = Read-Host   # typed by the client, not pasted into chat or files
python scripts/create_admin.py --url-env PROD_DATABASE_URL --expect-host <production endpoint id, ep-…>
Remove-Item Env:PROD_DATABASE_URL, Env:ADMIN_PASSWORD
```

If the operator has to run it instead: generate a long random password, hand
it over out of band (not email/chat), and have a **second** Admin reset it from
Users → Edit once the client has signed in. There is **no self-service
"change my password" screen** today (decision D4).

Afterwards the client (as Admin): Settings → company details and bank/UPI
details (buyers cannot pay until these exist), Rates → today's prices, then
Users → create Accountant accounts.

## 7. Decisions needed from the owner

- **D1 – invoice numbering:** restart at 0001 (recommended for a clean go-live)
  or continue after the highest test number (keep `invoice_sequences`).
- **D2 – settings:** keep the 11 settings rows (company name/address/GSTIN/phone,
  stock limits, price defaults) or reset them to the `schema.pg.sql` defaults.
  The company values may be the real plant details; check them in Settings first.
- **D3 – market-trend history:** the 4,000+ points are output of the random
  market simulator (`app/market.py`). Clearing is recommended; note that the
  simulator is off by default, so market-trend charts stay empty until prices
  are updated. Keeping them shows invented price movements to the client.
- **D4 – password change:** acceptable to go live without a self-service
  password change (Admins reset passwords), or add one before release.
- **Staging bookings 138–148:** earlier marked "do not modify". A full cleanup
  deletes them; confirm that this instruction is lifted for the cleanup.
- **Production branch protection:** `production` is not a protected branch in
  Neon; consider enabling protection after go-live.
