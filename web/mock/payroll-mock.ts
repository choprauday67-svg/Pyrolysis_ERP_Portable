/**
 * Dev-only mock of /api/workers and /api/payroll (migration 006): workers with a
 * fixed monthly salary, salary advances with their deduction schedule, the
 * Admin's per-month decisions (deducted / deferred), salary approval (locked
 * once approved, recording the gross salary as a 'Labor' expense) and the
 * start-of-month notifications. Same rules, messages and
 * response shapes as backend_py/app/payroll.py and app/routers/{workers,payroll}.py.
 * In memory; resets when the dev server restarts. Admin: everything;
 * Accountant: read + exports; others 403.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { recordMockExpense } from "./management-mock.ts";

type Send = (res: ServerResponse, status: number, body: unknown) => void;
type ReadBody = (req: IncomingMessage) => Promise<Record<string, unknown>>;
type Render = (request: Record<string, unknown>) => Buffer | null;
interface MockUser {
  id: number;
  role: string;
}

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const thisMonth = () => today().slice(0, 7);
const paise = (v: unknown) => Math.round(Number(v) * 100) || 0;
const rupees = (p: number) => p / 100;
const isMonth = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const nextMonth = (m: string) => {
  const [y, mm] = m.split("-").map(Number);
  return mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
};
const prevMonth = (m: string) => {
  const [y, mm] = m.split("-").map(Number);
  return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, "0")}`;
};

interface Worker {
  id: number;
  name: string;
  phone: string | null;
  designation: string | null;
  monthly_salary: number;
  status: "active" | "inactive";
  notes: string | null;
}
interface Advance {
  id: number;
  worker_id: number;
  expense_id: number | null;
  amount: number;
  advance_date: string;
  note: string | null;
  schedule_type: "full" | "fixed" | "split";
  installment_amount: number | null;
  installment_count: number | null;
  start_month: string;
  remaining: number;
  status: "open" | "settled" | "void";
  void_reason: string | null;
}
interface Action {
  id: number;
  advance_id: number;
  worker_id: number;
  period: string;
  action: "deducted" | "deferred";
  scheduled_amount: number;
  amount: number;
}
interface Rec {
  id: number;
  worker_id: number;
  period: string;
  gross_salary: number;
  advance_deduction: number;
  net_pay: number;
  expense_id: number | null;
  status: "approved";
  approved_at: string;
}

let nextId = 500;
const workers: Worker[] = [
  { id: 1, name: "Ramesh Kushwaha", phone: "9826011111", designation: "Reactor operator", monthly_salary: 18000, status: "active", notes: null },
  { id: 2, name: "Suresh Yadav", phone: "9826022222", designation: "Loader", monthly_salary: 12500, status: "active", notes: null },
  { id: 3, name: "Meena Bai", phone: null, designation: "Housekeeping", monthly_salary: 9000, status: "active", notes: "Day shift" },
  { id: 4, name: "Rajkumar Jatav", phone: null, designation: "Loader", monthly_salary: 11000, status: "inactive", notes: "Left in August" },
];
const lastMonth = prevMonth(thisMonth());
const advances: Advance[] = [
  { id: 1, worker_id: 1, expense_id: 9001, amount: 5000, advance_date: `${lastMonth}-18`, note: "Medical", schedule_type: "full", installment_amount: null, installment_count: null, start_month: thisMonth(), remaining: 5000, status: "open", void_reason: null },
  { id: 2, worker_id: 2, expense_id: 9002, amount: 9000, advance_date: `${prevMonth(lastMonth)}-05`, note: "School fees", schedule_type: "split", installment_amount: null, installment_count: 3, start_month: lastMonth, remaining: 6000, status: "open", void_reason: null },
];
const actions: Action[] = [{ id: 1, advance_id: 2, worker_id: 2, period: lastMonth, action: "deducted", scheduled_amount: 3000, amount: 3000 }];
/** For the monthly workbook and the Action needed strip (routers/reports.py `_advances`). */
export const mockAdvances = (month: string) =>
  advances
    .filter((a) => a.status !== "void" && a.advance_date.slice(0, 7) <= month)
    .map((a) => {
      const taken = (test: (p: string) => boolean) => rupees(actions.filter((x) => x.advance_id === a.id && x.action === "deducted" && test(x.period)).reduce((s, x) => s + paise(x.amount), 0));
      return { worker_name: workers.find((w) => w.id === a.worker_id)?.name, advance_date: a.advance_date, amount: a.amount, recovered_before: taken((p) => p < month), recovered_month: taken((p) => p === month) };
    });
export const mockUnrecovered = () => {
  const open = advances.filter((a) => a.status === "open");
  return { count: open.length, amount: rupees(open.reduce((s, a) => s + paise(a.remaining), 0)) };
};
const records: Rec[] = [
  { id: 1, worker_id: 1, period: lastMonth, gross_salary: 18000, advance_deduction: 0, net_pay: 18000, expense_id: null, status: "approved", approved_at: `${lastMonth}-28T10:00:00.000Z` },
  { id: 2, worker_id: 2, period: lastMonth, gross_salary: 12500, advance_deduction: 3000, net_pay: 9500, expense_id: null, status: "approved", approved_at: `${lastMonth}-28T10:00:00.000Z` },
  { id: 3, worker_id: 3, period: lastMonth, gross_salary: 9000, advance_deduction: 0, net_pay: 9000, expense_id: null, status: "approved", approved_at: `${lastMonth}-28T10:00:00.000Z` },
];

function installmentDue(a: Pick<Advance, "amount" | "remaining" | "schedule_type" | "installment_amount" | "installment_count" | "status">) {
  const left = paise(a.remaining);
  if (left <= 0 || a.status !== "open") return 0;
  let per = left;
  if (a.schedule_type === "fixed") per = paise(a.installment_amount);
  if (a.schedule_type === "split") per = Math.ceil(paise(a.amount) / Math.max(a.installment_count ?? 1, 1));
  return rupees(Math.min(per > 0 ? per : left, left));
}
const workerName = (id: number) => workers.find((w) => w.id === id)?.name ?? "";
const pendingAdvance = (id: number) => rupees(advances.filter((a) => a.worker_id === id && a.status === "open").reduce((s, a) => s + paise(a.remaining), 0));
const withPending = (w: Worker) => ({ ...w, pending_advance: pendingAdvance(w.id) });
const advanceOut = (a: Advance) => ({ ...a, worker_name: workerName(a.worker_id), installment_due: installmentDue(a) });

function dueAdvances(period: string, workerId?: number) {
  return advances
    .filter((a) => a.start_month <= period && (workerId == null || a.worker_id === workerId))
    .map((a) => ({ a, x: actions.find((x) => x.advance_id === a.id && x.period === period) }))
    .filter(({ a, x }) => a.status === "open" || x)
    .sort((p, q) => p.a.advance_date.localeCompare(q.a.advance_date) || p.a.id - q.a.id)
    .map(({ a, x }) => ({
      ...a,
      worker_name: workerName(a.worker_id),
      action_id: x?.id ?? null,
      action: x?.action ?? null,
      action_amount: x?.amount ?? null,
      action_scheduled: x?.scheduled_amount ?? null,
      installment_due: x ? x.scheduled_amount : installmentDue(a),
      remaining_before: x ? rupees(paise(a.remaining) + paise(x.amount)) : a.remaining,
    }));
}

function sheet(period: string) {
  const due = dueAdvances(period);
  return [...workers]
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter((w) => w.status === "active" || due.some((d) => d.worker_id === w.id) || records.some((r) => r.worker_id === w.id && r.period === period))
    .map((w) => {
      const items = due.filter((d) => d.worker_id === w.id);
      const record = records.find((r) => r.worker_id === w.id && r.period === period) ?? null;
      const deducted = items.filter((i) => i.action === "deducted").reduce((s, i) => s + paise(i.action_amount), 0);
      const pending = items.filter((i) => i.action_id == null).length;
      const gross = record ? record.gross_salary : w.monthly_salary;
      const deduction = record ? record.advance_deduction : rupees(deducted);
      return {
        worker: { id: w.id, name: w.name, phone: w.phone, designation: w.designation, monthly_salary: w.monthly_salary, status: w.status },
        gross_salary: gross,
        advance_deduction: deduction,
        net_pay: record ? record.net_pay : rupees(paise(gross) - paise(deduction)),
        items,
        pending_count: pending,
        approved: record != null,
        record,
        can_approve: record == null && pending === 0,
      };
    });
}
function totals(rows: ReturnType<typeof sheet>) {
  const sum = (k: "gross_salary" | "advance_deduction" | "net_pay") => rupees(rows.reduce((s, r) => s + paise(r[k]), 0));
  return {
    gross_salary: sum("gross_salary"),
    advance_deduction: sum("advance_deduction"),
    net_pay: sum("net_pay"),
    workers: rows.length,
    approved: rows.filter((r) => r.approved).length,
    pending_items: rows.reduce((s, r) => s + r.pending_count, 0),
  };
}

function validateWorker(b: Record<string, unknown>): [string | null, Omit<Worker, "id">] {
  const text = (k: string) => (b[k] == null ? null : String(b[k]).trim() || null);
  const w = {
    name: text("name") ?? "",
    phone: text("phone"),
    designation: text("designation"),
    notes: text("notes"),
    monthly_salary: Number(b.monthly_salary),
    status: (b.status || "active") as Worker["status"],
  };
  if (!w.name) return ["Please provide the worker's name", w];
  if (b.monthly_salary == null || b.monthly_salary === "" || !(w.monthly_salary >= 0 && w.monthly_salary <= 10_000_000)) return ["Monthly salary must be a number from 0 to 1,00,00,000", w];
  if (!["active", "inactive"].includes(w.status)) return ["Status must be active or inactive", w];
  w.monthly_salary = rupees(paise(w.monthly_salary));
  return [null, w];
}

export async function handlePayroll(req: IncomingMessage, res: ServerResponse, path: string, url: URL, user: MockUser, readBody: ReadBody, send: Send, render: Render): Promise<boolean> {
  if (!path.startsWith("/api/workers") && !path.startsWith("/api/payroll")) return false;
  const m = req.method ?? "GET";
  const isAdmin = user.role === "Admin";
  const reader = isAdmin || user.role === "Accountant";
  const fail = (status: number, message: string) => (send(res, status, { success: false, message }), true);
  const ok = (body: Record<string, unknown>, status = 200) => (send(res, status, { success: true, ...body }), true);
  if (!reader) return fail(403, `Role '${user.role}' is not authorized to access this resource`);
  if (m !== "GET" && !isAdmin) return fail(403, "Not authorized as an Admin");
  let g: RegExpMatchArray | null;

  /* Workers */
  if (path === "/api/workers" && m === "GET") {
    const status = url.searchParams.get("status");
    return ok({ data: workers.filter((w) => !status || w.status === status).map(withPending) });
  }
  if (path === "/api/workers" && m === "POST") {
    const [err, w] = validateWorker(await readBody(req));
    if (err) return fail(400, err);
    const row = { id: ++nextId, ...w };
    workers.push(row);
    return ok({ data: withPending(row) }, 201);
  }
  if ((g = path.match(/^\/api\/workers\/(\d+)$/))) {
    const w = workers.find((x) => x.id === Number(g![1]));
    if (!w) return fail(404, "Worker not found");
    if (m === "GET") return ok({ data: withPending(w) });
    if (m === "PUT") {
      const [err, d] = validateWorker(await readBody(req));
      if (err) return fail(400, err);
      Object.assign(w, d);
      return ok({ data: withPending(w) });
    }
    if (m === "DELETE") {
      if (advances.some((a) => a.worker_id === w.id) || records.some((r) => r.worker_id === w.id))
        return fail(409, "This worker has advance or payroll history and can't be deleted. Set them inactive instead.");
      workers.splice(workers.indexOf(w), 1);
      return ok({ message: "Worker removed" });
    }
  }

  /* Payroll reads */
  const month = url.searchParams.get("month") || thisMonth();
  if (path === "/api/payroll" && m === "GET") {
    if (!isMonth(month)) return fail(400, "Month must be YYYY-MM");
    const rows = sheet(month);
    return ok({ period: month, workers: rows, totals: totals(rows) });
  }
  if (path === "/api/payroll/notifications" && m === "GET") {
    const period = thisMonth();
    const approved = new Set(records.filter((r) => r.period === period).map((r) => r.worker_id));
    const items = dueAdvances(period)
      .filter((d) => d.action_id == null && !approved.has(d.worker_id))
      .map((d) => ({ advance_id: d.id, worker_id: d.worker_id, worker_name: d.worker_name, advance_date: d.advance_date, note: d.note, amount: d.amount, remaining: d.remaining, installment_due: d.installment_due, schedule_type: d.schedule_type }));
    return ok({ period, count: items.length, items });
  }
  if ((path === "/api/payroll/export/pdf" || path === "/api/payroll/export/excel") && m === "GET") {
    if (!isMonth(month)) return fail(400, "Month must be YYYY-MM");
    const rows = sheet(month);
    const pdf = path.endsWith("pdf");
    const body = render({ kind: pdf ? "payroll-pdf" : "payroll-excel", month, sheet: rows, totals: totals(rows) });
    if (!body) return fail(500, "Mock renderer unavailable (backend_py/.venv missing)");
    res.statusCode = 200;
    res.setHeader("Content-Type", pdf ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="payroll_${month}.${pdf ? "pdf" : "xlsx"}"`);
    res.end(body);
    return true;
  }
  if (path === "/api/payroll/advances" && m === "GET") {
    const wid = url.searchParams.get("worker_id");
    const status = url.searchParams.get("status");
    return ok({ data: advances.filter((a) => (!wid || a.worker_id === Number(wid)) && (!status || a.status === status)).map(advanceOut).reverse() });
  }

  /* Admin writes */
  const locked = (wid: number, period: string) => records.some((r) => r.worker_id === wid && r.period === period);
  if (path === "/api/payroll/advances" && m === "POST") {
    const b = await readBody(req);
    const w = workers.find((x) => x.id === Number(b.worker_id));
    const amount = rupees(paise(b.amount));
    if (!b.worker_id) return fail(400, "Please choose a worker");
    if (!(amount > 0)) return fail(400, "Advance amount must be above ₹ 0");
    if (!isDate(b.date)) return fail(400, "Please provide the advance date (YYYY-MM-DD)");
    if (b.date > today()) return fail(400, "The advance date can't be in the future");
    const type = (b.schedule_type || "full") as Advance["schedule_type"];
    if (!["full", "fixed", "split"].includes(type)) return fail(400, "Deduction schedule must be full, fixed or split");
    const fixed = Number(b.installment_amount);
    const count = Number(b.installment_count);
    if (type === "fixed" && !(fixed > 0)) return fail(400, "Enter the fixed monthly deduction (above ₹ 0)");
    if (type === "fixed" && paise(fixed) > paise(amount)) return fail(400, "The monthly deduction can't be more than the advance");
    if (type === "split" && !(Number.isInteger(count) && count >= 1 && count <= 60)) return fail(400, "Number of months must be a whole number from 1 to 60");
    const start = (b.start_month as string) || nextMonth(b.date.slice(0, 7));
    if (!isMonth(start)) return fail(400, "First deduction month must be YYYY-MM");
    if (start < b.date.slice(0, 7)) return fail(400, "The first deduction month can't be before the advance date");
    if (!w) return fail(404, "Worker not found");
    if (w.status !== "active") return fail(400, "This worker is inactive. Reactivate them before giving an advance.");
    if (locked(w.id, start)) return fail(409, `Payroll for ${start} is already approved for this worker and is locked`);
    const a: Advance = {
      id: ++nextId, worker_id: w.id, expense_id: ++nextId, amount, advance_date: b.date, note: b.note ? String(b.note).trim() || null : null,
      schedule_type: type, installment_amount: type === "fixed" ? rupees(paise(fixed)) : null, installment_count: type === "split" ? count : null,
      start_month: start, remaining: amount, status: "open", void_reason: null,
    };
    advances.push(a);
    return ok({ data: advanceOut(a), message: `Advance of ₹${amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })} recorded for ${w.name}` }, 201);
  }
  if ((g = path.match(/^\/api\/payroll\/advances\/(\d+)\/(deduct|defer|void)$/)) && m === "POST") {
    const a = advances.find((x) => x.id === Number(g![1]));
    const b = await readBody(req);
    if (!a) return fail(404, "Advance not found");
    const w = workers.find((x) => x.id === a.worker_id)!;
    if (g[2] === "void") {
      if (a.status !== "open") return fail(409, `This advance is already ${a.status}`);
      if (actions.some((x) => x.advance_id === a.id && x.action === "deducted"))
        return fail(409, "Part of this advance has already been deducted, so it can't be voided. Undo those deductions first (only in months not yet approved).");
      Object.assign(a, { status: "void", void_reason: b.reason ? String(b.reason) : null, expense_id: null });
      return ok({ data: advanceOut(a), message: "Advance voided" });
    }
    const period = b.month;
    if (!isMonth(period)) return fail(400, "Month must be YYYY-MM");
    if (a.status !== "open") return fail(409, `This advance is ${a.status}`);
    if (a.start_month > period) return fail(400, `This advance is not due until ${a.start_month}`);
    if (locked(a.worker_id, period)) return fail(409, `Payroll for ${period} is already approved for this worker and is locked`);
    if (actions.some((x) => x.advance_id === a.id && x.period === period)) return fail(409, `This advance has already been reviewed for ${period}`);
    const scheduled = installmentDue(a);
    if (g[2] === "defer") {
      actions.push({ id: ++nextId, advance_id: a.id, worker_id: a.worker_id, period, action: "deferred", scheduled_amount: scheduled, amount: 0 });
      return ok({ data: advanceOut(a), message: `Deduction deferred for ${period}; the balance carries forward` });
    }
    const amount = b.amount == null || b.amount === "" ? scheduled : rupees(paise(b.amount));
    if (!(amount > 0)) return fail(400, "Deduction must be above ₹ 0");
    if (paise(amount) > paise(a.remaining)) return fail(400, `Deduction can't be more than the remaining balance (₹${a.remaining})`);
    const already = actions.filter((x) => x.worker_id === a.worker_id && x.period === period && x.action === "deducted").reduce((s, x) => s + paise(x.amount), 0);
    if (already + paise(amount) > paise(w.monthly_salary)) return fail(400, "Deductions this month can't be more than the worker's monthly salary");
    a.remaining = rupees(paise(a.remaining) - paise(amount));
    if (paise(a.remaining) <= 0) a.status = "settled";
    actions.push({ id: ++nextId, advance_id: a.id, worker_id: a.worker_id, period, action: "deducted", scheduled_amount: scheduled, amount });
    return ok({ data: advanceOut(a), message: `₹${amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })} deducted from ${w.name}'s ${period} salary` });
  }
  if ((g = path.match(/^\/api\/payroll\/advances\/(\d+)\/actions\/(\d{4}-\d{2})$/)) && m === "DELETE") {
    const a = advances.find((x) => x.id === Number(g![1]));
    const period = g[2];
    if (!a) return fail(404, "Advance not found");
    if (a.status === "void") return fail(409, "This advance is void");
    if (locked(a.worker_id, period)) return fail(409, `Payroll for ${period} is already approved for this worker and is locked`);
    const x = actions.find((y) => y.advance_id === a.id && y.period === period);
    if (!x) return fail(404, `Nothing was recorded for this advance in ${period}`);
    if (x.action === "deducted") {
      a.remaining = rupees(paise(a.remaining) + paise(x.amount));
      a.status = "open";
    }
    actions.splice(actions.indexOf(x), 1);
    return ok({ data: advanceOut(a), message: `${period} review undone` });
  }
  if (path === "/api/payroll/approve" && m === "POST") {
    const b = await readBody(req);
    const w = workers.find((x) => x.id === Number(b.worker_id));
    if (!b.worker_id) return fail(400, "Please choose a worker");
    if (!isMonth(b.month)) return fail(400, "Month must be YYYY-MM");
    if (b.month > thisMonth()) return fail(400, "A future month can't be approved yet");
    if (!w) return fail(404, "Worker not found");
    if (locked(w.id, b.month)) return fail(409, `Payroll for ${b.month} is already approved for this worker and is locked`);
    const items = dueAdvances(b.month, w.id);
    const pending = items.filter((i) => i.action_id == null).length;
    if (pending) return fail(409, `Resolve every advance due in ${b.month} first (${pending} still to mark as deducted, defer or void)`);
    const deduction = rupees(items.filter((i) => i.action === "deducted").reduce((s, i) => s + paise(i.action_amount), 0));
    // Gross salary as a 'Labor' expense, once per approval, dated in the payroll month (same as the server).
    const [yy, mm] = b.month.split("-").map(Number);
    const lastDay = `${b.month}-${String(new Date(Date.UTC(yy, mm, 0)).getUTCDate()).padStart(2, "0")}`;
    const expenseId = w.monthly_salary > 0 ? recordMockExpense("Labor", w.monthly_salary, lastDay < today() ? lastDay : today(), `Payroll ${b.month}: ${w.name}`) : null;
    const rec: Rec = { id: ++nextId, worker_id: w.id, period: b.month, gross_salary: w.monthly_salary, advance_deduction: deduction, net_pay: rupees(paise(w.monthly_salary) - paise(deduction)), expense_id: expenseId, status: "approved", approved_at: new Date().toISOString() };
    records.push(rec);
    return ok({ data: rec, message: `Salary for ${w.name} approved for ${b.month}: net ₹${rec.net_pay.toLocaleString("en-IN", { minimumFractionDigits: 2 })}` });
  }
  return false;
}
