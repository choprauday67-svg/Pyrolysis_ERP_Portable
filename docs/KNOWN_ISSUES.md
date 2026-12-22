# Known issues

## Current status and release blockers (reviewed 2026-12-07)

This section is authoritative; the phase notes below are history and say so
where they have been overtaken. Code at `12b1084` (`phase-1-security`, not
pushed). Production still runs the September 2026 deployment (Express,
pre-Phase 1).

### Cleanup and audit (2026-12-22)

Removed: `frontend/`, the Helvetica AFM files, the pdfmake layout port in `app/pdf/engine.py` (only `roboto()`
was used) and unused helpers. Fixed, each with a test that failed before unless noted:

- `PUT /api/invoices/:id` on an issued invoice ignored a changed HSN or unit but answered "Invoice updated"; now 409.
- The same endpoint could overwrite a cancellation made at the same moment (Cancelled became Paid); now 409.
- Two people issuing one draft through that endpoint could each take a number. The draft is now claimed by a
  conditional UPDATE. The order of statements is tested; two real PostgreSQL sessions were not.
- Approving a salary lowered below the deductions already recorded gave a negative net pay; now 409.
- The GST table on the Reports page added cancelled invoices to its totals; the PDF never did. (No UI test suite.)

Open, not changed:

- A Netlify site (`zesty-alfajores-577645`) is also connected to the repository and publishes the whole repo as static
  files. `/frontend/*` was reachable there (without an API, so not usable) until this branch is merged. Nothing in the
  repo configures it; disconnect it in Netlify if it isn't needed.
- A deduction or deferral can be recorded for a future month, though a future month can't be approved.
- Editing or deleting a Completed batch doesn't check that its output is already sold; stock then shows 0.
- `/demo/corbel` (template demo) is public in Production; `web/public/assets/logo.png` is unused in the code but public.
- Routes the new UI doesn't call (`/api/suppliers`, `/api/market-trends`, `/api/settings/limits|prices|bulk`) are kept
  as part of the API contract.

### Report exports (2026-12-22)

- **No migration is needed.** 008's five columns are present on Production and on `staging-phase0` (catalog check).
- **Legacy HSN:** a read-only count on Production found 3 item lines, on Paid invoices dated from 2026-12-17,
  carrying `3811` for oil (the plant's code is `27101990`). They are issued, so nothing rewrites them: the GST
  register groups them under `27101990`, shows "3811 (review)" and lists the invoices under Review flags.
  Whether to amend them is the CA's decision. The invoice PDF still prints the stored code.
- **Tyre feedstock and freight** had no expense category, so profit left them out. The expense form now offers
  both (`expenses.type` is free text). Until each direct cost is recorded, or confirmed nil in the workbook,
  the net margin reads "Incomplete". "Nil" typed in a downloaded workbook stays in that file.
- Freight booked earlier as "Fuel and logistics" counts under Power and fuel; it can't be told apart.
- Review rules are our choice, not law: a sale without GSTIN is "high value" from ₹ 50,000 taxable
  (`HIGH_VALUE`), and test-looking names are guessed from a word list and vowel-less lowercase names.
- Payment status and ageing are as at the time of export, also for closed months (no status history is kept).
- The Products and Customers sheets are gone: products are on P&L Breakdown, unpaid invoices on Invoices.

### Production database (2026-12-08)

Done on `production` (`br-solitary-dust-aecmal5c`): backup branch
`backup-production-pre-cleanup-20261208` (`br-spring-resonance-aejotikn`, taken
before any change) → cleanup script (same counts as Staging: every business/user
table 0, company settings, `live_rates`, `commodity_prices` kept, no bank/UPI rows)
→ 001–007 applied in order as `neondb_owner` (`migration_status.py --label production`:
all present) → M9: data-only role `prod_app` (SELECT/INSERT/UPDATE/DELETE on all tables,
sequences, `strftime()`, default privileges for new tables; CREATE/ALTER/DROP/TRUNCATE
refused, checked). **Still to do:** reset `prod_app`'s password in the Neon console and
put its pooled connection string in Vercel's Production `DATABASE_URL`; create the
client's Admin; deploy (`docs/GO_LIVE.md`). Neon branch protection is **not** on: the
current Neon plan does not offer it (HTTP 422). The old Production deployment still
runs on the owner role against the empty, migrated database until the new code ships.
Staging was emptied again afterwards (no accounts).

### Staging rehearsal (2026-12-08)

Done on `staging-phase0` only (Production untouched), per `docs/DATA_CLEANUP_PLAN.md`:
backup branch `backup-staging-pre-cleanup-20261208` (`br-gentle-wildflower-ae6umlhm`)
→ 006 + 007 applied (`migration_status.py`: 001–007 all present; `staging_app_phase1`
already had data privileges on the new tables and sequences through default privileges,
no grants needed) → cleanup script (every business/user table 0, identities restarted,
`rate_history` re-seeded, bank/UPI rows removed; company settings, `live_rates`,
`commodity_prices` kept) → `create_admin.py` (refuses a wrong host, a weak password and
an existing email; created Admin id 1) → API and browser checks against Staging
(order → UPI/Cash payment → Accountant verify → Admin accept → first invoice
`INV202612-0001`, ship/complete, reject + refund, dispatch at price 0, Settings UPI entry,
payroll, permission denials; mobile 390 px and desktop 1440 px, no overflow or console errors).
The rehearsal rows were removed by a second cleanup run the same day; Staging has no accounts.

Payment methods (2026-12-08): buyers can pay by **UPI** or **Cash**; **Bank Transfer /
NEFT** is offered only once all bank fields are saved (`payment_details.payment_methods`,
enforced on `POST /api/bookings/:id/payment`). The UPI ID is entered by the Admin in
Settings → Payment details (not synced from Zoho); the buyer gets a `upi://pay` link with
the amount, no QR image. Cash still needs a receipt number as the reference. The form
cannot blank all payment details at once ("Enter the bank account details, a UPI ID, or
both"): the Admin replaces a UPI ID, it is removed only in the database. Dispatches from
the plant controls are recorded at price 0.

### Database migrations

| Migration | What the code needs it for | `staging-phase0` | Production |
|---|---|---|---|
| 001 security | `users.token_version` read on **every** authenticated request; `auth_attempts` on every sign-in and registration | applied (verified 2026-12-07) | applied 2026-12-08 |
| 002 `strftime()` | monthly reports, Excel export | applied (functions present) | applied 2026-12-08 (replaced the old copies) |
| 003 business rules | orders (`billing_*`, `refund_due`, `booking_events`), invoice numbers (`invoice_sequences`), GST (`place_of_supply`), cancel, shipping (`sales.booking_id`) | applied 2026-12-06 | applied 2026-12-08 |
| 004 rate history | `POST /api/rates` (writes history in the same transaction), `GET /api/rates/history` (rates screen, dashboards) | applied 2026-12-07 | applied 2026-12-08 |
| 005 Zoho | only when the `ZOHO_*` keys are set (every `zoho_*` write is behind `zoho.enabled()`) | applied 2026-12-07 | applied 2026-12-08 |
| 006 workers / payroll | `/api/workers`, `/api/payroll`, salary-advance expenses (commit `b37db8e`) | applied 2026-12-08 | applied 2026-12-08 |
| 007 refunds / Zoho void failures | `POST /api/bookings/:id/refund` (audit M3); `zoho_void_failures` written only when a Zoho void fails (M8) | applied 2026-12-08 | applied 2026-12-08 |

Without 001 nobody can sign in or use the API; without 003 orders and invoice
issuing fail. **All of 001–005 are needed in production before the Phase 6
code goes live** (005 can technically wait for Zoho, but apply it with the
rest). Production's actual state has not been checked (no production access
in this phase); a read-only check of the catalog is the first step of the
production release. Order: Neon backup branch → 001 → 002 → 003 → 004 → 005 →
deploy. All five are additive and idempotent. Notes:

- **003 seeds `invoice_sequences` from existing invoice numbers.** The old
  production code keeps issuing `INVyyyymm-nnnn` numbers its own way until the
  new code is live, so any invoice it issues after 003 is applied leaves the
  counter behind and the new code's next issue fails on `invoice_number`
  UNIQUE (500) until the counter passes it. Apply 003 in the cutover window,
  or re-run its `INSERT INTO invoice_sequences … ON CONFLICT … GREATEST` right
  before switching traffic.
- 003 re-creates `bookings_user_id_fkey` as RESTRICT, which validates every
  row: an order whose user no longer exists makes it fail (it passed on
  staging, a copy of production from 2026-12-06). With 003 applied, the old
  code's user delete fails for users with orders (intended).
- 004 seeds one history row per current rate; rate changes made by the old
  code between 004 and the deploy are not in the history (cosmetic).
- 001 adds `token_version NOT NULL DEFAULT 0`; the old code is unaffected.
- No `alembic_version` table anywhere; Alembic stays unstamped.

**Checking a database: `backend_py/scripts/migration_status.py`** (read-only;
added 2026-12-07; not run against production). It reports each
of 001–005 as APPLIED / PARTIAL / MISSING with the missing objects, whether
`alembic_version` exists, and whether `invoice_sequences` is behind the
invoice numbers already issued (the 003 cutover risk). It needs an explicit
database: it never reads `DATABASE_URL` or `backend/.env` on its own. It runs
only catalog `SELECT`s in a `READ ONLY` transaction that is rolled back, and
prints host and database name, never credentials. Exit 0 = all present,
1 = something missing, partial or behind, 2 = bad arguments or a
connection/query error. From `backend_py/`, with the URL in an environment
variable (so it stays out of shell history):

```powershell
$env:STAGING_DATABASE_URL = "<staging-phase0 connection string>"
.venv\Scripts\python scripts\migration_status.py --label staging --url-env STAGING_DATABASE_URL
Remove-Item Env:STAGING_DATABASE_URL
```

Use a separate variable and `--label production` for production (only with
approval for a read-only production check). Checked without a database
(argument errors, connection errors with credentials redacted, report logic on
a fake catalog) and on staging:

- **`staging-phase0` result (2026-12-07):** the script's own queries (generated
  from its `CHECKS`) ran through the Neon tools in one `READ ONLY` transaction
  on `br-lively-snow-aevtnuco` / `neondb` (PostgreSQL 18.7), and its
  `report()` read the results: 001 4/4, 002 2/2, 003 17/17, 004 2/2, 005 5/5
  APPLIED; `alembic_version` absent; `invoice_sequences` in step (INV202606 1,
  INV202609 7, INV202610 1, INV202612 68, each equal to the highest number
  issued). Exit 0. Matches the migration records above. The script's own
  connection code (psycopg, TLS, read-only session) has not run against Neon
  yet: that needs the connection string in an environment variable.

### Final audit remediation (2026-12-07, uncommitted on `phase-1-security`)

Fixed in code: H1 (server-side GST, 1-paisa check), M1 (no invoice cancel for
Shipped/Completed orders), M2 (Paid order invoices stay Paid), M3 (Admin
refund recording, migration 007), M4 (amount/date validation on expenses,
tyre receipts and sales; manual sales checked against stock under the `stock`
lock; order-created sales rows locked), M5 (dummy bcrypt for unknown emails),
M6 (lockout per email + network; 50 per email from any network), M7 (CSP
enforced in `vercel.json` and `app/middleware.py`), M8 (`zoho_void_failures`,
Admin list/retry), L1 (attempt recorded before the check), L2 (bad stored hash
→ 401), L3 (non-numeric `…_id` → 400), L4 (CSV/xlsx formula neutralising;
payroll PDF text escaped), L5 (query strings guarded), L6
(`create_admin.py --promote-existing`), L7 (Python 3.12 via `.python-version`
and the `Dockerfile`), L8 (CLAUDE.md / README). H2 and M9 need production
access (below).

Final release pass (2026-12-07, also uncommitted): manual invoices no longer
require a phone (the form marked it optional and saved customers may have
none; a blank phone is stored as NULL); the "payment verified" message shows
2 decimals; phone/tablet layout fixes (invoice cards on phones, pinned row
actions on wide tables, 16px form fields so iOS does not zoom, 40px small
buttons on phones, top navigation from 1024px so tablets no longer scroll
sideways, labelled account menu). Data cleanup plan: `docs/DATA_CLEANUP_PLAN.md`
(not executed).

**Production-specific verification (needs approval and production access):**

1. H2: run `scripts/migration_status.py --label production` (read-only), then
   Neon backup branch → 001…007 in order → deploy. Foreign-key name checked
   read-only on 2026-12-07: Production's key is `bookings_user_id_fkey`
   (CASCADE), so 003 replaces it as intended. Production has none of the
   001–007 tables yet. Full order of work: `docs/DATA_CLEANUP_PLAN.md`.
2. M9: confirm the role in Production's `DATABASE_URL`. If it is the owner
   (`neondb_owner`), create a data-only role and switch the env var:

   ```sql
   CREATE ROLE prod_app LOGIN PASSWORD '<generated in Neon>';
   GRANT CONNECT ON DATABASE neondb TO prod_app;
   GRANT USAGE ON SCHEMA public TO prod_app;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO prod_app;
   GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO prod_app;
   GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO prod_app;   -- strftime()
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO prod_app;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO prod_app;
   ```

   Migrations keep running as the owner role. (Staging already uses
   `staging_app_phase1` this way.)
3. M7: the CSP is enforced from this commit on; open every screen of the
   Preview once with the browser console open and confirm no CSP violations
   before promoting.
4. L7: the local venv is Python 3.11; run the final checks on 3.12 (Vercel's
   minimum) as well.

**Decisions taken in the code (confirm or change):**

- Sales outside the order flow: only stock-tracked products (`Oil`,
  `Pyrolysis Oil`, `Carbon Black`, `Steel`, `Steel Wire`, `Recovered Steel
  Wire`, `Scrap Steel Wire`, `Gas`, `Tyres`); a dispatch larger than stock is
  refused.
- Dispatches (Plant log) are recorded at price 0: `POST /api/sales` defaults a
  missing `price_per_unit` to 0 (owner decision 2026-12-08).
- Sign-in limits: 5 per email per network, 20 per network, 50 per email from
  any network in 15 minutes (all overridable by environment variables).
- Invoices without `tax_percent` are taxed at 18%; `tax_percent` still accepts
  any value 0–28 (not only the GST slabs).
- A refund is recorded once, with a 6–40 character bank reference; it can't be
  edited afterwards (a correction would need a new action).
- Commit `b37db8e` was authored with the placeholder e-mail
  `YOUR_GITHUB_EMAIL`; fix `git config user.email` before pushing (and amend
  only with the owner's approval).

### Preview blockers (before a Vercel preview is trusted)

1. (Updated 2026-12-07) `vercel.json` now sets `outputDirectory: web/dist`;
   see CLAUDE.md "Deployment" for what was verified on Preview. Still to
   confirm on the final Preview: Python 3.12 runtime, function bundle size /
   cold start, and no CSP violations now that the policy is enforced.
2. The preview must use the `staging-phase0` connection string, never
   production; Preview-scoped env vars (`DATABASE_URL`, `JWT_SECRET`) not set
   or checked yet. Leave the `ZOHO_*` keys unset.
3. Not yet run against a real database: the Phase 6 API (rates history, order
   screens, bank details save, Settings screen) and every write path since
   Phase 5 (pending checks below).

### Production blockers

1. Migrations 001–007 on production (table above), after a Neon backup
   branch; 003 in the cutover window. 006 and 007 on staging first.
2. A successful preview check (blockers above and Phase 5 pending checks 1–3).
3. Admin enters the real bank/UPI details after the deploy (none exist on
   staging; production not checked). Until then buyers see the warning.
4. Production env vars: strong `JWT_SECRET` (FastAPI refuses to start
   without one), `DATABASE_URL`; `SEED_DEMO_USERS` and `MARKET_SIMULATION`
   unset.
5. Users holding the retired Production Employee role lose access at deploy
   (by design); confirm nobody depends on it.

### Business decisions needed

- The 7 pre-Phase 2 invoices with wrong stored totals (₹13,319.50
  understated; see below): correct, credit/debit note, or leave.
- Whether to switch on Zoho Invoice (then: test organisation first, tax
  groups, number prefix that cannot clash with `INVyyyymm-nnnn`).
- ~~Refunds are only a flag~~: the Admin now records refunds (audit M3,
  migration 007).
- Buyers can't cancel their own orders; keep that?
- Invoice series per month vs per financial year.
- Staging test data cleanup (incl. orders 138–148), and when.

### Later improvements

- Audit history for payment-detail changes. *(`POST /api/settings/bulk` no
  longer writes payment-detail keys: fixed 2026-12-07, see "Payment (bank)
  details".)*
- GST sales PDF defects reproduced from Express (₹ glyph, date string,
  overlapping rows). *(Fixed 2026-12-18: `app/pdf/gst_report.py` rewritten as
  a register with wrapping rows, dd-mm-yyyy dates, Roboto ₹, company header
  from settings only, rate-wise and HSN-wise summaries; cancelled invoices
  listed but not totalled. The monthly profit .xlsx was rebuilt at the same
  time (`app/reports_export.py`, five sheets, the hard-coded "Est. Production
  Cost" row dropped). `GET /api/reports/gst-sales` gains `id`,
  `place_of_supply` and `cancel_reason` fields; nothing removed.)*
- 500s that expose database messages (expenses, inventory, sales, market
  trends); duplicate GSTIN → 500 instead of 409.
- Order lists without paging; JS bundle over 500 kB (code splitting).
- ~~Remove the unserved classic `frontend/`~~ *(removed 2026-12-22; its old
  hard-coded bank details stay readable in the Git history).*
- Month filters on timestamp columns use UTC (see "Open: later phases").

## Phase 5: FastAPI migration (complete; final audit pending)

Plan, contract rules and known differences: `docs/FASTAPI_MIGRATION.md`.

- **Migrated:** `/api/customers` (step 1); `/api/suppliers`, `/api/expenses`,
  `/api/rates`, `/api/settings` (step 2); `/api/inventory`, `/api/sales`,
  `/api/batches` and `/api/production` (step 3); `/api/users`, `/api/auth/*`,
  `/api/login`, `/api/register`, `/api/me`, `POST /login`, `POST /register`
  (step 4); `/api/invoices` except `GET /api/invoices/:id/pdf` (step 5);
  `/api/bookings` except `GET /api/bookings/:id/invoice` (step 6);
  `/api/dashboard`, `/api/analytics`, `/api/reports` except
  `GET /api/reports/gst-sales/export/pdf` (step 7); the three PDF
  downloads, `/api/market-trends`, `/api/health`, static files and startup
  tasks (step 8). **Express has been removed.**
  Same URLs, status codes,
  messages and JSON; checked read-only against `staging-phase0` (steps 2–3:
  byte-identical to the removed Express controllers for every GET and every
  error case; batch warnings and completion rules identical to the JS
  functions on all stored batches).
- *(Steps 1–7, resolved in step 8)* Running locally needed two processes
  (Express proxying to FastAPI); now one: uvicorn on port 5000 (`start.bat`).
- **Vercel:** `vercel.json` sends every `/api/*` path to the Python function
  `api/pyapi.py`. **Not verified on Vercel yet**; deploy a preview and check
  before production (see pending checks below).
- **`JWT_SECRET` is required in every environment.** FastAPI refuses to start
  without a strong one (Express in development invented a random one).
- **Alembic:** only an empty baseline revision. Nothing is stamped; stamping
  creates `alembic_version` (schema change, needs approval).
- **Unchanged on purpose:** a duplicate GST number on create/update is still a
  500 (`Unable to create customer` / `Unable to update customer`) rather than
  a 409; a non-numeric customer id is still a 500. Changing them is an API
  change for later.
- Unchanged on purpose in step 2 (kept identical; candidates for a later,
  deliberate API change):
  - `/api/expenses` errors return 500 with the error text (PostgreSQL's
    message, e.g. `invalid input syntax for type integer: "abc"`), as the
    Express controller did. This exposes database messages to signed-in
    Accountants/Admins.
  - `PUT /api/expenses/:id` writes type, amount and date as sent; a missing
    field becomes NULL and fails with a 500 (no 400 check).
  - `/api/rates` 500 bodies have no `success` field. *(Phase 6: `POST
    /api/rates` now validates; see "Phase 6: roles and rates".)*
  - `POST /api/settings/bulk` accepts any key. *(Phase 6: except the
    payment-detail keys, refused with 400.)*
- Unchanged on purpose in step 3: `/api/inventory` and `/api/sales` 500s
  carry the error text (database message or the JS TypeError text, e.g.
  `Cannot destructure property 'supplier_id' of 'req.body' as it is
  undefined.`); `PUT /api/inventory/:id` writes all four fields as sent.
- Small internal difference: multi-statement writes (supplier, expense,
  inventory, sales and batch create/update: check, write, read-back) now run
  in one transaction instead of separate statements. The responses are the
  same.
- New Python dependency `tzdata` (time zones for `Asia/Kolkata` on Windows).
- Step 4 (users and auth):
  - *(Historical; Express removed in step 8.)* Sign-in, registration and user
    changes needed FastAPI while Express still served other routes, and both
    services shared `JWT_SECRET` / `JWT_EXPIRES_IN`.
  - Checked: 57 stubbed-database scenarios (login, throttling, register,
    me, user create/update/status/delete, session revocation by
    `token_version`) identical to the removed controllers, including the SQL
    sent; read-only GETs (`/api/users`, `/api/users/:id`, `/api/me`, 401
    stale session, 403 non-admin) identical on `staging-phase0`; Python and
    Node tokens and bcrypt hashes accepted by each other.
  - New Python dependency `bcrypt` (5.x refuses passwords over 72 bytes, so
    the code passes the first 72 bytes, as bcryptjs uses them).
  - Unchanged on purpose: `PUT /api/users/:id` with a non-string password or
    no body is a 500 (`Server error while updating user`); a non-numeric user
    id is a 500 on `GET` (`Unable to fetch user`); `POST /api/users` checks a
    duplicate email case-sensitively (registration does not); a user with a
    `NULL` password hash gets a 500 at sign-in.
  - Small internal difference: user update, status change and delete (check,
    write, read-back) now run in one transaction.
  - Lower-casing emails uses Python's `str.lower()`; it differs from JS
    `toLowerCase()` only for a few rare Unicode letters (e.g. `İ`), which
    `isValidEmail`-style addresses don't normally contain.
- Step 5 (invoices):
  - *(Resolved in step 8: the PDF is drawn by FastAPI.)* **The invoice PDF
    stayed in Express** (pdfmake) until the reports step;
    every other invoice route is FastAPI. Invoice numbering exists twice
    (`app/invoice_numbering.py`, and `services/invoiceNumbering.js` for
    bookings): both use the same counter and the same advisory lock, so they
    can't hand out the same number, but a change to the format must be made
    in both. *(Resolved in step 6: only the Python one remains.)*
  - Checked: 70 stubbed-database scenarios (create Draft/issued, intra/
    inter-state, legacy amounts, validation, Draft edit and issue, issued
    edit lock, status changes with stale compare-and-set and rollback,
    cancel, delete) identical to the removed controller, including SQL,
    parameters, locks and transaction boundaries; 12,511 money/GST amounts
    and the GST/GSTIN helpers identical to `utils/money.js`/`utils/gst.js`;
    real GET/PUT-no-change/refusal cases identical on `staging-phase0` in
    read-only sessions. Draft paths were checked on the stub only (staging
    has no drafts).
  - `pg_param` now sends arrays as PostgreSQL array literals and objects as
    `JSON.stringify` text, exactly as node-pg does (affects only odd inputs
    such as an array in a text field, in every migrated module).
  - Unchanged on purpose: `PUT` on an issued invoice without
    `payment_status` sets it to `Pending` (the validator defaults it); a
    non-numeric invoice id is a 500; client-sent amounts are still used for
    items without `tax_percent` (legacy callers).
  - *(Overtaken in step 8.)* Every `/api/*` path now goes to the Python
    function, whose middleware matches routes case-insensitively; only the
    `/api` prefix itself is case-sensitive on Vercel. To check on the preview.
- Step 6 (bookings / orders):
  - *(Resolved in step 8.)* The order invoice PDF stayed in Express until
    step 8; every other order route was FastAPI.
  - **Invoice numbering now exists only in Python** (`app/invoice_numbering.py`);
    `services/invoiceNumbering.js` and `models/ratesModel.js` were removed, so
    the step 5 note about two numbering implementations no longer applies.
  - **Temporary duplicate (resolved in step 7): the stock calculation** was in
    `services/inventoryService.js` (dashboard, Node) and `app/stock.py` (order
    shipping, FastAPI) until the dashboard migrates in step 7. Same queries
    and arithmetic; a change must be made in both. Shipping is the only
    caller that deducts stock and it holds the `stock` advisory lock, so the
    lock semantics are unchanged.
  - Checked on a stub database only (no real database was used in step 6,
    see the incident below): 113 scenarios identical to the removed
    controller in status, body, SQL, parameters, advisory locks and
    transaction boundaries; invoice parity rerun on the shared invoice
    helpers (69/70, as in step 5); proxy routing offline. The step 1–4
    real-database regression scripts were not rerun; they belong to the
    final audit.
  - Unchanged on purpose: a missing JSON body on create, payment submit or
    `PATCH /status` is a 500 (`System error during booking execution`,
    `Failed to submit payment details`, `Status update failed`), as the
    destructuring of `req.body` failed in Express; `quantity` is read with
    `parseFloat`, so `"12kg"` books 12 and `[3, 4]` books 3; numeric
    `notes` are stored as text (`42` → `"42"`) and a numeric
    `payment_reference` is ignored (order stays `Pending Payment`), as
    before; a live rate of 0 is "Invalid commodity type".
  - Stock messages format numbers like `toLocaleString('en-IN')`
    (`app/intl.py`, identical on 4,033 sample values incl. rounding at 3
    decimals and lakh/crore grouping).
- Step 7 (dashboard, analytics, reports):
  - *(Resolved in step 8.)* Express served only the three PDF downloads and
    `/api/market-trends` until step 8.
  - **Stock reconciled:** `services/inventoryService.js` was deleted;
    `app/stock.py` is the only stock calculation (dashboard and order
    shipping). It was verified identical to the Node version in steps 6
    and 7. Likewise `services/financialService.js` → `app/finance.py` only.
    `utils/money.js` had no Node user left and was removed (`app/money.py`
    is the only money implementation).
  - **Remaining small duplicates until step 8 (resolved in step 8 — one
    implementation each):** the GST sales list query
    (`invoiceModel.getSalesGstSummary` for the PDF and
    `reports.sales_gst_summary` for the JSON report, same SQL) and the
    market-trend summary read (`commodityTrendModel.getMarketTrendSummary`
    for `/api/market-trends/summary`, `dashboard._market_trend_summary` for
    the dashboard). Change both or neither.
  - **Chart dates** (`charts.*.date` in `/api/dashboard/stats`) are
    `M/D/YYYY`, what `toLocaleDateString()` gives on Vercel (UTC, en-US).
    Express run locally on a machine set to India/en-IN gave `D/M/YYYY`;
    FastAPI gives the production format everywhere.
  - **Date filters** (`date`, `from`, `to`): `YYYY-MM-DD` (what the
    frontend sends) behaves exactly as before. Other forms are read as
    `new Date(value)` reads them on a UTC server (ISO date/time with or
    without offset, `YYYY/MM/DD`, `MM/DD/YYYY`, `Dec 6, 2026`, `6 Dec 2026`);
    Express run locally in IST read the non-ISO ones a day earlier. Rare
    forms V8 also accepts (e.g. `"1"` → 2000-12-31) now fall back to the
    default (today / 1970-01-01) instead.
  - **Excel export** is written by `openpyxl` (new Python dependency):
    same sheet name, rows, cell values and types, and column widths; the
    file's bytes and metadata differ from exceljs. (`exceljs` was removed
    with the other Node dependencies in step 8.)
  - Unchanged on purpose: dashboard and KPI error bodies have no `success`
    field; `Inventory.getTotalSummary`'s two queries still run on
    `/api/dashboard/stats` though their result was never used; an array
    `q` on `/api/dashboard/search` is a 500; a product named like an
    inherited JS property (`toString`, `constructor`, …) is left out of the
    commodity margins and costs NaN in the monthly estimate, as before.
    `financialService.getProductionSummary` was unused and was not ported.
  - Checked on the guarded fake database only (59 scenarios identical incl.
    CSV bytes and Excel cells); no real-database check in step 7.
- Step 8 (PDFs, market trends, Express removal):
  - **PDFs are produced by Python ports**, not by pdfmake/pdfkit
    (`app/pdf/`, drawn with `reportlab`, new dependency). Measured on 6
    invoice cases and 3 GST report cases (guarded fake database):
    - *Invoice / order invoice PDF:* same document definition, pages, text
      (font, size, colour, vertical position) and lines/boxes as pdfmake.
      **Difference:** the port does not apply kerning, so right-aligned and
      centred text (amounts, totals, headings) can sit up to 0.6 pt
      horizontally away from where pdfmake put it; left-aligned text is
      identical. Line breaking implements the Unicode rules the invoice text
      needs (spaces, hyphens/dashes, no break before `/ ) ] } ! ? , . : ;`),
      not all of UAX #14; very unusual text (other scripts, emoji, exotic
      punctuation) could wrap differently. The file bytes differ (producer,
      object layout, font subsetting).
    - *GST sales report PDF:* identical layout and text operators. The
      report's **existing defects are reproduced on purpose** (fixing them
      changes the PDF; candidates for a later change): `₹` is outside the
      standard fonts' encoding, so amounts show as `¹ 1192.40`; the invoice
      date is printed as a full JavaScript date string (`Mon Nov 02 2026
      00:00:00 GMT+0000 (Coordinated Universal Time)`) that wraps over
      several lines in its 45 pt column; each row starts below the Status
      cell of the previous row, so rows whose other cells wrap (long customer
      names, the date) overlap the next row.
  - **Market-trend feed:** one timer **per server process**. Several uvicorn
    workers (`--workers N`) would each run the feed (N updates a minute); run
    one worker, or `DISABLE_STARTUP_TASKS=true` on all but one. Not started on
    Vercel (as before: Express never started it there), so production prices
    move only when a long-running server is attached to the same database.
    The price UPDATE and history INSERT now run in one transaction per
    commodity.
  - `HEAD` is now answered for `/api/health` and static files (`OPTIONS` and
    `HEAD` on other API routes are still the Express-style 404).
  - Unchanged on purpose: market-trend 500 bodies carry the database message
    (`error`); `POST /api/market-trends/valuation/calculate` without a body
    is a 500 with the JS TypeError text; `limit` is read with `parseInt`
    (`abc` → `NaN` → database error 500). The three PDF routes and the GST
    report have the same messages and filenames as before.
  - **Node test suites removed** (`backend/tests`: `pdf`, `rbac`, `system`,
    `users`) with Express; they exercised the Express app. Equivalent checks
    are part of the final audit (below).
  - `backend/.env` stays the env file (read by FastAPI and the scripts); the
    admin and schema scripts are now `backend_py/scripts/create_admin.py`
    and `apply_schema.py` (not run against any database in step 8).
  - Fonts: Roboto (Apache-2.0) and the Adobe Helvetica AFM metrics are
    shipped in `backend_py/app/fonts/` (`NOTICE.md`).
- Write paths of the migrated modules (create/update/delete, settings and
  rates saves, sign-in and registration, invoice create/issue/cancel/delete,
  every order action) were not executed against staging (no data changes); they
  are part of the final audit on a fresh Neon branch.

### Phase 5 — pending checks for the final audit

Not run in Phase 5 (no comprehensive tests, no real database writes, no
deployment). To do on a fresh Neon branch and a Vercel preview:
1. Full functional run of every route (all roles), incl. write paths, against
   a fresh Neon branch; replaces the removed Node test suites.
2. Vercel preview: `/api/*` reaches `api/pyapi.py` (path seen by the ASGI
   app, case and trailing slash), bundle contains `backend_py/app/**` with
   the fonts, cold-start time with `reportlab`, PDF downloads (size and time
   limits), static pages and SPA fallback, security headers. Check the
   Vercel project settings — not looked at or changed. *(Phase 6 update:
   there is a Node build again, `buildCommand` `cd web && npm ci && npm run
   build`; the repository root has no `package.json`.)*
3. Invoice and GST PDFs opened in common viewers (Acrobat, Chrome, mobile)
   and printed; compare with the Express output on real invoices from the
   branch.
4. Long-running server (`start.bat` / Docker): startup database check,
   demo seeding refused in production, the 60 s feed updating
   `commodity_prices` and `commodity_price_history`, clean shutdown.
5. Docker image build and run (not built in step 8).
6. `create_admin.py` and `apply_schema.py` on an empty branch.
7. Licence review: Roboto (Apache-2.0) and the Adobe AFM files (pdfkit ships
   them without Adobe's separate licence note).
8. Step 1–4 real-database regression scripts and the open items above
   (Alembic stamp needs approval; staging test data cleanup, incl. orders
   138–148, stays for the final cleanup).

## Phase 4: PostgreSQL only

SQLite support is removed. The app needs `DATABASE_URL` (or `POSTGRES_URL`)
and stops at startup without it; there is no fallback to a local file.

- Removed: the SQLite driver path in `config/db.js`, the SQLite startup schema
  code (`ensureSchema()` in `server.js`, `config/sqliteSchema.js`, SQLite
  helpers in `config/runtime.js`), `database.sql`, `seed.js`,
  `reset_and_seed.js`, `init_settings.js`, `scripts/localOnlyGuard.js`,
  `tests/diagnose_login.js`, the one-time SQLite → PostgreSQL tools
  (`migrate_sqlite_to_pg.js`, `verify_data_parity.js`, `rollback_to_sqlite.md`)
  and the `better-sqlite3` dependency. They remain in git history.
- `reset_and_seed.js` (delete all data, then load sample data) was not ported:
  a "wipe the database" script next to a Neon connection string is too easy to
  run against the wrong branch. Use a fresh Neon branch for sample data.
- Demo accounts (`SEED_DEMO_USERS=true`, never in production) are now created
  in PostgreSQL at server start, so the test suites can run against a
  development branch.
- `db.isPostgresDriver()` still exists and always returns true, so older
  callers keep working.
- The `strftime()` compatibility functions stay in PostgreSQL (`schema.pg.sql`,
  migration 002) because existing monthly queries use them.
- The scripts in `migrations/` are unchanged; Phase 2's SQLite notes below are
  kept as history.

## Resolved in Phase 2 (PostgreSQL correctness: C3, H4, H7)

Verified on the `staging-phase0` Neon branch (PostgreSQL 18) and on local SQLite.

| Item | Was | Fix |
|---|---|---|
| `GET /api/dashboard/production-kpis` | 500: `function date(unknown, unknown) does not exist` | Date boundaries computed in JS (Asia/Kolkata) and passed as parameters. |
| `GET /api/reports/monthly-profit` and its Excel export | 500: missing `GROUP BY` | `GROUP BY product_type` added. On SQLite the old query silently returned one row, so the estimated production cost was also wrong there. |
| `GET /api/dashboard/search` | 500: `operator does not exist: numeric ~~ unknown` | Amount searched as text; all searches case-insensitive on both engines; `%`/`_` matched literally. |
| `GET /api/reports/daily-production/export/csv` | 500: `function substr(date, integer, integer) does not exist` | Portable date-range filter. |
| Money values on PostgreSQL | Returned as strings; order acceptance added them as text, so invoice totals dropped the tax (C3) | `pg` type parsers: NUMERIC/BIGINT → numbers, DATE → `YYYY-MM-DD`. Explicit `Number()` in `acceptBooking`. |
| Multi-step writes | No transactions; failures left half-written invoices; concurrent requests could create duplicate invoices, reuse invoice numbers or deduct stock twice (H7) | `db.withTransaction()` around order acceptance, shipping, booking creation, invoice create/update/delete and settings saves, with locks for invoice numbering and stock. |
| `strftime()` DDL on every cold start | `config/db.js` ran `CREATE OR REPLACE FUNCTION` at startup | Removed; the functions live in `schema.pg.sql` and `migrations/002_pg_compat_functions.sql`. |
| Money rounding | `Math.round((v + EPSILON) * 100) / 100` mis-rounded about a third of half-paisa values (9% of ₹105.50 → 9.49); order pricing used 18% rounded once while invoices used two 9% halves, so the two could differ by ₹0.01 | `utils/money.js` rounds and taxes in integer paise (verified against exact integer arithmetic for every amount up to ₹20,000 and millions of sampled tax bases). Orders and invoices share `gstBreakdown`. No existing open order on staging is affected. |
| Fresh SQLite database | Shipping failed: `no such column: stock_deducted` (the bookings rebuild in `server.js` dropped it) | Column re-added after the rebuild. |

## Phase 3 business rules (C4, C5, H3, H5, H6)

Needs `migrations/003_phase3_business_rules.sql` applied first.

**Migration 003 status** (still current; see the table at the top):
applied to the `staging-phase0` Neon branch only
(2026-12-06, as the branch owner, in one transaction). No existing row changed:
100 orders and 56 invoices before and after. `bookings_user_id_fkey` is now
ON DELETE RESTRICT. `invoice_sequences` was seeded from existing numbers
(INV202606 → 1, INV202609 → 7, INV202610 → 1, INV202612 → 37); the older
`INV2026-00xx` numbers don't match the pattern and are ignored. The staging app
role already had access to the new tables. **Not applied to production.** Apply
it there (after a Neon backup branch) before deploying the Phase 3 code.

**Historical discrepancy shows in the new figures:** gross billed (sum of stored
invoice totals) is ₹13,319.50 lower than net sales + GST on staging. The whole
gap comes from the 7 pre-Phase 2 invoices described below; the code reports the
stored totals as they are and does not correct them.

| Item | Was | Now |
|---|---|---|
| Revenue (H3) | Dashboard "revenue" was GST-inclusive invoice totals | Revenue = net sales (taxable value) of issued invoices — Pending, Paid or Overdue — excluding GST. Gross billed (incl. GST), GST output, collected and receivables are reported alongside. Profit = net sales − expenses. Draft and Cancelled invoices are excluded everywhere. |
| Order lifecycle (C5) | Any status could be set from any status; shipped orders could be rejected | Fixed path: Pending Payment → Pending Approval → Accepted → (Processing) → Shipped → Completed. Reject/cancel only before shipping; a paid order that is rejected or cancelled gets `refund_due = 1` and its invoice is cancelled. Out-of-order or stale changes return **409**. Repeating the current status is a no-op. A "payment not received" action (`POST /api/bookings/:id/reject-payment`) returns the order to Pending Payment. Every step is logged in `booking_events` (`GET /api/bookings/:id/events`). |
| Invoices (H5) | Issued invoices could be edited or deleted; a deleted number was issued again | Drafts (`DRAFT-…` number) stay editable and deletable. Issuing assigns the next `INVyyyymm-nnnn` number from `invoice_sequences` (never reused). Issued invoices are locked: only the payment status changes (`PATCH /api/invoices/:id/status`); otherwise cancel with a reason (`POST /api/invoices/:id/cancel`). The invoice of an active order is cancelled through the order. |
| GST (H5) | Every invoice was CGST + SGST; buyer GSTIN not collected | Orders collect legal name, GSTIN (format-checked, must match the state), billing address and state. IGST applies when the place of supply is not Madhya Pradesh (23); manual invoices use the GSTIN's state. Place of supply, HSN and unit are stored and printed. The GST sales PDF header now comes from the company settings (it showed a Delhi address and GSTIN). |
| Batches (C4) | Completed batches could have no outputs; status could go backwards | A Completed batch needs oil, carbon and steel outputs (0 allowed, not all 0). Status moves forward only. Implausible yields come back as warnings. Gas output can be entered. |
| Deleting users (H6) | Deleting a buyer deleted their orders (ON DELETE CASCADE) | Refused with 409 when the user has orders or verified payments; deactivate instead. The foreign key is now ON DELETE RESTRICT on PostgreSQL. |

`backend/scripts/order_state_report.sql` (read-only) lists existing rows that
break the new rules (for example paid orders that were rejected before
`refund_due` existed). Existing invoices and orders are not changed
automatically.

Behaviour changes for API callers: invoice requests with an invalid item now
get 400 before anything is written (previously 500 and a rollback); accepting
a rejected/cancelled order returns 409.

## Open: existing invoices with wrong totals (needs a business decision)

`backend/scripts/invoice_health_check.sql` (read-only) lists invoices whose
total is not taxable + CGST + SGST + IGST. On the staging copy of production
it finds **7 invoices** (`INV202609-0002` … `INV202610-0001`), all created by
order acceptance before Phase 2. Together they understate the amount due by
₹13,319.50; `INV202609-0003` is stored with a total of 0.00. The tax columns
themselves are correct. The Phase 2 code does not change these rows. Whether to
correct them, and how (credit/debit note or re-issue), is for the business and
its accountant; any correction should be a reviewed script run after taking a
Neon backup branch.

## Staging test data to clean up later (not removed yet)

Phase 2 and Phase 3 test runs left records on the `staging-phase0` branch only.
Identify them with read-only queries before any cleanup:

- **Phase 3 orders:** `bookings.id` 122–127 (`payment_reference LIKE 'P3T%'`,
  plus 124, a cancelled order with no payment reference). From now on the
  test script also sets `billing_name = 'P3TEST order'` on every order.
- **Order 128:** a `Pending Payment` order with no tag, created between the
  Phase 3 and Phase 2 runs (11:31:55 UTC). Check it before deleting.
- **Phase 3 invoices:** `customer_name LIKE 'P3TEST%'` (15 invoices,
  INV202612-0038 … 0054 range) and the invoices linked to orders 122–127.
- **Phase 3 batch:** `batch_number LIKE 'P3TEST-%'`.
- **Linked rows:** `sales.booking_id` and `booking_events.booking_id` for those
  orders (order 122 shipped, so it has one stock movement in `sales`).
- **Phase 2:** `payment_reference LIKE 'P2TEST%'`, `customer_name LIKE 'P2TEST%'`,
  `auth_attempts.email_hash = 'P2TXUNIT'` (already removed by its test).

The invoice counters are not rolled back by a cleanup; the numbers used by test
invoices simply stay used.

### Phase 5 step 6: accidental orders 138–148 (incident, 2026-12-06)

During step 6 development a parity harness meant to run the old Express
booking controller against an in-memory stub was started with a `config/db.js`
that forwarded to the real database (a leftover from the step 5 read-only run)
and **without** the read-only session setting. It wrote to `staging-phase0`
(endpoint `ep-proud-river-aeif02oi`) only; production was not touched.

- **Written (keep until the final cleanup, do not modify):** `bookings.id`
  138–148 and one `booking_events` row (`action = 'create'`) per order, all
  created 2026-12-06 16:25:29–16:25:51 UTC. 138 is `Carbon Black`, `Pending
  Approval` / `Pending Verification` (`payment_reference = 'UTR123456'`);
  139–148 are `Oil`, `Pending Payment` / `Pending`.
  All belong to user 28 except 148 (user 1). Identify them by id and that
  creation window.
- **Sequence:** the `bookings` id sequence advanced by 11 (next id ≥ 149);
  `order_ref`s `#BK-0138` … `#BK-0148` are used. Sequences are not rolled back
  by a cleanup.
- **Not written:** every other scenario targeted order 12, which does not exist
  on staging, and stopped at "Booking not found" or body validation. No
  invoices, invoice numbers, payments, `sales` (stock) or existing orders
  changed (checked read-only afterwards: max invoice id 137, max sales id 140).
- **Prevention:** stub harnesses now load an isolated fake `config/db.js`, and
  a target guard (invalid `DATABASE_URL`, `pg` connections refused in Node,
  SQLAlchemy engine replaced in Python) makes any real connection attempt fail
  before it reaches a database. Step 6 ran no checks against a real database.

## Phase 6: roles and rates (deliberate API changes)

These change the Phase 5 contract on purpose, at the owner's request:

- **Production Employee retired.** Sign-in answers 403 "This account type is no
  longer in use. Please contact an administrator."; an existing token gets 401
  with the same message. `POST/PUT /api/users` no longer accept the role (400).
  Existing rows are not changed; the Admin does plant work. The classic
  frontend (`users.html`, `biz-dashboard.js`) still lists the role and its
  dashboard; nobody can reach that dashboard any more. *(Phase 6: the
  classic pages are no longer served; they redirect to the new screens.)*
- **Accountant restricted** (financial read/write, operational read-only, no
  plant controls, no user administration). Now 403 for the Accountant:
  booking accept / reject / `PATCH status`; batch and production create and
  update; inventory and sales writes; `DELETE` of expenses, suppliers,
  customers and invoices; `/api/users`; `POST /api/rates`; settings writes.
  Still allowed: all orders and their events, payment verify / reject,
  invoices, expenses, suppliers and customers (create, edit, cancel invoices),
  reads of batches, inventory, sales, production KPIs and reports.
  The new screens hide what the Accountant can't do; the server answers 403
  regardless.
- **Rates.** `POST /api/rates` now validates (400 for a missing body, empty
  product, unknown new product, price ≤ 0, over ₹1,00,000 or not a number;
  Express stored anything) and writes `rate_history`. New
  `GET /api/rates/history`. Needs migration
  `backend/migrations/004_phase6_rate_history.sql` (additive) on staging, then
  production after a backup branch, **before** this code is deployed.
  *(Applied to staging 2026-12-07; not to production.)*
- **Market simulator off by default.** It runs only with
  `MARKET_SIMULATION=true`, so `commodity_prices` and the classic frontend's
  market-trends panel stay at their last values.
- Checked with the guarded fake-database harness (57 checks, no real database
  reachable) and in the new UI against the mock API.

## Phase 6: Zoho Invoice and the new frontend

- **Zoho Invoice** (`backend_py/app/zoho.py`, `zoho_sync.py`; off unless
  `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` and
  `ZOHO_ORG_ID` are set). When on: every issued invoice (create, Draft → issued
  by `PUT` or `PATCH /status`, order accept) is created in Zoho first, marked
  sent, and stored with **Zoho's invoice number** (the ERP counter
  `invoice_sequences` is not used); cancel voids it in Zoho first (502, no ERP
  change if Zoho refuses); Paid records a customer payment in Zoho after the
  ERP change; the PDF comes from Zoho (the ERP draws it if Zoho fails). Drafts
  stay in the ERP. Reports stay on the ERP's copy.
  New API behaviour: 502 `{success:false, message}` when Zoho refuses or is
  unreachable; new `POST /api/invoices/:id/zoho-sync` (Accountant) retries a
  payment or void that didn't reach Zoho (`zoho_status` `payment_pending` /
  `void_pending`, shown in the invoice screen). Invoice rows gain
  `zoho_invoice_id`, `zoho_contact_id`, `zoho_status`.
- Needs `backend/migrations/005_phase6_zoho.sql` (additive) applied **before**
  the keys are set on a deployment. *(Applied to staging 2026-12-07; not to
  production.)*
- **Not verified against a real Zoho account** (checked only with a fake Zoho
  in the guarded harness, 38 checks). Before switching it on in production,
  check on a Zoho test organisation: the CGST + SGST tax group and IGST taxes
  are found by percentage (`/settings/taxes` must list the group with
  `tax_type` `tax_group` or `is_tax_group`); the state codes sent as
  `place_of_supply` (`ZOHO_STATE` in `zoho.py`, e.g. MP, MH, UP); the PDF
  download; that Zoho's invoice-number prefix differs from the ERP's
  `INVyyyymm-nnnn` series (a clash fails with 500 and the Zoho invoice is
  voided); totals match (a difference over ₹1 is refused, smaller rounding
  differences are logged).
- A Paid invoice moved back to Pending/Overdue keeps its payment in Zoho
  (delete it there). An order cancelled after acceptance voids its invoice in
  Zoho after the ERP change; a failure is kept as `void_pending`.
- **New frontend served.** FastAPI, Docker and Vercel serve `web/dist`; the
  classic pages redirect to the new screens.

### Order screens in the new frontend (open points for the final audit)

Rebuilt with no API change (`web/src/components/dashboard/order-sheet.tsx`,
`place-order.tsx`; mapping in `web/README.md`). Checked only against the mock
API (one walk-through: place, pay, verify, accept, ship); **not checked against
the FastAPI app or the guarded fake database.**

- **Bank details** (fixed 2026-12-07): no longer hard-coded; see "Payment
  (bank) details" below.
- **Buyers can't cancel their own order** (no endpoint; same as before). They
  have to ask the plant; the Admin cancels it.
- **Refunds are a flag only.** A paid order rejected or cancelled gets
  `refund_due = 1` (shown as "Refund due"); there is no action or record for
  paying the refund back, as before.
- **Admin can submit payment for a buyer** (the server allows it); the sheet
  shows the payment form to the Admin too.
- **Notes** are now sent with a new order (the classic form never sent them;
  the API always accepted them).
- **Zoho:** accepting or rejecting an order goes through Zoho when it is
  connected; a Zoho refusal (502) shows as an error toast. Not exercised in
  the UI. The "Plant Weighbridge Counter" payment method is recorded in Zoho as
  a bank transfer (`zoho.payment_mode` only knows UPI, cash, cheque, card).
- `/api/bookings/all` and `/my` are loaded whole (no paging), as before.
- The order-history labels assume the event action names in `bookings.py`
  (`create`, `submit_payment`, `verify_payment`, `reject_payment`, `accept`,
  `process`, `ship`, `complete`, `reject`, `cancel`); others show
  "Moved to <status>".

### Release step 1: commit + staging migrations (2026-12-07)

- **Commit:** `5c50b15` on `phase-1-security` ("Phase 6: order lifecycle,
  Admin-set payment details, real documents in the mock"; 21 files). Not
  pushed. Earlier Phase 6 commits: `094638c`, `9cc4f71`, `5e86bd6`.
- **Migration review:** 004 (new `rate_history` table + index, seeded with one
  row per `live_rates` row) and 005 (four nullable `zoho_*` columns + a partial
  unique index) are additive and idempotent; no existing row is changed or
  dropped. The unique index is not built `CONCURRENTLY` (brief write lock on
  `invoices`; fine at this size).
- **Applied to staging only:** Neon project `super-mud-82811246`, branch
  `staging-phase0` (`br-lively-snow-aevtnuco`, non-default, child of
  production), database `neondb`, each migration in its own transaction via
  the Neon tools with the branch id given explicitly. **Production
  (`br-solitary-dust-aecmal5c`, the project default) was not touched.**
- **Before / after on staging:** `rate_history` absent → present, 3 rows (3
  live rates, none with a null `updated_at`); Zoho columns 0 → 4
  (`invoices.zoho_invoice_id`, `zoho_contact_id`, `zoho_status`,
  `customers.zoho_contact_id`), 0 invoices linked; indexes
  `idx_rate_history_product_time`, `idx_invoices_zoho_id` present. Unchanged:
  87 invoices, bookings 138–148 (11 rows), 66 `booking_events`.
- **Remaining before deploying:** no `BANK_*`/`UPI_ID` settings on staging (0
  rows), so buyers will see the "not set up" warning until the Admin saves
  them; the Phase 6 API has not run against staging yet (Vercel preview is the
  next step). *(Corrected in the 2026-12-07 review: production needs 001–005,
  not only 004 and 005; see the table at the top.)* No `alembic_version` was
  created.

### Payment (bank) details (2026-12-07)

The plant's beneficiary name, bank, account number, IFSC, branch and UPI ID
live in the `settings` table (no schema change, no migration) and are read by
one helper, `app/payment_details.py`, for both the invoice PDF and the buyer's
payment screen. **New API (additive, not in the old Express API):**
`GET /api/settings/payment-details` (any signed-in user; returns only those six
fields plus `bank_configured`, `upi_configured`, `missing`) and
`POST /api/settings/bank-details` (Admin only; validates IFSC, 9–18 digit
account number, UPI format; all four bank fields together or none). Admin edits
them in the new Settings screen (`/dashboard/settings`). Checked only against
the guarded fake database and the mock.

- **Nothing is configured yet:** staging has no bank/UPI settings (checked
  read-only 2026-12-07, 0 rows); production not checked; the schema seeds
  none. Until the Admin saves them, buyers see "bank details are
  not set up yet" and unpaid invoice PDFs say "Payment details not configured".
  The Admin must enter the real details after deploying.
- The old hard-coded values (HDFC / SBI, IFSC `HDFC0001234`, account
  50200088921822, `haritmangal@upi`) are gone from `web/`; the
  classic `frontend/` that still held them was removed on 2026-12-22.
- Deliberate PDF changes: an unpaid invoice with no bank details shows the
  "not configured" note instead of a bank box of dashes, and "Account Name" no
  longer falls back to the company name.
- Saving also updates the older alias keys (`BANK_ACCOUNT_NUMBER`,
  `BANK_IFSC_CODE`, `COMPANY_UPI`) where those rows exist, so a cleared value
  can't show through. Existing invoices and orders are untouched (details are
  read when the PDF is drawn, so old invoices print the current details).
- `POST /api/settings/bulk` refuses (400, nothing written) any batch that
  contains a payment-detail key, aliases included and in any letter case
  (`app/payment_details.SETTING_KEYS`), so the validated
  `POST /api/settings/bank-details` is the only way to change them. Other keys
  behave as before. No frontend uses `/bulk`. Checked on the guarded fake
  database only.
- No change history for these settings (only `updated_at` and a server log
  line naming the Admin). Consider an audit table if needed.

### Invoice and report documents (final validation, 2026-12-07)

- With Zoho connected, the invoice PDF is Zoho's own (its template and bank
  details); the server draws it only when Zoho is off or unreachable.
- `npm run dev:mock` now draws invoices, order invoices, the GST sales PDF and
  the monthly .xlsx with the server's real generators
  (`web/mock/render_document.py`, run with `backend_py/.venv`, database
  blocked). Without that virtualenv it falls back to placeholder files.

## Open: later phases

- Month filters on `invoices.invoice_date` (a timestamp) still use the database
  session's time zone (UTC on Neon), so an invoice created between 00:00 and
  05:30 IST on the 1st counts in the previous month. Batch, sale and expense
  dates are plain dates and are not affected. Invoices created by the app store
  the IST date only (midnight), so this affects only older rows with a time.
- Invoice numbers restart each month (`INVyyyymm-nnnn`), so they are unique
  overall. If the accountant wants one series per financial year, only
  `app/invoice_numbering.py` needs to change (the only implementation since
  Phase 5 step 6).
