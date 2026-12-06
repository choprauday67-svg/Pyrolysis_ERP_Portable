# Known issues

## Phase 5: FastAPI migration (in progress)

Plan, contract rules and known differences: `docs/FASTAPI_MIGRATION.md`.

- **Migrated:** `/api/customers` (step 1); `/api/suppliers`, `/api/expenses`,
  `/api/rates`, `/api/settings` (step 2); `/api/inventory`, `/api/sales`,
  `/api/batches` and `/api/production` (step 3); `/api/users`, `/api/auth/*`,
  `/api/login`, `/api/register`, `/api/me`, `POST /login`, `POST /register`
  (step 4); `/api/invoices` except `GET /api/invoices/:id/pdf` (step 5);
  `/api/bookings` except `GET /api/bookings/:id/invoice` (step 6);
  `/api/dashboard`, `/api/analytics`, `/api/reports` except
  `GET /api/reports/gst-sales/export/pdf` (step 7).
  Same URLs, status codes,
  messages and JSON; checked read-only against `staging-phase0` (steps 2–3:
  byte-identical to the removed Express controllers for every GET and every
  error case; batch warnings and completion rules identical to the JS
  functions on all stored batches).
  Everything else is still Express.
- **Running locally now needs two processes:** Express and the FastAPI
  service (`backend_py`). Without FastAPI the migrated routes return 502
  `API service unavailable` (the dashboard then shows no settings, rates or
  expenses), and the `rbac`/`system` test suites fail on those checks.
- **Vercel:** `vercel.json` sends the migrated prefixes to the Python
  function `api/pyapi.py`. **Not verified on Vercel yet**; deploy a preview
  and check them before production.
- **Both services must share `JWT_SECRET`.** FastAPI refuses to start without
  a strong one (Express in development would invent a random one, and its
  tokens would then fail in FastAPI).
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
  - `/api/rates` 500 bodies have no `success` field; `POST /api/rates`
    accepts any `product_type`/`unit_price` without validation.
  - `POST /api/settings/bulk` accepts any key.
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
  - **Sign-in, registration and every user change now need FastAPI**: with
    it down nobody can sign in (502). Existing tokens keep working on the
    Node routes, which still verify them.
  - FastAPI issues all tokens; both services must keep the same
    `JWT_SECRET` and `JWT_EXPIRES_IN`.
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
  - **The invoice PDF stays in Express** (pdfmake) until the reports step;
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
  - On Vercel the rewrite for the PDF is case-sensitive; Express matched
    `/api/Invoices/1/PDF` too. The frontend uses lower case.
- Step 6 (bookings / orders):
  - **The order invoice PDF `GET /api/bookings/:id/invoice` stays in
    Express** with the invoice PDF; every other order route is FastAPI.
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
  - **Express now serves only the three PDF downloads** (invoice, order
    invoice, GST sales report) **and `/api/market-trends`**; everything else
    needs FastAPI.
  - **Stock reconciled:** `services/inventoryService.js` was deleted;
    `app/stock.py` is the only stock calculation (dashboard and order
    shipping). It was verified identical to the Node version in steps 6
    and 7. Likewise `services/financialService.js` → `app/finance.py` only.
    `utils/money.js` had no Node user left and was removed (`app/money.py`
    is the only money implementation).
  - **Remaining small duplicates until step 8:** the GST sales list query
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
    file's bytes and metadata differ from exceljs. The Node `exceljs`
    dependency is now unused (left in `package.json` until step 8).
  - Unchanged on purpose: dashboard and KPI error bodies have no `success`
    field; `Inventory.getTotalSummary`'s two queries still run on
    `/api/dashboard/stats` though their result was never used; an array
    `q` on `/api/dashboard/search` is a 500; a product named like an
    inherited JS property (`toString`, `constructor`, …) is left out of the
    commodity margins and costs NaN in the monthly estimate, as before.
    `financialService.getProductionSummary` was unused and was not ported.
  - Checked on the guarded fake database only (59 scenarios identical incl.
    CSV bytes and Excel cells); no real-database check in step 7.
- Write paths of the migrated modules (create/update/delete, settings and
  rates saves, sign-in and registration, invoice create/issue/cancel/delete,
  every order action) were not executed against staging (no data changes); they
  are part of the final audit on a fresh Neon branch.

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

**Migration 003 status:** applied to the `staging-phase0` Neon branch only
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
