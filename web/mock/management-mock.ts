/**
 * Dev-only mock of the management endpoints (invoices, customers, users,
 * reports, batches, plant entries, expenses, analytics) used by the rebuilt
 * classic tools. In memory; resets when the dev server restarts. Role checks
 * follow the Phase 6 matrix (Admin passes every check).
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { mockAdvances, mockUnrecovered } from "./payroll-mock.ts";

type Send = (res: ServerResponse, status: number, body: unknown) => void;
type ReadBody = (req: IncomingMessage) => Promise<Record<string, unknown>>;
interface MockUser {
  id: number;
  name: string;
  email: string;
  role: string;
}

const COMPANY_STATE = "23";
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const daysAgo = (d: number) => {
  const t = new Date();
  t.setDate(t.getDate() - d);
  return t.toISOString().slice(0, 10);
};

/* ── Fixtures ──────────────────────────────────────────────────────────────── */

let nextId = 1000;
const customers = [
  { id: 1, name: "Gwalior Fuels Pvt Ltd", gst_number: "23AAACG1234F1Z5", phone: "9826012345", address: "Plot 14, Industrial Area, Malanpur, Bhind, MP" },
  { id: 2, name: "Malwa Rubber Works", gst_number: "23AABCM5678K1Z2", phone: "9425098765", address: "22 Sanwer Road, Indore, MP" },
  { id: 3, name: "Chambal Steel Re-rollers", gst_number: "08AADCC4321L1Z9", phone: null, address: "RIICO Phase II, Kota, Rajasthan" },
];

interface Item {
  id: number;
  invoice_id: number;
  product_description: string;
  quantity: number;
  rate: number;
  tax_percent: number;
  hsn_code?: string | null;
  taxable_amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  total_amount: number;
}
interface Inv {
  id: number;
  invoice_number: string;
  invoice_date: string;
  customer_id: number | null;
  customer_name: string;
  gst_number: string;
  address: string;
  phone: string | null;
  taxable_amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  total_amount: number;
  payment_status: string;
  place_of_supply: string;
  cancel_reason: string | null;
  booking_id: number | null;
  zoho_invoice_id?: string | null;
  zoho_status?: string | null;
  transport_name?: string | null;
  vehicle_number?: string | null;
  station?: string | null;
  eway_bill_number?: string | null;
  gr_rr_number?: string | null;
}
const invoices: Inv[] = [];
const items: Item[] = [];
let seq = 37;
const issuedNumber = () => `INV${today().slice(0, 7).replace("-", "")}-${String(++seq).padStart(4, "0")}`;

const hsnOf = (p: string) => (/carbon/i.test(p) ? "28030010" : /steel|wire/i.test(p) ? "72044900" : /oil/i.test(p) ? "27101990" : null);
function build(id: number, gst: string, lines: { product_description: string; quantity: number; rate: number; tax_percent: number; hsn_code?: string | null }[]) {
  const inter = gst.slice(0, 2) !== COMPANY_STATE;
  const rows = lines.map((l) => {
    const taxable = r2(l.quantity * l.rate);
    const t = l.tax_percent / 100;
    const half = r2(taxable * (t / 2));
    const igst = inter ? r2(taxable * t) : 0;
    const cgst = inter ? 0 : half;
    return { id: ++nextId, invoice_id: id, ...l, hsn_code: l.hsn_code === undefined ? hsnOf(l.product_description) : l.hsn_code, taxable_amount: taxable, cgst, sgst: cgst, igst, total_amount: r2(taxable + cgst * 2 + igst) };
  });
  const sum = (k: "taxable_amount" | "cgst" | "sgst" | "igst" | "total_amount") => r2(rows.reduce((a, x) => a + x[k], 0));
  return { rows, totals: { taxable_amount: sum("taxable_amount"), cgst: sum("cgst"), sgst: sum("sgst"), igst: sum("igst"), total_amount: sum("total_amount") }, inter };
}

function seedInvoice(k: number, c: (typeof customers)[number], status: string, date: string, product: string, q: number, rate: number, booking: number | null = null, reason: string | null = null) {
  const id = ++nextId;
  const { rows, totals, inter } = build(id, c.gst_number, [{ product_description: product, quantity: q, rate, tax_percent: 18 }]);
  items.push(...rows);
  invoices.push({
    id,
    invoice_number: status === "Draft" ? `DRAFT-${Date.now()}-${k}` : `INV${date.slice(0, 7).replace("-", "")}-${String(20 + k).padStart(4, "0")}`,
    invoice_date: date,
    customer_id: c.id,
    customer_name: c.name,
    gst_number: c.gst_number,
    address: c.address,
    phone: c.phone,
    ...totals,
    payment_status: status,
    place_of_supply: inter ? c.gst_number.slice(0, 2) : COMPANY_STATE,
    cancel_reason: reason,
    booking_id: booking,
  });
}
[
  [0, "Paid", 24, "Pyrolysis Oil", 2400, 39, 197],
  [1, "Paid", 19, "Carbon Black", 5200, 20, null],
  [2, "Pending", 12, "Scrap Steel Wire", 1800, 36, null],
  [0, "Overdue", 40, "Pyrolysis Oil", 1500, 38.5, null],
  [1, "Cancelled", 9, "Carbon Black", 900, 20, null],
  [2, "Pending", 4, "Scrap Steel Wire", 2200, 36, 194],
  [0, "Draft", 1, "Pyrolysis Oil", 1000, 46.5, null],
].forEach(([c, st, d, p, q, rate, b], k) =>
  seedInvoice(k, customers[c as number], st as string, daysAgo(d as number), p as string, q as number, rate as number, b as number | null, st === "Cancelled" ? "Customer cancelled the order before dispatch." : null),
);
// A cross-state sale without a GSTIN, billed before 2026-12-18 under the old oil HSN: gives the review checks something to find.
seedInvoice(7, { ...customers[0], name: "Tiger Rocks", gst_number: "URP (Unregistered / Plant Booking)" }, "Paid", daysAgo(5), "Oil (Recovered Secondary Commodity)", 1600, 40, null, null);
invoices[invoices.length - 1].place_of_supply = "Rajasthan (08)";
items[items.length - 1].hsn_code = "3811";
invoices.sort((a, b) => b.invoice_date.localeCompare(a.invoice_date) || b.id - a.id);
// Zoho Invoice link: the two most recent paid invoices, one with a payment that didn't reach Zoho.
invoices.filter((x) => x.payment_status === "Paid").slice(0, 2).forEach((x, i) => {
  x.zoho_invoice_id = `56000${i + 1}`;
  x.zoho_status = i === 0 ? "payment_pending" : "paid";
});

const users = [
  { id: 1, name: "Admin User", email: "admin@mock.test", role: "Admin", is_active: 1, created_at: daysAgo(300) },
  { id: 2, name: "Asha Accountant", email: "accountant@mock.test", role: "Accountant", is_active: 1, created_at: daysAgo(200) },
  { id: 3, name: "Pradeep Operator", email: "employee@mock.test", role: "Production Employee", is_active: 1, created_at: daysAgo(180) },
  { id: 4, name: "Gwalior Fuels Pvt Ltd", email: "buyer@mock.test", role: "Buyer", is_active: 1, created_at: daysAgo(90) },
  { id: 5, name: "Malwa Rubber Works", email: "purchase@malwa.mock.test", role: "Buyer", is_active: 1, created_at: daysAgo(60) },
  { id: 6, name: "Chambal Steel Re-rollers", email: "orders@chambal.mock.test", role: "Buyer", is_active: 0, created_at: daysAgo(30) },
];
const USERS_WITH_ORDERS = new Set([4, 5, 6]);

const batches = [
  { id: 1, batch_number: `B-${today().slice(0, 4)}-116`, date: daysAgo(2), input_tyres: 3200, oil_output: 1420, carbon_output: 990, steel_output: 350, gas_output: 210, status: "Completed" },
  { id: 2, batch_number: `B-${today().slice(0, 4)}-117`, date: daysAgo(1), input_tyres: 3300, oil_output: null, carbon_output: null, steel_output: null, gas_output: null, status: "Completed" },
  { id: 3, batch_number: `B-${today().slice(0, 4)}-118`, date: today(), input_tyres: 3150, oil_output: 1385, carbon_output: 960, steel_output: 340, gas_output: 205, status: "Completed" },
  { id: 4, batch_number: `B-${today().slice(0, 4)}-119`, date: today(), input_tyres: 3000, oil_output: null, carbon_output: null, steel_output: null, gas_output: null, status: "In-Progress" },
  { id: 5, batch_number: `B-${today().slice(0, 4)}-120`, date: today(), input_tyres: 2800, oil_output: null, carbon_output: null, steel_output: null, gas_output: null, status: "Planned" },
];
const expenses: { id: number; type: string; amount: number; date: string; description: string }[] = [];
/** payroll-mock.ts: an approved payroll month records the gross salary as a 'Labor' expense. */
export function recordMockExpense(type: string, amount: number, date: string, description = "") {
  const e = { id: ++nextId, type, amount, date, description };
  expenses.push(e);
  return e.id;
}
/** A month's expense rows: a fixed set of running costs (₹ 1,84,500, so reports have something to show) plus those recorded. */
const BASE_EXPENSES: [string, number][] = [["Electricity", 96000], ["Labor", 62000], ["Fuel", 18500], ["Maintenance", 8000]];
const monthExpenses = (month: string) => [
  ...BASE_EXPENSES.map(([type, amount], k) => ({ id: -1 - k, type, amount, date: `${month}-0${k + 2}`, description: "" })),
  ...expenses.filter((e) => e.date.startsWith(month)),
];
/** Operating expenses: salary advances are cash out, not a cost (app/finance.py). */
const operatingExpense = (month: string) => r2(monthExpenses(month).filter((e) => e.type !== "salary_advance").reduce((a, e) => a + e.amount, 0));

/** Same rule as app/reports_export.py missing_direct_costs. */
const DIRECT: [string, string[]][] = [["Tyre feedstock", ["Tyre Feedstock"]], ["Power and fuel", ["Electricity", "Fuel"]], ["Freight", ["Freight"]], ["Plant maintenance", ["Maintenance"]]];
const missingCosts = (month: string) => DIRECT.filter(([, types]) => !monthExpenses(month).some((e) => types.includes(e.type))).map(([line]) => line);

/* ── Files ─────────────────────────────────────────────────────────────────── */

/**
 * Real documents: mock/render_document.py draws them with the server's own
 * generators (app/pdf/invoice.py, app/pdf/gst_report.py, the openpyxl
 * workbook) using backend_py/.venv. No database is involved. Returns null when
 * the virtualenv is missing, and the caller sends the placeholder instead.
 */
const PY = [resolve(process.cwd(), "../backend_py/.venv/Scripts/python.exe"), resolve(process.cwd(), "../backend_py/.venv/bin/python")].find(existsSync);
const RENDERER = resolve(process.cwd(), "mock/render_document.py");
/**
 * Mock settings table. No bank details to begin with (the server has no
 * defaults either): sign in as Admin and fill in Settings → Payment details.
 * Same keys and rules as app/payment_details.py.
 */
const settingsStore: Record<string, string> = { COMPANY_NAME: "Harit Mangal Industries", COMPANY_GST: "23AAACH7400M1ZZ" };
export const mockSettings = () => Object.entries(settingsStore).map(([setting_key, setting_value]) => ({ setting_key, setting_value }));
const PD_FIELDS: Record<string, string> = { account_holder: "BANK_ACCOUNT_HOLDER", bank_name: "BANK_NAME", account_number: "BANK_ACCOUNT_NO", ifsc: "BANK_IFSC", branch: "BANK_BRANCH", upi_id: "UPI_ID" };
const PD_LABELS: Record<string, string> = { account_holder: "Beneficiary name", bank_name: "Bank name", account_number: "Account number", ifsc: "IFSC", branch: "Branch", upi_id: "UPI ID" };
const PD_BANK = ["account_holder", "bank_name", "account_number", "ifsc"];
export function paymentSummary() {
  const data = Object.fromEntries(Object.entries(PD_FIELDS).map(([f, k]) => [f, settingsStore[k]?.trim() || null]));
  const missing = PD_BANK.filter((f) => !data[f]);
  return {
    data,
    bank_configured: missing.length === 0,
    upi_configured: Boolean(data.upi_id),
    missing: missing.map((f) => PD_LABELS[f]),
    payment_methods: ["UPI", "Cash", ...(missing.length === 0 ? ["Bank Transfer / NEFT"] : [])],
  };
}
function validatePayment(b: Record<string, unknown>): [Record<string, string>, string | null] {
  const c = Object.fromEntries(Object.keys(PD_FIELDS).map((f) => [f, b[f] == null ? "" : String(b[f]).trim()]));
  c.account_number = c.account_number.replace(/\s+/g, "");
  c.ifsc = c.ifsc.toUpperCase();
  const bank = PD_BANK.map((f) => c[f]);
  if (bank.some(Boolean) && !bank.every(Boolean)) return [c, `Fill in every bank field (${PD_BANK.filter((f) => !c[f]).map((f) => PD_LABELS[f]).join(", ")}) or leave them all empty.`];
  if (!bank.some(Boolean) && !c.upi_id) return [c, "Enter the bank account details, a UPI ID, or both."];
  for (const f of ["account_holder", "bank_name", "branch"]) if (c[f].length > 100) return [c, `${PD_LABELS[f]} must be at most 100 characters.`];
  if (c.account_holder && c.account_holder.length < 2) return [c, "Beneficiary name is too short."];
  if (c.bank_name && c.bank_name.length < 2) return [c, "Bank name is too short."];
  if (c.account_number && !/^\d{9,18}$/.test(c.account_number)) return [c, "Account number must be 9 to 18 digits."];
  if (c.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(c.ifsc)) return [c, "IFSC must be 11 characters: 4 letters, 0, then 6 letters or digits (e.g. ABCD0123456)."];
  if (c.upi_id && !/^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9]{1,63}$/.test(c.upi_id)) return [c, "UPI ID must look like name@bank."];
  return [c, null];
}
export function renderDocument(request: Record<string, unknown>): Buffer | null {
  if (!PY) return null;
  const r = spawnSync(PY, [RENDERER], { input: JSON.stringify(request), maxBuffer: 32 * 1024 * 1024, timeout: 30_000, windowsHide: true });
  if (r.status !== 0 || !r.stdout?.length) {
    console.warn("[mock] document renderer failed:", r.error?.message ?? r.stderr?.toString().slice(-500));
    return null;
  }
  return r.stdout;
}
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export function pdf(title: string) {
  const text = `Mock document: ${title}`.replace(/[()\\]/g, "");
  const stream = `BT /F1 14 Tf 60 780 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, k) => {
    offs.push(out.length);
    out += `${k + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}
function file(res: ServerResponse, type: string, name: string, body: Buffer | string) {
  res.statusCode = 200;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
  res.end(body);
}

/* ── Handler ───────────────────────────────────────────────────────────────── */

const ACC = ["Accountant"];

/** The rest of the server's monthly_detail: previous month, other unpaid invoices, advances, drafts. */
function monthlyExtras(month: string) {
  const [y, m] = month.split("-").map(Number);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const before = invoices.filter((i) => i.payment_status !== "Draft" && i.invoice_date.startsWith(prev));
  const ids = new Set(before.map((i) => i.id));
  const drafts = invoices.filter((i) => i.payment_status === "Draft" && i.invoice_date.startsWith(month));
  return {
    previous: { invoices: before, items: items.filter((it) => ids.has(it.invoice_id)), expenses: monthExpenses(prev) },
    open_invoices: invoices.filter((i) => ["Pending", "Overdue"].includes(i.payment_status) && ![month, prev].includes(i.invoice_date.slice(0, 7))),
    advances: mockAdvances(month),
    drafts: { count: drafts.length, total: r2(drafts.reduce((a, i) => a + i.total_amount, 0)) },
  };
}

export async function handleManagement(req: IncomingMessage, res: ServerResponse, path: string, url: URL, user: MockUser, readBody: ReadBody, send: Send): Promise<boolean> {
  const m = req.method ?? "GET";
  const allow = (roles: string[]) => user.role === "Admin" || roles.includes(user.role);
  const deny = () => (send(res, 403, { success: false, message: "Access denied" }), true);
  const bad = (message: string, status = 400) => (send(res, status, { success: false, message }), true);
  let g: RegExpMatchArray | null;

  /* Payment details: any signed-in user reads; Admin saves */
  if (path === "/api/settings/payment-details" && m === "GET") return send(res, 200, { success: true, ...paymentSummary() }), true;
  if (path === "/api/settings/bank-details" && m === "POST") {
    if (user.role !== "Admin") return deny();
    const [clean, error] = validatePayment(await readBody(req));
    if (error) return bad(error);
    for (const [f, k] of Object.entries(PD_FIELDS)) settingsStore[k] = clean[f];
    return send(res, 200, { success: true, message: "Payment details saved.", ...paymentSummary() }), true;
  }

  /* Invoices */
  if (path === "/api/invoices" && m === "GET") return allow(ACC) ? (send(res, 200, { success: true, invoices }), true) : deny();
  if (path === "/api/invoices" && m === "POST") {
    if (!allow(ACC)) return deny();
    const b = await readBody(req);
    const gst = String(b.gst_number ?? "").trim().toUpperCase();
    const lines = Array.isArray(b.items) ? (b.items as Record<string, unknown>[]) : [];
    const errs: string[] = [];
    if (!String(b.customer_name ?? "").trim()) errs.push("Customer name is required");
    if (!/^\d{2}[A-Z0-9]{13}$/.test(gst)) errs.push("GST number must be a valid 15-character GSTIN");
    if (!String(b.address ?? "").trim()) errs.push("Address is required");
    if (!lines.length) errs.push("At least one item is required");
    if (errs.length) return bad(errs.join(", "));
    const status = String(b.payment_status ?? "Pending");
    const id = ++nextId;
    const { rows, totals, inter } = build(
      id,
      gst,
      lines.map((l) => ({ product_description: String(l.product_description), quantity: Number(l.quantity), rate: Number(l.rate), tax_percent: Number(l.tax_percent), hsn_code: String(l.hsn_code ?? "").trim() || null })),
    );
    const number = status === "Draft" ? `DRAFT-${Date.now()}` : issuedNumber();
    items.push(...rows);
    invoices.unshift({
      id,
      invoice_number: number,
      invoice_date: String(b.invoice_date ?? today()).slice(0, 10),
      customer_id: b.customer_id ? Number(b.customer_id) : null,
      customer_name: String(b.customer_name).trim(),
      gst_number: gst,
      address: String(b.address).trim(),
      phone: String(b.phone ?? "") || null,
      ...totals,
      payment_status: status,
      place_of_supply: inter ? gst.slice(0, 2) : COMPANY_STATE,
      cancel_reason: null,
      booking_id: null,
      ...Object.fromEntries(
        (["transport_name", "vehicle_number", "station", "eway_bill_number", "gr_rr_number"] as const).map((k) => [k, String(b[k] ?? "").trim() || null]),
      ),
    });
    return send(res, 201, { success: true, invoice: invoices[0], invoice_number: number }), true;
  }
  if ((g = path.match(/^\/api\/invoices\/(\d+)(\/[a-z-]+)?$/))) {
    if (!allow(ACC)) return deny();
    const inv = invoices.find((x) => x.id === Number(g![1]));
    const action = g[2] ?? "";
    if (!inv) return bad("Invoice not found", 404);
    if (action === "" && m === "GET") return send(res, 200, { success: true, invoice: inv, items: items.filter((x) => x.invoice_id === inv.id) }), true;
    if (action === "/pdf" && m === "GET") {
      const lines = items.filter((x) => x.invoice_id === inv.id);
      const body = renderDocument({ kind: "invoice", invoice: { ...inv, payment_method: "Bank Transfer / NEFT", payment_amount: inv.total_amount }, items: lines, settings: mockSettings() });
      return file(res, "application/pdf", `${inv.invoice_number}.pdf`, body ?? pdf(`invoice ${inv.invoice_number}`)), true;
    }
    if (action === "/status" && m === "PATCH") {
      const next = String((await readBody(req)).payment_status ?? "");
      if (!["Pending", "Paid", "Overdue"].includes(next)) return bad("Invalid payment status");
      if (inv.payment_status === "Cancelled") return bad("A cancelled invoice can't change status", 409);
      let message = `Invoice marked ${next}`;
      if (inv.payment_status === "Draft") {
        inv.invoice_number = issuedNumber();
        message = `Invoice issued as ${inv.invoice_number}`;
      }
      inv.payment_status = next;
      return send(res, 200, { success: true, message, invoice_number: inv.invoice_number }), true;
    }
    if (action === "/zoho-sync" && m === "POST") {
      if (!inv.zoho_invoice_id) return bad("This invoice was not issued in Zoho Invoice.");
      inv.zoho_status = inv.payment_status === "Cancelled" ? "void" : inv.payment_status === "Paid" ? "paid" : "sent";
      return send(res, 200, { success: true, message: `Zoho Invoice is up to date (${inv.zoho_status}).`, zoho_status: inv.zoho_status }), true;
    }
    if (action === "/cancel" && m === "POST") {
      const reason = String((await readBody(req)).reason ?? "").trim();
      if (!reason) return bad("A reason is required to cancel an invoice");
      if (inv.payment_status === "Draft") return bad("Drafts are deleted, not cancelled", 409);
      inv.payment_status = "Cancelled";
      inv.cancel_reason = reason;
      return send(res, 200, { success: true, message: `Invoice ${inv.invoice_number} cancelled`, invoice: inv }), true;
    }
    if (action === "" && m === "DELETE") {
      if (user.role !== "Admin") return deny();
      if (inv.payment_status !== "Draft") return bad("Only draft invoices can be deleted. Cancel an issued invoice instead.", 409);
      if (inv.booking_id) return bad("This draft belongs to an order and can't be deleted", 409);
      invoices.splice(invoices.indexOf(inv), 1);
      return send(res, 200, { success: true, message: "Invoice deleted" }), true;
    }
  }

  /* Customers */
  if (path === "/api/customers" && m === "GET") return allow(ACC) ? (send(res, 200, { success: true, customers }), true) : deny();
  if (path === "/api/customers" && m === "POST") {
    if (!allow(ACC)) return deny();
    const b = await readBody(req);
    if (!b.name || !b.gst_number || !b.address) return bad("Name, GST number and address are required");
    const c = { id: ++nextId, name: String(b.name), gst_number: String(b.gst_number).toUpperCase(), phone: String(b.phone ?? "") || null, address: String(b.address) };
    customers.push(c);
    return send(res, 201, { success: true, customerId: c.id }), true;
  }
  if ((g = path.match(/^\/api\/customers\/(\d+)$/))) {
    if (!allow(ACC)) return deny();
    const c = customers.find((x) => x.id === Number(g![1]));
    if (!c) return bad("Customer not found", 404);
    if (m === "GET") return send(res, 200, { success: true, customer: c }), true;
    if (m === "PUT") {
      const b = await readBody(req);
      if (!b.name || !b.gst_number || !b.address) return bad("Name, GST number and address are required");
      Object.assign(c, { name: String(b.name), gst_number: String(b.gst_number).toUpperCase(), phone: String(b.phone ?? "") || null, address: String(b.address) });
      return send(res, 200, { success: true, message: "Customer updated" }), true;
    }
    if (m === "DELETE") {
      if (user.role !== "Admin") return deny();
      customers.splice(customers.indexOf(c), 1);
      return send(res, 200, { success: true, message: "Customer deleted" }), true;
    }
  }

  /* Users (Admin only) */
  if (path.startsWith("/api/users")) {
    if (user.role !== "Admin") return deny();
    const ROLES = ["Admin", "Accountant", "Buyer"];
    if (path === "/api/users" && m === "GET") return send(res, 200, { success: true, users }), true;
    if (path === "/api/users" && m === "POST") {
      const b = await readBody(req);
      if (!b.name || !b.email || !b.password) return bad("Name, email, and password are required");
      if (String(b.password).length < 10) return bad("Password must be at least 10 characters long");
      if (!ROLES.includes(String(b.role ?? "Buyer"))) return bad("Invalid role. Allowed roles: Admin, Accountant, Buyer");
      if (users.some((u) => u.email === String(b.email).toLowerCase())) return bad("A user with this email already exists");
      const u = { id: ++nextId, name: String(b.name), email: String(b.email).toLowerCase(), role: String(b.role ?? "Buyer"), is_active: b.is_active === false ? 0 : 1, created_at: today() };
      users.push(u);
      return send(res, 201, { success: true, message: "User created successfully", user: u }), true;
    }
    if ((g = path.match(/^\/api\/users\/(\d+)(\/status)?$/))) {
      const u = users.find((x) => x.id === Number(g![1]));
      if (!u) return bad("User not found", 404);
      const self = u.id === user.id;
      if (g[2] && m === "PATCH") {
        const on = Boolean((await readBody(req)).is_active);
        if (self && !on) return bad("Cannot deactivate your own administrator account.");
        u.is_active = on ? 1 : 0;
        return send(res, 200, { success: true, message: `User account ${on ? "activated" : "deactivated"} successfully`, user: u }), true;
      }
      if (!g[2] && m === "PUT") {
        const b = await readBody(req);
        if (b.role !== undefined && !ROLES.includes(String(b.role))) return bad("Invalid role. Allowed roles: Admin, Accountant, Buyer");
        if (self && b.role && b.role !== "Admin") return bad("Cannot revoke your own Admin access. Another administrator must change your role.");
        if (self && b.is_active === false) return bad("Cannot deactivate your own administrator account.");
        if (b.password && String(b.password).length < 10) return bad("Password must be at least 10 characters long");
        if (b.email && users.some((x) => x.id !== u.id && x.email === String(b.email).toLowerCase())) return bad("Email already in use by another user");
        Object.assign(u, {
          name: String(b.name ?? u.name),
          email: String(b.email ?? u.email).toLowerCase(),
          role: String(b.role ?? u.role),
          is_active: b.is_active === undefined ? u.is_active : b.is_active ? 1 : 0,
        });
        return send(res, 200, { success: true, message: "User updated successfully", user: u }), true;
      }
      if (!g[2] && m === "DELETE") {
        if (self) return bad("You cannot delete your own account");
        if (USERS_WITH_ORDERS.has(u.id)) return bad("This user has orders or verified payments and can't be deleted. Deactivate the account instead.", 409);
        users.splice(users.indexOf(u), 1);
        return send(res, 200, { success: true, message: "User deleted successfully" }), true;
      }
    }
  }

  /* Reports (Admin, Accountant) */
  if (path.startsWith("/api/reports/")) {
    if (!allow(ACC)) return deny();
    const date = url.searchParams.get("date") ?? today();
    const month = url.searchParams.get("month") ?? today().slice(0, 7);
    const from = url.searchParams.get("from") ?? `${today().slice(0, 7)}-01`;
    const to = url.searchParams.get("to") ?? today();
    const issued = invoices.filter((i) => ["Pending", "Paid", "Overdue"].includes(i.payment_status));
    if (path === "/api/reports/daily-production") return send(res, 200, { success: true, report: batches.filter((b) => b.date === date), date }), true;
    if (path === "/api/reports/daily-production/export/csv") {
      const rows = batches.filter((b) => b.date === date);
      const csv = ["batch_number,date,input_tyres,oil_output,carbon_output,steel_output,gas_output,status", ...rows.map((b) => [b.batch_number, b.date, b.input_tyres, b.oil_output ?? "", b.carbon_output ?? "", b.steel_output ?? "", b.gas_output ?? "", b.status].join(","))].join("\n");
      return file(res, "text/csv; charset=utf-8", `daily-production-${date}.csv`, csv), true;
    }
    if (path === "/api/reports/action-needed") {
      const rows = issued.filter((i) => i.invoice_date.startsWith(today().slice(0, 7)));
      const ids = new Set(rows.map((i) => i.id));
      const company = Object.fromEntries(mockSettings().map((r) => [r.setting_key, r.setting_value]));
      const body = renderDocument({ kind: "flags", rows, items: items.filter((it) => ids.has(it.invoice_id)), company, expenses: monthExpenses(today().slice(0, 7)) });
      const checks = body ? JSON.parse(body.toString()) : { high_value_threshold: 50000, missing_costs: [], review_flags: [] };
      const done = batches.filter((b) => b.date === today());
      return send(res, 200, { success: true, date: today(), month: today().slice(0, 7), batches_today: { count: done.length, completed: done.filter((b) => b.status === "Completed").length }, unrecovered_advances: mockUnrecovered(), ...checks }), true;
    }
    if (path === "/api/reports/monthly-profit") {
      if (!/^\d{4}-\d{2}$/.test(month)) return bad("Month must be YYYY-MM");
      const inMonth = issued.filter((i) => i.invoice_date.startsWith(month));
      const revenue = r2(inMonth.reduce((a, i) => a + i.taxable_amount, 0));
      const gross = r2(inMonth.reduce((a, i) => a + i.total_amount, 0));
      const collected = r2(inMonth.filter((i) => i.payment_status === "Paid").reduce((a, i) => a + i.total_amount, 0));
      const expense = operatingExpense(month);
      const profit = r2(revenue - expense);
      return (
        send(res, 200, {
          success: true,
          month,
          revenue,
          gst_output: r2(gross - revenue),
          gross_billed: gross,
          collected,
          receivables: r2(gross - collected),
          expense,
          estimated_cost: expense,
          profit,
          missing_costs: missingCosts(month),
          is_mtd: month === today().slice(0, 7),
          profit_percentage: revenue ? ((profit / revenue) * 100).toFixed(2) : "0.00",
          revenue_basis: "Net sales of issued invoices, excluding GST",
        }),
        true
      );
    }
    if (path === "/api/reports/monthly-profit/export/excel") {
      if (!/^\d{4}-\d{2}$/.test(month)) return bad("Month must be YYYY-MM");
      const inMonth = issued.filter((i) => i.invoice_date.startsWith(month));
      const revenue = r2(inMonth.reduce((a, i) => a + i.taxable_amount, 0));
      const gross = r2(inMonth.reduce((a, i) => a + i.total_amount, 0));
      const collected = r2(inMonth.filter((i) => i.payment_status === "Paid").reduce((a, i) => a + i.total_amount, 0));
      const expense = operatingExpense(month);
      const profit = r2(revenue - expense);
      const fin = { revenue, gstOutput: r2(gross - revenue), grossBilled: gross, collected, receivables: r2(gross - collected), totalExpenses: expense, netProfit: profit, marginPct: revenue ? r2((profit / revenue) * 100) : 0 };
      const monthInvoices = invoices.filter((i) => i.payment_status !== "Draft" && i.invoice_date.startsWith(month));
      const issuedIds = new Set(inMonth.map((i) => i.id));
      const company = Object.fromEntries(mockSettings().map((r) => [r.setting_key, r.setting_value]));
      const detail = { invoices: monthInvoices, items: items.filter((it) => issuedIds.has(it.invoice_id)), expenses: monthExpenses(month), company, ...monthlyExtras(month) };
      const body = renderDocument({ kind: "excel", month, fin, detail });
      if (body) return file(res, XLSX, `monthly_profit_${month === today().slice(0, 7) ? "MTD_" : ""}${month}.xlsx`, body), true;
      return file(res, "text/csv; charset=utf-8", `monthly-profit-${month}.csv`, `Mock export for ${month}\n(the real server sends an .xlsx file)\n`), true;
    }
    /* Like the server: drafts left out, cancelled invoices listed with their status. */
    const gstRows = invoices.filter((i) => i.payment_status !== "Draft" && i.invoice_date >= from && i.invoice_date <= to);
    if (path === "/api/reports/gst-sales") return send(res, 200, { success: true, report: gstRows, range: { from, to } }), true;
    if (path === "/api/reports/gst-sales/export/pdf") {
      const company = Object.fromEntries(mockSettings().map((r) => [r.setting_key, r.setting_value]));
      const ids = new Set(gstRows.filter((i) => i.payment_status !== "Cancelled").map((i) => i.id));
      const body = renderDocument({ kind: "gst", rows: gstRows, company, from, to, items: items.filter((it) => ids.has(it.invoice_id)) });
      return file(res, "application/pdf", `gst-sales-${from}-to-${to}.pdf`, body ?? pdf(`GST sales ${from} to ${to}`)), true;
    }
  }

  /* Batches: Accountant reads, Admin writes */
  if (path === "/api/batches" && m === "GET") return allow(ACC) ? (send(res, 200, { success: true, data: batches }), true) : deny();
  if ((path === "/api/batches" && m === "POST") || ((g = path.match(/^\/api\/batches\/(\d+)$/)) && m === "PUT")) {
    if (user.role !== "Admin") return deny();
    const b = await readBody(req);
    const order = ["Planned", "In-Progress", "Completed"];
    const status = String(b.status ?? "Planned");
    if (status === "Completed" && [b.oil_output, b.carbon_output, b.steel_output].some((v) => v === undefined || v === null))
      return bad("A Completed batch needs oil, carbon and steel outputs");
    const warnings = Number(b.oil_output) > Number(b.input_tyres) * 0.6 ? ["oil output is above 60% of the input"] : [];
    if (m === "POST") {
      if (!b.batch_number) return bad("Batch number is required");
      if (batches.some((x) => x.batch_number === b.batch_number)) return bad("Batch number already exists", 409);
      const nb = { id: ++nextId, batch_number: String(b.batch_number), date: String(b.date ?? today()), input_tyres: Number(b.input_tyres), oil_output: (b.oil_output as number) ?? null, carbon_output: (b.carbon_output as number) ?? null, steel_output: (b.steel_output as number) ?? null, gas_output: (b.gas_output as number) ?? null, status };
      batches.push(nb);
      return send(res, 201, { success: true, data: nb, warnings }), true;
    }
    const cur = batches.find((x) => x.id === Number(g![1]));
    if (!cur) return bad("Batch not found", 404);
    if (order.indexOf(status) < order.indexOf(cur.status)) return bad(`Batch status can't move back from ${cur.status} to ${status}`, 409);
    Object.assign(cur, { date: String(b.date ?? cur.date), input_tyres: Number(b.input_tyres ?? cur.input_tyres), status }, ...(["oil_output", "carbon_output", "steel_output", "gas_output"] as const).filter((k) => b[k] !== undefined).map((k) => ({ [k]: Number(b[k]) })));
    return send(res, 200, { success: true, data: cur, warnings }), true;
  }

  /* Plant entries (Admin) and expenses (Accountant) */
  if ((path === "/api/inventory" || path === "/api/sales") && m === "POST") {
    if (user.role !== "Admin") return deny();
    const b = await readBody(req);
    if (path === "/api/inventory" && !(Number(b.weight) > 0)) return bad("Weight must be a positive number");
    if (path === "/api/sales" && !(Number(b.quantity) > 0)) return bad("Quantity must be a positive number");
    return send(res, 201, { success: true, data: { id: ++nextId, ...b } }), true;
  }
  if (path === "/api/expenses" && m === "POST") {
    if (!allow(ACC)) return deny();
    const b = await readBody(req);
    if (!b.type || !(Number(b.amount) > 0) || !b.date) return bad("Type, a positive amount and date are required");
    // Salary advances go through /api/payroll/advances (payroll-mock.ts) and never count against profit.
    if (b.type === "salary_advance") return bad("Salary advances are recorded with the employee advance form (Admin only)");
    const e ={ id: ++nextId, type: String(b.type), amount: Number(b.amount), date: String(b.date), description: String(b.description ?? "") };
    expenses.push(e);
    return send(res, 201, { success: true, data: e }), true;
  }

  /* Analytics */
  if (path === "/api/analytics/profit") {
    if (!allow(ACC)) return deny();
    const products = [
      { product: "Oil", quantity: 61800, revenue: 2410200, estimated_cost: 1482000 },
      { product: "Carbon Black", quantity: 69300, revenue: 1386000, estimated_cost: 1108800 },
      { product: "Steel", quantity: 25300, revenue: 910800, estimated_cost: 961400 },
    ].map((p) => ({ ...p, profit: r2(p.revenue - p.estimated_cost), profit_percentage: (((p.revenue - p.estimated_cost) / p.revenue) * 100).toFixed(2) }));
    const rev = products.reduce((a, p) => a + p.revenue, 0);
    const cost = products.reduce((a, p) => a + p.estimated_cost, 0);
    const sorted = [...products].sort((a, b) => b.profit - a.profit);
    const taxable = r2(issued(invoices).reduce((a, i) => a + i.taxable_amount, 0));
    const total = r2(issued(invoices).reduce((a, i) => a + i.total_amount, 0));
    return (
      send(res, 200, {
        success: true,
        metrics: {
          total_revenue: taxable,
          total_expenses: 4210500,
          total_profit: r2(taxable - 4210500),
          total_margin: "0.00",
          gst_output: r2(total - taxable),
          gross_billed: total,
          collected: 0,
          receivables: 0,
          revenue_basis: "Net sales of issued invoices, excluding GST",
          sales_dispatch_revenue: rev.toFixed(2),
          sales_dispatch_cost: cost.toFixed(2),
          sales_dispatch_profit: (rev - cost).toFixed(2),
          sales_dispatch_margin: (((rev - cost) / rev) * 100).toFixed(2),
          products_count: products.length,
        },
        products,
        highestProfitProduct: sorted[0],
        lowestProfitProduct: sorted.at(-1),
        revenueContribution: products.map((p) => ({ product: p.product, revenue: p.revenue, contribution: ((p.revenue / rev) * 100).toFixed(2) })),
        reconciliation: { dispatchRevenue: rev, uninvoicedDispatch: r2(rev - taxable), invoiceTaxable: taxable, gstCollected: r2(total - taxable), invoiceTotal: total, variance: r2(total - rev) },
      }),
      true
    );
  }
  return false;
}

const issued = (xs: Inv[]) => xs.filter((i) => ["Pending", "Paid", "Overdue"].includes(i.payment_status));
