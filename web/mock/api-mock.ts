/**
 * Development-only mock of the FastAPI endpoints the new frontend reads, so the
 * UI can be worked on without a database (`npm run dev:mock`). Response shapes
 * follow backend_py/app/routers/*. Nothing here is used by `npm run dev` or the
 * production build.
 *
 * Mock sign-in: admin@, accountant@ or buyer@mock.test with the password "mock-password".
 * employee@mock.test is a retired Production Employee account: sign-in is refused (403),
 * as on the server since Phase 6.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { handleManagement, pdf, renderDocument } from "./management-mock.ts";
import { handleOrders, seedOrders } from "./orders-mock.ts";
import { handlePayroll } from "./payroll-mock.ts";

const USERS = [
  { id: 1, name: "Admin User", email: "admin@mock.test", role: "Admin" },
  { id: 2, name: "Asha Accountant", email: "accountant@mock.test", role: "Accountant" },
  { id: 3, name: "Pradeep Operator", email: "employee@mock.test", role: "Production Employee" },
  { id: 4, name: "Gwalior Fuels Pvt Ltd", email: "buyer@mock.test", role: "Buyer" },
];
const PASSWORD = "mock-password";
const RETIRED_ROLE_MESSAGE = "This account type is no longer in use. Please contact an administrator.";

/* Admin-set rates (live_rates) and their change log (rate_history), kept in memory. */
const RATE_PRODUCTS = ["Oil", "Carbon Black", "Steel"];
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const rates = [
  { product_type: "Oil", unit_price: 46.5, updated_at: daysAgo(2) },
  { product_type: "Carbon Black", unit_price: 36, updated_at: daysAgo(9) },
  { product_type: "Steel", unit_price: 26.5, updated_at: daysAgo(20) },
];
let rateHistoryId = 0;
const rateHistory: { id: number; product_type: string; unit_price: number; previous_price: number | null; changed_at: string; changed_by_name: string | null }[] = [];
for (const [product, steps] of [
  ["Oil", [44, 45.25, 45, 46.5]],
  ["Carbon Black", [34, 35.5, 36]],
  ["Steel", [25, 26.5]],
] as [string, number[]][]) {
  steps.forEach((price, k) =>
    rateHistory.push({
      id: 0,
      product_type: product,
      unit_price: price,
      previous_price: k === 0 ? null : steps[k - 1],
      changed_at: daysAgo((steps.length - k) * 11 - (product === "Oil" ? 9 : product === "Steel" ? -9 : 2)),
      changed_by_name: k === 0 ? null : "Admin User",
    }),
  );
}
rateHistory.sort((a, b) => a.changed_at.localeCompare(b.changed_at)).forEach((h) => (h.id = ++rateHistoryId));
const newestFirst = () => [...rateHistory].sort((a, b) => b.id - a.id);

const b64url = (s: string) => Buffer.from(s).toString("base64url");
const tokenFor = (u: (typeof USERS)[number]) =>
  `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify({ id: u.id, role: u.role }))}.mock`;
const userFromToken = (auth: string | undefined) => {
  const t = auth?.replace(/^Bearer /, "");
  if (!t?.endsWith(".mock")) return null;
  try {
    const { id } = JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()) as { id: number };
    return USERS.find((u) => u.id === id) ?? null;
  } catch {
    return null;
  }
};

const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return d;
};
const mdy = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const wave = (i: number, base: number, amp: number) => Math.round(base + Math.sin(i / 1.7) * amp + ((i * 37) % 11) * (amp / 9));

const commodities = [
  ["Carbon Black", 19.84, 19.62],
  ["Gas", 14.1, 14.32],
  ["Pyrolysis Oil", 39.45, 38.9],
  ["Steel", 36.2, 36.2],
].map(([name, cur, prev]) => ({
  name,
  currentPrice: (cur as number).toFixed(2),
  previousPrice: (prev as number).toFixed(2),
  changePercentage: ((((cur as number) - (prev as number)) / (prev as number)) * 100).toFixed(2),
  trend: cur > prev ? "up" : cur < prev ? "down" : "stable",
  lastUpdated: new Date().toISOString(),
}));
const market = { commodities, averageVolatility: 0.72 };

const STATUSES = ["Pending Payment", "Pending Approval", "Accepted", "Processing", "Shipped", "Completed", "Completed", "Rejected", "Cancelled", "Completed"];
const PRODUCTS: [string, number][] = [["Pyrolysis Oil", 39], ["Carbon Black", 20], ["Steel Wire", 36]];
const CUSTOMERS = [
  ["Gwalior Fuels Pvt Ltd", "buyer@mock.test", 4],
  ["Malwa Rubber Works", "purchase@malwa.mock.test", 5],
  ["Chambal Steel Re-rollers", "orders@chambal.mock.test", 6],
] as const;
const bookings = Array.from({ length: 14 }, (_, i) => {
  const [product, price] = PRODUCTS[i % 3];
  const [customer_name, customer_email, user_id] = CUSTOMERS[i % 3];
  const quantity = 500 + ((i * 373) % 2500);
  const taxable = quantity * price;
  const tax = Math.round(taxable * 0.18 * 100) / 100;
  const status = STATUSES[i % STATUSES.length];
  const paid = ["Accepted", "Processing", "Shipped", "Completed"].includes(status);
  return {
    id: 200 - i,
    order_ref: `#BK-${String(200 - i).padStart(4, "0")}`,
    user_id,
    product_type: product,
    quantity,
    unit_price: price,
    taxable_amount: taxable,
    tax_amount: tax,
    grand_total: taxable + tax,
    payment_status: paid ? "Paid" : status === "Pending Approval" ? "Pending Verification" : status === "Pending Payment" ? "Pending" : "Refunded",
    payment_method: paid || status === "Pending Approval" ? "Bank transfer" : null,
    payment_reference: paid ? `UTR${900100 + i}` : null,
    payment_amount: paid ? taxable + tax : null,
    status,
    invoice_number: paid ? `HMI/2026-27/${String(40 - i).padStart(4, "0")}` : null,
    generated_invoice_number: null,
    rejection_reason: status === "Rejected" ? "Payment reference could not be verified." : null,
    delivery_address: "Plot 14, Industrial Area\nMalanpur, Bhind, Madhya Pradesh",
    notes: i % 4 === 0 ? "Deliver in 200 L drums." : null,
    refund_due: status === "Cancelled" ? 1 : 0,
    created_at: day(i * 2).toISOString(),
    customer_name,
    customer_email,
  };
});

seedOrders(bookings, USERS);

const stats = () => ({
  summary: {
    currentStock: 18450,
    tyreDataGap: 0,
    currentOilStock: 6240,
    currentCarbonStock: 420,
    currentSteelStock: 2210,
    currentGasStock: 980,
    totalProduction: { oil: 148200, carbon: 96400, steel: 31800, gas: 22600 },
    totalRevenue: 6845200,
    netSales: 6845200,
    gstOutput: 1232136,
    grossBilled: 8077336,
    collected: 6912400,
    receivables: 1164936,
    totalExpenses: 4210500,
    revenueBasis: "Net sales of issued invoices, excluding GST",
    netProfit: 2634700,
    avgEfficiency: "44.82",
  },
  strategy: {
    topBuyers: [
      { buyer: "Gwalior Fuels Pvt Ltd", total_profit: 2410000, total_output: 61800, avg_price: 39.1 },
      { buyer: "Malwa Rubber Works", total_profit: 1386000, total_output: 69300, avg_price: 20.0 },
      { buyer: "Chambal Steel Re-rollers", total_profit: 912000, total_output: 25300, avg_price: 36.05 },
    ],
    recommendedAction: "Prioritize orders from Gwalior Fuels Pvt Ltd for maximum capital gain.",
  },
  alerts: {
    stockAlert: true,
    list: [
      { type: "CARBON", message: "Low carbon stock: 420.00kg (Threshold: 500kg)" },
      { type: "INVOICE", message: "Pending Invoices: 2 drafts awaiting issue" },
    ],
    message: "Low carbon stock: 420.00kg (Threshold: 500kg)",
    thresholds: { TYRE: 1000, OIL: 500, CARBON: 500 },
  },
  charts: {
    oilTrends: Array.from({ length: 10 }, (_, i) => ({ date: mdy(day(i)), quantity: wave(i, 1450, 220) })),
    efficiencyTrends: Array.from({ length: 10 }, (_, i) => ({ date: mdy(day(i)), efficiency: 42 + ((i * 7) % 6) + 0.37 })),
  },
  marketTrends: market,
});

const row = (period: string, i: number) => {
  const oil = wave(i, 1400, 260);
  return { period, oil, carbon: Math.round(oil * 0.62), steel: Math.round(oil * 0.22), gas: Math.round(oil * 0.15), tyres: Math.round(oil / 0.45), batches: 1, avg_yield: 44 + (i % 3) };
};
const kpis = () => {
  const monthly = Array.from({ length: 6 }, (_, i) => {
    const d = new Date();
    d.setMonth(d.getMonth() - i);
    const r = row(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, i);
    return { ...r, oil: r.oil * 22, carbon: r.carbon * 22, steel: r.steel * 22, gas: r.gas * 22, tyres: r.tyres * 22, batches: 22 };
  });
  return {
    allTime: { oil: 148200, carbon: 96400, steel: 31800, gas: 22600, tyres: 330600, batches: 214, avgYield: 44.82 },
    today: { oil: 1460, carbon: 905, steel: 322, gas: 210, tyres: 3250, batches: 1 },
    thisMonth: { oil: 9820, carbon: 6090, steel: 2160, gas: 1470, tyres: 21900, batches: 7 },
    monthly,
    daily: Array.from({ length: 30 }, (_, i) => row(iso(day(i)), i)),
    stock: { oil: 6240, carbon: 420, steel: 2210, gas: 980, tyres: 18450, tyreDataGap: 0 },
    utilization: { total: 230, completed: 214, inProgress: 3, planned: 13, percentage: 93 },
    efficiency: 44.82,
    thresholds: { oil: 500, carbon: 500, tyres: 1000 },
  };
};
const histories = () =>
  Object.fromEntries(
    ["Pyrolysis Oil", "Carbon Black", "Gas", "Steel"].map((c, k) => {
      const base = [38, 20, 14, 36][k];
      return [
        c,
        Array.from({ length: 30 }, (_, i) => ({
          price: Math.round((base + Math.sin((i + k * 3) / 4) * base * 0.03) * 100) / 100,
          timestamp: new Date(Date.now() - (29 - i) * 60000).toISOString(),
        })),
      ];
    }),
  );

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    return {};
  }
}

const ROLE_ROUTES: [RegExp, string[], () => unknown][] = [
  [/^\/api\/dashboard\/stats$/, ["Accountant"], stats],
  [/^\/api\/dashboard\/production-kpis$/, ["Accountant"], kpis],
  [/^\/api\/bookings\/all$/, ["Accountant"], () => ({ success: true, data: bookings })],
];

export function mockApi(): Plugin {
  return {
    name: "harit-mangal-mock-api",
    apply: "serve",
    configureServer(server) {
      server.config.logger.info("\n  Mock API enabled: sign in with <role>@mock.test / mock-password\n");
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://mock");
        const path = url.pathname.toLowerCase().replace(/\/$/, "");
        if (!path.startsWith("/api")) return next();
        await new Promise((r) => setTimeout(r, 250)); // a little latency, to see loading states

        if (req.method === "POST" && path === "/api/auth/login") {
          const { email, password } = await readBody(req);
          const u = USERS.find((x) => x.email === String(email ?? "").toLowerCase());
          if (!email || !password) return send(res, 400, { success: false, message: "Please provide email and password" });
          if (!u || password !== PASSWORD) return send(res, 401, { success: false, message: "Invalid credentials" });
          if (u.role === "Production Employee") return send(res, 403, { success: false, message: RETIRED_ROLE_MESSAGE });
          return send(res, 200, { success: true, token: tokenFor(u), user: u });
        }
        if (req.method === "POST" && path === "/api/auth/register") {
          const { name, email, password } = await readBody(req);
          if (!name || !email || !password)
            return send(res, 400, { success: false, message: "Please provide full name / organization, email address, and password" });
          if (String(password).length < 10) return send(res, 400, { success: false, message: "Password must be at least 10 characters long" });
          return send(res, 400, { success: false, message: "Registration is disabled in the mock API. Use buyer@mock.test." });
        }
        if (path === "/api/market-trends/summary") return send(res, 200, { success: true, summary: market });
        if (path === "/api/market-trends/histories/all") return send(res, 200, { success: true, histories: histories() });

        const user = userFromToken(req.headers.authorization);
        if (!user) return send(res, 401, { success: false, message: "Access denied. No token provided." });
        if (user.role === "Production Employee") return send(res, 401, { success: false, message: RETIRED_ROLE_MESSAGE });
        if (path === "/api/rates" && req.method === "GET") return send(res, 200, { success: true, data: rates });
        if (path === "/api/rates/history" && req.method === "GET") {
          const product = url.searchParams.get("product");
          const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") ?? "100", 10) || 100, 1), 500);
          return send(res, 200, { success: true, data: newestFirst().filter((h) => !product || h.product_type === product).slice(0, limit) });
        }
        if (path === "/api/rates" && req.method === "POST") {
          if (user.role !== "Admin") return send(res, 403, { success: false, message: "Access denied" });
          const body = await readBody(req);
          const product = String(body.product_type ?? "").trim();
          const price = Number(body.unit_price);
          if (body.product_type === undefined || body.unit_price === undefined)
            return send(res, 400, { success: false, message: "Please provide product_type and unit_price" });
          if (!product) return send(res, 400, { success: false, message: "Please choose a product" });
          if (!Number.isFinite(price) || price <= 0 || price > 100000)
            return send(res, 400, { success: false, message: "Rate must be a number above 0 and at most ₹1,00,000" });
          const rounded = Math.round(price * 100) / 100;
          let row = rates.find((r) => r.product_type === product);
          if (!row) {
            if (!RATE_PRODUCTS.includes(product))
              return send(res, 400, { success: false, message: `Unknown product. Allowed: ${RATE_PRODUCTS.join(", ")}` });
            row = { product_type: product, unit_price: rounded, updated_at: "" };
            rates.push(row);
          }
          const previous = row === rates.at(-1) && row.updated_at === "" ? null : row.unit_price;
          row.unit_price = rounded;
          row.updated_at = new Date().toISOString();
          rateHistory.push({ id: ++rateHistoryId, product_type: product, unit_price: rounded, previous_price: previous, changed_at: row.updated_at, changed_by_name: user.name });
          return send(res, 200, { success: true, message: `Price for ${product} updated to ₹${rounded}` });
        }
        if (path === "/api/auth/me") return send(res, 200, { success: true, user });
        if (path === "/api/bookings/my") return send(res, 200, { success: true, data: bookings.filter((b) => b.user_id === user.id) });
        if (await handleOrders(req, res, path, user, readBody, send, bookings, rates, pdf, renderDocument)) return;
        if (await handlePayroll(req, res, path, url, user, readBody, send, renderDocument)) return;
        if (await handleManagement(req, res, path, url, user, readBody, send)) return;
        for (const [re, roles, body] of ROLE_ROUTES) {
          if (re.test(path)) {
            if (user.role !== "Admin" && !roles.includes(user.role)) return send(res, 403, { success: false, message: "Access denied" });
            return send(res, 200, body());
          }
        }
        return send(res, 404, { success: false, message: "Not found in the mock API" });
      });
    },
  };
}
