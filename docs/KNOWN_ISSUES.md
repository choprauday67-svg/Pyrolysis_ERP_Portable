# Known issues

## Scheduled for Phase 2 (Postgres correctness, audit item H4)

Found while verifying Phase 1 against the `staging-phase0` Neon branch
(PostgreSQL 18). Both are pre-existing: the files involved are identical to
production commit `3372d35`, so these endpoints most likely fail in
production today as well. Phase 1 did not change them.

| Endpoint | Error on PostgreSQL | Cause |
|---|---|---|
| `GET /api/dashboard/production-kpis` | `function date(unknown, unknown) does not exist` | `dashboardController.getProductionKPIs` uses SQLite-only `date('now', …)` (and `substr(date, …)`). |
| `GET /api/reports/monthly-profit` (and its Excel export) | `column "sales.product_type" must appear in the GROUP BY clause or be used in an aggregate function` | `financialService.getMonthlyEstimatedProductionCost` aggregates without `GROUP BY`. |

Planned fix (Phase 2): compute date boundaries in JavaScript and pass them as
parameters, add the missing `GROUP BY`, then run every SQL statement in the app
against the staging branch.

Related Phase 2 item: in PostgreSQL mode `config/db.js` runs
`CREATE OR REPLACE FUNCTION strftime(...)` on every cold start. With a
least-privilege role this fails harmlessly (`permission denied for schema
public`); with the owner role it writes DDL to the production database. The
function should be created once by a migration instead.
