# Harit Mangal web (Phase 6)

The new frontend: React 19 + Vite + TypeScript + Tailwind CSS v4, with the
shadcn project structure. It talks to the unchanged FastAPI API (`/api/...`)
and reuses the old frontend's session storage (`localStorage.token`,
`authToken`, `user`), so both UIs can run side by side during the move.

It is **the served frontend** since the Phase 6 switch-over: FastAPI serves
`web/dist` (`STATIC_ROOT`), the Docker image builds it in a Node stage, and
Vercel builds it (`vercel.json` `buildCommand`). The classic pages redirect
(301) to their new screens. `../frontend/` is kept, unserved, until a Vercel
preview has been checked; then it is removed.

## Run

```
npm install
npm run dev        # http://localhost:5173, proxies /api to uvicorn on :5000
npm run dev:mock   # same, with fixture data and no backend or database
npm run build      # type-check + production build into dist/
npm run lint       # oxlint
```

`npm run dev` needs the backend running (`start.bat` or uvicorn on port 5000)
against a **development** database (the simulated market feed that used to
write to it every 60 seconds is off unless `MARKET_SIMULATION=true`). When no
development database is at hand, use `npm run dev:mock` (`mock/api-mock.ts`):
sign in with `admin@mock.test`, `accountant@mock.test` or `buyer@mock.test`
and the password `mock-password` (`employee@mock.test` shows the 403 a retired
Production Employee account gets). Rate changes in the mock last until the dev
server restarts. The mock exists only in the dev server; it is never
part of a build.

## Layout

```
src/
  pages/                 Landing (public site + About Us), Login, Dashboard (portal shell)
  components/
    ui/                  shadcn-style components (button) and the 21st.dev Corbel component
    dashboard/           widgets (cards, KPI tiles, charts), orders table + detail sheet, role views
    brand.tsx            logo, wordmark, scroll reveal
  lib/
    api.ts               fetch wrapper: bearer token, JSON, 401 → session ended
    auth.tsx             AuthProvider / useAuth (sign in, register, sign out, /api/auth/me refresh)
    company.ts           public-site content (from the old About Us section)
    media.ts             Unsplash photos used on the public site
    types.ts             response shapes of the endpoints used
    format.ts, utils.ts  ₹ formatting (en-IN), cn()
public/assets/           founder photos (PNG + WebP), logo, logo-mark (cropped emblem)
mock/api-mock.ts         dev-only mock API
```

`@/` points to `src/` (`tsconfig.app.json`, `vite.config.ts`). shadcn's
default component folder is `@/components/ui`, which here is
`src/components/ui`; `components.json` records it so `npx shadcn add …`
puts new components in the same place. Keeping that path matters because
copied shadcn/21st.dev components import each other and `@/lib/utils` through
these aliases.

### The Corbel component

`src/components/ui/corbel-sales-dashboard.tsx` and `demo.tsx` are the 21st.dev
"Corbel — Sales Analytics Dashboard" (Code and Chill), copied as delivered with
two fixes: the CSV export's `/[",\n]/` and `join("\n")` literals had been
broken across lines in the paste, and one unused variable was removed for the
strict TypeScript settings. It is a self-contained template with its own
sample US store data; it is shown unchanged at `/demo/corbel` (loaded on
demand) and serves as the visual reference. The Harit Mangal screens use the
same language (glass cards on a soft mesh, dark pill navigation, count-up
figures, spring transitions) with the brand colours and real API data.

## Screens

| Route | Who | Data |
|---|---|---|
| `/` | public | company site: hero, our story, products, founders, contact |
| `/login` | public | `POST /api/auth/login`, `POST /api/auth/register` (Buyer, password ≥ 10) |
| `/dashboard` | Admin, Accountant | `/api/dashboard/stats`, `/api/bookings/all` |
| `/dashboard` | Buyer | `/api/bookings/my`, `/api/rates` |
| `/dashboard/new-order` | Buyer | place an order: product from `/api/rates`, quantity, delivery, GST billing (GSTIN picks the state), price preview; `POST /api/bookings` |
| `/dashboard/orders` | Admin, Accountant, Buyer | all orders / my orders, "Needs action" filter, search, order sheet with the actions below; `?order=ID` opens one |
| `/dashboard/invoices` | Admin, Accountant | list, details, new invoice, issue draft, payment status, cancel with reason, PDF; delete draft: Admin |
| `/dashboard/production` | Admin, Accountant | production KPIs; Admin also gets the plant log (batches, open batches, tyre intake, dispatch) |
| `/dashboard/reports` | Admin, Accountant | daily production (CSV), monthly profit (Excel), GST sales (PDF), expense entry |
| `/dashboard/analytics` | Admin, Accountant | `/api/analytics/profit`: KPIs, per-product profit, revenue share, reconciliation |
| `/dashboard/customers` | Admin, Accountant | add, edit; delete: Admin |
| `/dashboard/users` | Admin | add, edit, activate/deactivate, delete; retired-role accounts flagged |
| `/dashboard/settings` | Admin | payment (bank / UPI) details used on invoices and shown to buyers; `POST /api/settings/bank-details` |
| `/dashboard/rates` | everyone signed in | `/api/rates`, `/api/rates/history`; Admin changes a rate with `POST /api/rates` |

Prices shown anywhere in the new UI are the Admin-set rates (`live_rates`), the
same prices `POST /api/bookings` charges. The old simulated "market prices"
(`/api/market-trends/*`) are no longer shown.

The menu only shapes what each role sees; the server still checks every
request. The main bar holds Overview, Orders, Invoices, Production and Reports
(also the mobile bottom bar); Analytics, Customers, Rates and Users are under
"More" in the user menu. The old "Classic tools" links are gone: every classic
page now has a screen here. Shared pieces (side sheet, confirm dialog with an
optional reason, toasts, form fields, authenticated downloads) are in
`src/components/dashboard/kit.tsx`. The mock serves these endpoints from
`mock/management-mock.ts` (in memory, same role checks). Invoice PDFs, order
invoices, the GST sales PDF and the monthly Excel are drawn by the server's own
generators through `mock/render_document.py` (needs `../backend_py/.venv`; no
database is touched), so downloads look exactly like production; without the
virtualenv they are placeholder files.

### Order lifecycle (`order-sheet.tsx`, `place-order.tsx`)

| Action | Who | Shown when | API |
|---|---|---|---|
| Place order | Buyer | — | `POST /api/bookings` |
| Submit payment (method + UTR; the Admin-set payment details from `GET /api/settings/payment-details`, or a warning when none are set) | Buyer (own order), Admin | payment Pending / Failed, order Pending Payment / Approval | `POST /:id/payment` |
| Verify payment | Accountant, Admin | payment Pending Verification, order not finished | `POST /:id/verify-payment` |
| Reject payment (reason) | Accountant, Admin | same | `POST /:id/reject-payment` |
| Accept and issue invoice | Admin | paid, Pending Approval / Payment, no invoice | `POST /:id/accept` |
| Start processing | Admin | Accepted | `PATCH /:id/status` Processing |
| Mark shipped (deducts stock) | Admin | Accepted / Processing, paid, invoiced | `PATCH /:id/status` Shipped |
| Mark completed | Admin | Shipped | `PATCH /:id/status` Completed |
| Reject / cancel order (reason) | Admin | before Shipped | `POST /:id/reject`, `PATCH /:id/status` Cancelled |
| Order history | Accountant, Admin | always | `GET /:id/events` |
| GST invoice PDF | buyer of the order, Accountant, Admin | order has an invoice | `GET /:id/invoice` |

The buttons mirror `bookings.py`; the server decides (a 409 reloads the order).
"Start processing" and "Cancel order" are new in the UI (the classic dashboard
had no buttons for them; the API already allowed them). The mock serves the
whole lifecycle from `mock/orders-mock.ts`.

## Switching over (done in code, not deployed)

- `backend_py/app/frontend.py` serves `web/dist` (or `STATIC_ROOT`) with an
  SPA fallback to `index.html`; it answers 503 when the build is missing.
  `/invoice.html`, `/reports.html`, `/analytics.html`, `/customers.html` and
  `/users.html` redirect (301) to `/dashboard/...`.
- `Dockerfile` builds `web/` in a `node:22-slim` stage; `vercel.json` builds it
  and rewrites `/assets/*` and every non-API path to `web/dist`.
- CSP (report-only) allows `images.unsplash.com`; jsDelivr and Google Fonts are
  no longer needed.
- `start.bat` builds `web/dist` when it is missing.

Order screens are rebuilt (above); open points for the final audit are in
`docs/KNOWN_ISSUES.md` ("Order screens in the new frontend").

Still to do: check a Vercel preview, then remove `frontend/`.
