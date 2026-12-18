# Phase 5: Express → FastAPI migration plan

Status: **complete (step 8).** Express, `api/index.js`, the proxy and every
Node dependency are gone; FastAPI (`backend_py/`) is the whole backend and
also serves the frontend locally. Migrated: `customers` (step 1); `suppliers`,
`expenses`, `rates`, `settings` (step 2); `inventory`, `sales`, `batches`
(also mounted as `production`) (step 3); `users` and `auth` — sign-in,
registration and `me` on `/api/auth/*`, `/api/login`, `/api/register`,
`/api/me` and the bare `POST /login`, `POST /register` (step 4); `invoices`
except the PDF download `GET /api/invoices/:id/pdf`, which stays in Express
(pdfmake) until the reports step (step 5); `bookings` (orders) except the
order invoice PDF `GET /api/bookings/:id/invoice`, which also stays in Express
(step 6); `dashboard`, `analytics` and `reports` except the GST sales PDF
`GET /api/reports/gst-sales/export/pdf` (step 7); the three PDF downloads,
`/api/market-trends` with its 60 s price feed, `/api/health`, startup checks,
demo seeding, static/SPA serving and the admin/schema scripts (step 8).
Pending checks for the final audit are listed in `KNOWN_ISSUES.md`
("Phase 5 — pending checks for the final audit").

## Goal and rules

Move the API from Express to FastAPI (Pydantic v2, SQLAlchemy 2, Alembic) one
module at a time, against the same Neon PostgreSQL database, without the
frontend noticing.

- **Contracts stay identical:** URL, method, status codes, JSON shape and
  messages, including the error messages the frontend shows.
- **Exactly one implementation per route.** When a module moves, its Express
  router is removed in the same commit and Express forwards the prefix to
  FastAPI. There is never an Express and a FastAPI handler for the same path.
- **No schema change** without a written reason and approval. FastAPI uses the
  existing tables as they are; Alembic only gets an empty baseline (see below).
- Phase 1–4 rules are ported, not re-invented: auth/RBAC, input guard, body
  limit, security headers, transactions and advisory locks, integer-paise
  money, GST, invoice numbering, order and batch workflows.
- Production and staging data are never modified by migration work.
- **Phase 6 exceptions (deliberate, owner-requested):** the Production
  Employee role is retired, the Accountant is restricted, `POST /api/rates`
  validates and keeps a history (`GET /api/rates/history`, migration 004) and
  the market simulator is off unless `MARKET_SIMULATION=true`. The exact
  status-code changes are listed in `docs/KNOWN_ISSUES.md` ("Phase 6: roles and
  rates"); everything else keeps the Express contract.

## Former Express architecture (inventory, for reference)

`server.js` → `routes/*` → `controllers/*` → `models/*` → `config/db.js`, with
shared logic in `services/` and `utils/`. Cross-cutting middleware:
`securityHeaders`, optional CORS (`CORS_ORIGINS`), JSON/urlencoded body parser
(`BODY_LIMIT`, default 100 kb), `inputGuard`, `protect`/`authorize`/`admin`,
and a global error handler (400 malformed JSON, 413 too large, 500 generic).

| Prefix | Router | Size / risk | Depends on |
|---|---|---|---|
| `/api/customers` | customerRoutes | small, plain CRUD | — |
| `/api/suppliers` | supplierRoutes | small CRUD | — |
| `/api/expenses` | expenseRoutes | small CRUD | dateRange |
| `/api/rates` | ratesRoutes | small | live_rates |
| `/api/settings` | settingsRoutes | small, transaction | settings |
| `/api/market-trends` | commodityTrendRoutes | small + background timer | marketTrendService |
| `/api/inventory` | inventoryRoutes | medium | inventory movements, `stock` lock |
| `/api/sales` | salesRoutes | medium | inventory, money |
| `/api/production`, `/api/batches` | batchRoutes (two mounts) | medium | batch rules (C4) |
| `/api/users` | userRoutes | medium | bcrypt, token_version, H6 delete rule |
| `/api/auth`, `/api`, `/login`, `/register` | authRoutes (four mounts) | high (sign-in) | bcrypt, authThrottle, JWT issue |
| `/api/invoices` | invoiceRoutes | high (483 lines) | money, gst, invoiceNumbering, PDF |
| `/api/bookings` | bookingRoutes | highest (825 lines) | order state machine, invoices, stock |
| `/api/dashboard`, `/api/analytics`, `/api/reports` | read-mostly | medium/high | financialService, PDF/Excel exports |

## Migration order

1. **customers** — done in step 1 (smallest, no shared logic, proves the
   whole path: auth, RBAC, guard, proxy, serialisation).
2. **done (step 2):** suppliers, expenses, rates, settings. Their read
   helpers `Settings.getAll/get` and `Rates.getRate` stay in Node for the
   modules that still use them; the write methods moved. market-trends is
   left for later: its 60 s timer runs inside the Node server, and the timer
   and the routes should move together.
3. **done (step 3):** inventory, sales, batches/production, including the
   Phase 3 batch rules. The stock calculation (`services/inventoryService.js`)
   and `Sales.create` stay in Node: order shipping uses them inside its
   `stock`-locked transaction and moves with bookings (step 6; done). The
   `/api/inventory` and `/api/sales` handlers never took the `stock` lock in
   Express either, so nothing changes there.
4. **done (step 4):** users, then auth. `app/security.py` (bcrypt cost 10,
   `$2b$`, input cut to the first 72 UTF-8 bytes exactly as bcryptjs does;
   HS256 tokens with the same claims and order `id, role, tv, iat, exp` and
   the same `JWT_EXPIRES_IN` parsing as `jsonwebtoken`/`ms`),
   `app/throttle.py` (`auth_attempts`, same keys, windows and limits),
   `app/validation.py` (port of `utils/validation.js`). Hashes and tokens
   verified in both directions between the services. Node keeps
   `middleware/auth.js`, `config/jwt.js`, `utils/validation.js` (bookings,
   invoices, `create_admin`) and `bcryptjs` (`create_admin`, demo seeding).
5. **done (step 5):** invoices. `app/money.py` (port of `utils/money.js`
   with JavaScript double arithmetic, `toPrecision(15)` clean-up and
   `Math.round`, so every amount is identical — not a Decimal rewrite, which
   would round differently), `app/gst.py`, `app/invoice_numbering.py` (same
   `invoice_sequences` counter and the same `invoice_number` advisory lock,
   so FastAPI and the Node bookings code serialise against each other), and
   `app/routers/invoices.py` with the Draft → issued → Cancelled rules,
   compare-and-set 409s and the same transaction boundaries. The PDF route
   stays in Express (`EXPRESS_ONLY` in the proxy, a `vercel.json` rewrite to
   `api/index.js` ahead of the invoice rewrites). Node keeps
   `invoiceModel` `getById/create/cancel/getSalesGstSummary`,
   `invoiceItemModel` `getByInvoiceId/create`, `invoiceNumbering.js`,
   `utils/money.js` and `utils/gst.js` for bookings, reports and the PDF.
6. **done (step 6):** bookings (orders). `app/routers/bookings.py` ports the
   whole order workflow with the same SQL: create (server-side rate, billing
   and place-of-supply checks, integer-paise GST), payment submit / verify /
   reject, accept (invoice + item + link + event in one transaction under the
   `invoice_number` lock, idempotent when already invoiced), reject, and
   `PATCH /status` with the `STATUS_RULES` forward moves, cancellation with
   `refund_due` and invoice cancellation, and shipping (stock check, stock
   deduction via `sales` and `stock_deducted` in one transaction under the
   `stock` lock). Every change is a compare-and-set (`_transition` /
   `_mark_shipped`, 409 with the current status) logged in `booking_events`.
   `app/stock.py` is the port of `getCurrentStock`; `app/intl.py` reproduces
   `toLocaleString('en-IN')` for the stock messages. Order-created invoices use
   the shared helpers in `app/routers/invoices.py` (`create_invoice_row`,
   `create_item_row`, `cancel_invoice_row`), so there is one invoice insert.
   **Invoice numbering now exists only in Python** (`services/invoiceNumbering.js`
   and `models/ratesModel.js` were deleted). The order invoice PDF stays in
   Express (`EXPRESS_ONLY` regex `/api/bookings/:id/invoice`, `vercel.json`
   rewrite to `api/index.js` ahead of the bookings rewrites); Node keeps only
   what it needs: `bookingModel.getById/getByInvoiceId`, `invoiceModel.getById/
   getSalesGstSummary`, `invoiceItemModel.getByInvoiceId`,
   `salesModel.getBuyerInsights`. **Temporary duplicate:** the stock
   calculation exists in both `services/inventoryService.js` (dashboard) and
   `app/stock.py` (shipping) until the dashboard moves in step 7; keep the two
   identical (same queries, same JS arithmetic) or change both.
7. **done (step 7):** dashboard, analytics, reports. `app/finance.py` is the
   port of `services/financialService.js` (snapshot, monthly snapshot,
   estimated production cost, commodity margins, revenue reconciliation) and
   `app/stock.py` is now the only stock calculation: `services/
   financialService.js` and `services/inventoryService.js` were deleted with
   `dashboardController`, `analyticsController`, `batchModel`, `inventoryModel`
   and `salesModel`, so the dashboard, analytics, reports and order shipping
   all use one implementation of each (`utils/money.js`, left without a Node
   user, was removed too). Routers: `app/routers/dashboard.py`
   (`/stats`, `/production-kpis`, `/search`), `analytics.py` (`/profit`),
   `reports.py` (daily production + CSV, monthly profit + Excel, product
   revenue, expenses, GST sales). Business-local dates (`app/dates.py`:
   `add_days`, `month_range`, `current_month_local`, `parse_date_input`) as
   before; query strings read like Express 5's simple parser (repeated key →
   array). The Excel export uses `openpyxl` (new dependency) and writes the
   same sheet, cells, cell types and column widths as exceljs; the CSV is
   byte-identical. **The GST sales PDF stays in Express** (pdfkit) with the
   other PDFs: `EXPRESS_ONLY` regex and a `vercel.json` rewrite ahead of the
   report rewrites; Node keeps `reportController.exportGstSalesPdf`,
   `invoiceModel.getSalesGstSummary` (same SQL as `reports.sales_gst_summary`)
   and `settingsModel.getAll` for it. The dashboard reads the market-trend
   summary (`commodity_prices`) itself; the market-trends routes and timer
   stay in Express until step 8.
8. **done (step 8): Express removed.**
   - **PDFs.** `app/pdf/engine.py` is a port of the parts of pdfmake 0.3.11
     the invoice uses (document context, page writer with unbreakable
     blocks and repeated header rows, table processor, text inlines and line
     breaking, star widths), drawn with `reportlab` (new dependency) with the
     same Roboto files pdfmake embedded (`app/fonts/`, see `NOTICE.md`).
     `app/pdf/invoice.py` is the exact port of `services/invoicePdfService.js`
     (formatting, totals reconciliation, amount in words, box layout).
     `app/pdf/gst_report.py` is a port of the pdfkit 0.18 subset the GST
     sales report uses (Helvetica AFM metrics and kerning, line wrapper,
     WinAnsi text encoding, automatic page continuation) and of
     `reportController.exportGstSalesPdf`, quirks included (see
     `KNOWN_ISSUES.md`). *(Superseded 2026-12-18: the GST report was
     rewritten on reportlab platypus with Roboto, and no longer reproduces
     the Express layout; see `KNOWN_ISSUES.md`.)* Routes: `GET /api/invoices/{id}/pdf` (Accountant),
     `GET /api/bookings/{id}/invoice` (Admin, Accountant or the ordering
     buyer), `GET /api/reports/gst-sales/export/pdf` (Accountant), with the
     same status codes, messages and `Content-Disposition` filenames.
   - **Market trends.** `app/market.py` (model reads, summary, valuation,
     price update and history cleanup, and `MarketTrendService`: the same
     simulated feed, ranges, momentum and 1 % cleanup chance) and
     `app/routers/market_trends.py` (`/commodities`, `/summary`,
     `/{commodity}/price`, `/{commodity}/history`, `/histories/all`,
     `POST /valuation/calculate`). The dashboard now imports the summary from
     `app/market.py` (one implementation).
   - **60-second refresh.** The FastAPI lifespan (`app/main.py`) runs the
     Express startup sequence on a long-running server: database check
     (`SELECT 1`; failure stops startup, as `process.exit(1)` did), demo users
     only with `SEED_DEMO_USERS=true` outside production (`app/runtime.py`),
     then the feed: one cycle immediately and one every 60 s, each started
     without waiting for the previous one (`setInterval` semantics), in a
     worker thread so requests are never blocked; stopped on shutdown. Not
     started on Vercel (`VERCEL` set — Express never started it there either,
     because `server.js` was not the entry point) or with
     `DISABLE_STARTUP_TASKS=true`. The price update now runs in one
     transaction per commodity (Node ran the UPDATE and the history INSERT as
     separate statements); same statements and parameters.
   - **Static frontend.** `app/frontend.py` (registered last): files from
     `frontend/` with `Cache-Control: public, max-age=0`, directory redirects,
     `/marketTrends.js` as JavaScript, 404 for missing `/assets/*` and unknown
     `/api/*`, SPA fallback to `index.html`; dotfiles and path traversal
     refused. `/api/health` answers as before. On Vercel the static files are
     still served by Vercel (`vercel.json`).
   - **Scripts.** `backend_py/scripts/create_admin.py` and `apply_schema.py`
     replace `backend/scripts/create_admin.js` and `backend/apply_schema_pg.js`
     (same validation, SQL and output; nothing printed from the connection
     string).
   - **Removed:** `backend/server.js`, `api/index.js`, `backend/{config,
     controllers,middleware,models,routes,services,templates,tests,utils}`,
     both `package.json`/`package-lock.json` (Express, pdfmake, pdfkit,
     exceljs, pg, bcryptjs, jsonwebtoken, cors, dotenv, nodemon),
     `backend_py/Dockerfile` (merged into the root `Dockerfile`). Kept in
     `backend/`: `schema.pg.sql`, `migrations/`, `scripts/*.sql`,
     `.env.example` (still the env file location, `backend/.env`).

Each step was one commit: port the module, delete the Express router, add
the prefix to the forward list, essential checks.

## Topology

**Now (after step 8):**

```
browser ──/api/*────────▶ FastAPI (uvicorn :5000 locally / Docker;
                                   Vercel function api/pyapi.py)
        ──/*.html, /assets──▶ FastAPI static (locally) / Vercel static
```

- `vercel.json` rewrites every `/api/(.*)` to `api/pyapi.py`; the frontend
  rewrites are unchanged (bare `/api` stays the SPA page, as before).
  `functions."api/pyapi.py".includeFiles` bundles `backend_py/app/**`, which
  now includes the fonts. Python dependencies come from the root
  `requirements.txt`. **Not yet verified on Vercel** (see pending checks).
- Docker: one image (`Dockerfile`) with `backend_py/app` and `frontend/`,
  uvicorn on port 5000; `docker-compose.yml` has one service.
- `start.bat` starts uvicorn on port 5000 from `backend_py/.venv`.

**During steps 1–7 (strangler pattern, historical):**

```
browser ──/api/customers──▶ (local) Express proxy ──▶ FastAPI :8000
        ──/api/other────▶ Express (unchanged)
        ──/*.html──────▶ Express static / Vercel static
```

- **Local / Docker:** Express stays the only public entry point. `middleware/
  fastapiProxy.js` forwards the migrated prefixes (list in
  `FASTAPI_PREFIXES`) to `FASTAPI_URL` (default `http://127.0.0.1:8000`) as
  raw streams, before the body parsers. If FastAPI is down the proxy answers
  `502 {"success":false,"message":"API service unavailable"}`.
  Besides the prefixes it forwards the single paths `/api/login`,
  `/api/register`, `/api/me` (any method) and bare `/login`, `/register`
  (POST only — `GET /login` stays the frontend page), case-insensitive and
  ignoring a trailing slash, as Express matched them. It sets
  `X-Forwarded-For` to Express's `req.ip` (`trust proxy` = 1), so per-IP
  sign-in throttling counts the same address as before. On Vercel the bare
  `/login` and `/register` are not rewritten (they were frontend pages there
  already). Paths in `EXPRESS_ONLY` (now only `GET /api/invoices/:id/pdf`)
  stay in Express although their prefix is migrated.
- **Vercel:** `vercel.json` rewrites the migrated prefixes to the Python
  function `api/pyapi.py` (placed before the catch-all `/api/(.*)` rule).
  Python dependencies come from the root `requirements.txt`. **Not yet
  verified on Vercel — check a preview deployment before production** (path
  passed to the ASGI app, bundle includes `backend_py/`, cold-start time).
- Both services read the same `DATABASE_URL` and **must share `JWT_SECRET`**.
  FastAPI always requires a strong `JWT_SECRET` (no random dev fallback, since
  a per-process secret could never match Node's); it reads `backend/.env`.

### Rollback

Revert the step's commit (step 8 re-adds Express, the proxy, `api/index.js`
and the `vercel.json` rewrites, and the Node packages via the restored
lock files). No data or schema changes are involved, so rollback is
code-only.

## Contract parity rules (FastAPI side)

| Concern | Express behaviour | FastAPI implementation |
|---|---|---|
| Auth header | `Bearer <jwt>`, HS256 | `app/auth.py` (PyJWT, HS256 only; `aud`/`iat` not checked, as jsonwebtoken) |
| 401/503 messages | "Not authorized, no token", "Invalid or expired token", "Account no longer exists", "Account is deactivated. Please contact an administrator.", "Session expired. Please sign in again.", 503 "Authentication service unavailable" | identical; user reloaded from DB each request; role from DB; `tv` vs `token_version` |
| RBAC | `authorize(...)`, Admin always passes; `admin` | `require_roles(...)`, `require_admin` with identical 403 messages |
| Role names | `normalizeRole` | same mapping |
| Body parsing | JSON (strict: object/array), urlencoded, limit 100 kb | ASGI middleware: same limit (`BODY_LIMIT`), 413 "Request is too large", 400 "Malformed JSON payload"; empty JSON body → `{}`; no body → `undefined` (None) |
| inputGuard | `<`/`>`, >5000 chars, depth > 6; passwords exempt | same function and messages |
| Headers | nosniff, DENY, referrer, permissions, COOP, CSP report-only, HSTS on https, `Cache-Control: no-store` on `/api/` | same middleware; no `server` header |
| Unknown route / method | Express 404 HTML "Cannot METHOD /path" | same 404 (no 405s, no `{"detail":…}` bodies) |
| Validation errors | handler-specific `{success:false,message}` | handlers validate manually with the same messages; FastAPI's automatic 422 is never exposed |
| Unhandled error | 500 `{success:false,message:"Internal Server Error"}` | same |
| Trailing slash, case | Express routes are case-insensitive and ignore a trailing slash | the prefix is normalised before routing |
| JSON values | `pg` parsers: NUMERIC/BIGINT → number, DATE → `"YYYY-MM-DD"`, TIMESTAMPTZ → JS Date JSON (`"2026-12-06T10:48:20.981Z"`, UTC, milliseconds) | `app/jsonutil.py` encoder does the same (Decimal → float, ms truncated like JS `Date`) |
| SQL params | `?` → `$n`; a path id is sent as text and cast by PostgreSQL (so `/abc` is a DB error → the handler's 500) | path ids are bound as text cast to integer, so the same ids succeed or fail. (Binding a Python `str` as-is makes SQLAlchemy add `::VARCHAR`, which PostgreSQL rejects against an integer column — caught by the Phase 5 checks.) |

Known differences, kept on purpose (all edge cases the frontend never hits):
- `OPTIONS` without `CORS_ORIGINS` and `HEAD` requests on API routes:
  Express answered them automatically; FastAPI returns its Express-style 404.
  (`HEAD` is answered for `/api/health` and the static frontend.)
- PDFs are produced by Python ports of pdfmake and pdfkit, not by those
  libraries; see `KNOWN_ISSUES.md` for the measured differences.
- No `ETag` header (Express adds one to JSON; API responses are `no-store`,
  so browsers never revalidate them).
- urlencoded bodies are parsed flat (no `a[b]=` nesting); a JSON array sent
  for a text column is stored as JSON text, not as a PostgreSQL array literal.
- Timestamps without time zone would be serialised as UTC (Express used the
  process time zone, UTC on Vercel). No migrated table has one.

## Database access

- **Porting SQL:** `app/sqlcompat.py` `execute(conn, sql, params)` behaves
  like Node's `db.execute`: the SQL is copied unchanged with its `?`
  placeholders, and parameters are sent as untyped text exactly as node-pg
  sends them (`String(value)`, JSON for objects, NULL for null/undefined), so
  PostgreSQL casts and fails the same way. JS semantics needed by ported
  validation (`Number()`, `String()`, `toString()`, `trim()`, truthiness)
  are in `app/jsonutil.py`.

- SQLAlchemy 2 Core over psycopg 3 (`app/db.py`). The URL comes from
  `DATABASE_URL`/`POSTGRES_URL` (`postgres://` → `postgresql+psycopg://`);
  SSL is required except for localhost. Pool size `PG_MAX_POOL`; `NullPool` on
  Vercel (one connection per invocation, like a serverless pg client).
- Tables are declared explicitly in `app/tables.py` (no reflection at
  startup, no `create_all`).
- **Transactions:** `with transaction() as conn:` commits on success, rolls
  back on exception. `advisory_lock(conn, name)` runs
  `pg_advisory_xact_lock(hashtext(name))` — the same keys Node used
  (`'invoice_number'`, `'stock'`), so workers and serverless instances
  serialise against each other.
- **Money / GST** (ported with invoices/bookings): Python `Decimal` in integer
  paise with ROUND_HALF_UP on absolute values, matching `utils/money.js`;
  `gstBreakdown`, state codes, GSTIN regex and company state from
  `COMPANY_GST` exactly as `utils/gst.js`. Each port gets a parity check
  against the JS function on a grid of amounts before its module switches.
- **Invoice numbering:** `invoice_sequences` + `invoice_number` lock inside the
  insert transaction, as `services/invoiceNumbering.js`.

## Alembic

`backend_py/alembic/` contains one **empty baseline revision**
(`0001_baseline`) that stands for the current schema (`backend/schema.pg.sql`
plus `backend/migrations/001–003`). `target_metadata` is `None`, so
autogenerate can never propose dropping tables FastAPI doesn't declare.

**Not stamped anywhere.** `alembic stamp` creates an `alembic_version` table,
which is a schema change and needs approval. Until then the numbered SQL
scripts in `backend/migrations/` remain the source of truth; after approval,
new schema changes become Alembic revisions (and keep a reviewed SQL copy).

## Checks per module (essential only)

From step 2 on, parity is checked against the **previous Express code
itself**: the removed controllers are loaded from the parent commit (`git
show`) and run with fake `req`/`res`; their output must equal FastAPI's byte
for byte, for every GET and every error case that stops before SQL writes.

1. App imports and starts; routes registered once (no Express router left for
   the prefix).
2. Read-only parity: GET responses from FastAPI compared with the Express
   model output for the same database (field names, types, order of rows).
3. 401 (no/invalid token), 403 (wrong role), 400 (validation, input guard),
   404, against FastAPI directly and through the Express proxy.
4. Writes are **not** exercised against staging (no data changes); write paths
   are checked only for validation responses that fail before SQL. From step
   4 on, write paths are also compared on a **stub database**: the old
   controllers and the FastAPI routers run the same scripted scenarios (DB
   answers, errors such as `23503`, `Math.random`/`random.random` fixed) and
   must produce the same responses, headers and the same SQL with the same
   parameters (timestamps compared as offsets, bcrypt hashes verified rather
   than compared, tokens decoded). From step 5 on the stub also logs
   transaction boundaries (BEGIN/COMMIT/ROLLBACK) and advisory locks, and
   real-database checks run with `PGOPTIONS="-c
   default_transaction_read_only=on"` for both services, so an unexpected
   write fails instead of changing staging. The full
   functional test run happens in the final audit, against a fresh Neon branch.
5. **Stub harness isolation (from step 6, after the incident in
   `KNOWN_ISSUES.md`):** a stub harness must never be able to reach a real
   database. Its `config/db.js` is the in-memory stub (checked for the
   `global.__STUB` marker before anything loads), and a target guard runs
   first: `DATABASE_URL` is replaced by an unroutable `blocked` URL and the
   `PG*` variables removed, requiring the real `backend/config/db.js` or
   `dotenv` throws, and `pg` `Client/Pool.connect/query` throw (Node);
   `sqlalchemy.create_engine` and `app.db.get_engine` are replaced by functions
   that raise, and `connection()`/`transaction()` are asserted to fail before
   any scenario runs (Python). Real-database checks are separate scripts that
   always set the read-only `PGOPTIONS`; never reuse a real-DB harness folder
   for a stub run.

Step 6 checks: stub parity of the old `bookingController` (with the old
`bookingModel`, `invoiceModel`, `invoiceItemModel`, `salesModel`,
`ratesModel`, `settingsModel`, `invoiceNumbering`, `inventoryService` from
the parent commit) against `app/routers/bookings.py`: 113/113 scenarios
identical in status, body, SQL, parameters, advisory locks and
BEGIN/COMMIT/ROLLBACK (create and its validation, payment submit/verify/reject,
accept incl. idempotent, race and failed-insert rollback, reject, every status
move incl. cancel with refund, ship with insufficient/exact stock, double ship
and races, stale 409s, access 403s). Invoice stub parity rerun on the shared
helpers: 69/70 as in step 5. Proxy routing (offline, dead target): all booking
routes forwarded, `/api/bookings/:id/invoice` and `/api/invoices/:id/pdf` stay
in Express; Express loads with only the PDF booking route. **No check in step 6
used a real database** (including the step 1–4 regression scripts, which do).

Step 7 checks (guarded fake database only; no real database was used): stub
parity of the old `dashboardController`, `analyticsController` and
`reportController` (with the old `financialService`, `inventoryService` and
models from the parent commit) against the new routers: 59/59 scenarios
identical in status, JSON body, SQL and parameters, and for the exports in
Content-Type, Content-Disposition, CSV bytes and Excel content (sheet, every
cell value and type, column widths). Scenarios cover full and empty
databases, losses, NaN/null values, inherited-property product names
(`toString`), numeric product names (JS key order), repeated query keys,
invalid months, ISO and legacy date filters, market-trend failure fallback
and database errors. The Node side ran with `TZ=UTC` and the `en-US` default
locale, as on Vercel. The trimmed Express GST PDF was rendered on the fake
database (valid `%PDF`, same filename and query parameters); proxy routing
checked offline.

Step 8 checks (guarded fake database only; no real database was used; the
Node side ran from copies of the removed files in a scratch folder with the
stub `config/db.js` and the target guard):
- **Invoice PDF** (6 cases: intra-state pending bank, inter-state paid, cash
  without settings, UPI fallback, nothing configured, 48 items over 3 pages):
  the Python document definition equals pdfmake's input from the old service
  in every case; rendered with PyMuPDF, page counts, every text span
  (text, font, size, colour, y) and every line/rectangle are the same; a few
  right-aligned or centred spans sit up to 0.6 pt apart horizontally
  (pdfmake applies kerning, the port does not).
- **GST sales PDF** (basic, empty/default range, 69 rows over 4 pages with an
  invalid `from`): identical pages, span positions to 0.01 pt, drawings, and
  the text operators byte for byte (`TJ` arrays with kerning); database error
  → the same 500 JSON.
- **Market trends:** 28/28 route scenarios identical to the old controller
  and model (status, JSON, SQL, parameters), incl. `parseInt` limits (`abc`,
  `7.9x`, repeated key), string/NULL prices, valuation fallbacks, missing body
  and database errors. One feed cycle with a fixed random sequence (normal
  move, legacy-price reset, missing commodity, cleanup): same 21 statements
  and parameters, same momentum state.
- **PDF routes:** 18 status/header checks (found, missing invoice or booking,
  no items, buyer's own vs another buyer's order, roles, linked-booking and
  settings read failures, GST settings failure → 500).
- **App:** `/api/health` GET/HEAD, `/`, `/api` (SPA), `/marketTrends.js`
  (JavaScript), unknown `/api/*` and `/assets/*` → 404, SPA fallback, security
  headers on all of them; `create_admin.py` validation, insert and promote
  paths on the stub.

## Running locally

```
cd backend_py
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python -m uvicorn app.main:app --port 5000 --no-server-header
```

(or `start.bat`), then open http://localhost:5000. Reads `backend/.env`.
