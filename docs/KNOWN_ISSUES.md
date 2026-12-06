# Known issues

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

## Open: later phases

- Month filters on `invoices.invoice_date` (a timestamp) still use the database
  session's time zone (UTC on Neon), so an invoice created between 00:00 and
  05:30 IST on the 1st counts in the previous month. Batch, sale and expense
  dates are plain dates and are not affected. To be handled with the invoice
  date/numbering work (H5).
- Invoice numbers are still "last number + 1" (now serialised by a lock, so no
  duplicates); the per-financial-year sequence table is part of H5.
