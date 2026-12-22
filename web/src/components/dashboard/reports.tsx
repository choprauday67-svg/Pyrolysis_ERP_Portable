/**
 * Reports (Admin, Accountant) and plant log (Admin).
 *  - Daily production (preview + CSV), monthly profit (preview + Excel),
 *    GST sales (preview + PDF), expense entry: Admin and Accountant.
 *  - Employee (salary) advance mode of the expense form: Admin only. The
 *    advance is cash out (an advance receivable, not counted in profit) and is
 *    deducted only through the Payroll review.
 *  - Batch log, tyre intake and sale dispatch: Admin only (plant controls);
 *    shown under Production, not here.
 */
import { CircleCheck, Factory, FileSpreadsheet, FileText, HandCoins, Loader2, Package, Receipt, TriangleAlert, Truck } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { dateShort, inr, qty, toNum } from "@/lib/format";
import type { ActionNeeded, Batch, GstRow, MonthlyProfit, ScheduleType, Worker } from "@/lib/types";
import { cn } from "@/lib/utils";
import { InvoiceBadge } from "./invoices";
import { DownloadButton, errText, Field, Input, Select, Spinner, Table, td, Textarea, todayIST, useToast } from "./kit";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, Skeleton, useApi } from "./widgets";

const thisMonth = () => todayIST().slice(0, 7);
const monthStart = () => `${thisMonth()}-01`;

function ReportCard({ i, icon, title, sub, controls, actions, children }: { i: number; icon: ReactNode; title: string; sub: string; controls: ReactNode; actions: ReactNode; children: ReactNode }) {
  return (
    <Card i={i}>
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-brand-soft text-brand-ink [&_svg]:size-5">{icon}</span>
        <div>
          <h2 className="text-[15px] font-bold tracking-tight text-ink">{title}</h2>
          <p className="text-sm text-muted">{sub}</p>
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        {controls}
        <div className="flex gap-2">{actions}</div>
      </div>
      <div className="mt-4">{children}</div>
    </Card>
  );
}

interface ActionItem {
  key: string;
  to: string;
  ok?: boolean;
  value: string;
  label: string;
  detail: string;
}

const listed = (xs: string[], max = 2) => xs.slice(0, max).join(", ") + (xs.length > max ? ` and ${xs.length - max} more` : "");

function actionItems(d: ActionNeeded): ActionItem[] {
  const { count, completed } = d.batches_today;
  const items: ActionItem[] = [
    { key: "batches", to: "/dashboard/production", ok: count > 0, value: String(count), label: count === 1 ? "Batch logged today" : "Batches logged today", detail: count ? `${completed} completed` : "Nothing recorded yet" },
  ];
  const high = d.review_flags.find((f) => f.key === "high_value_unregistered");
  if (high) items.push({ key: high.key, to: "/dashboard/invoices", value: String(high.count), label: `Without GSTIN, ${inr(d.high_value_threshold).replace(/\.00$/, "")} or more`, detail: listed(high.invoices) });
  const others = d.review_flags.filter((f) => f !== high);
  if (others.length) {
    const invoices = [...new Set(others.flatMap((f) => f.invoices))];
    items.push({ key: "gst", to: "/dashboard/invoices", value: String(invoices.length), label: invoices.length === 1 ? "Invoice to check for GST" : "Invoices to check for GST", detail: "Listed in the GST PDF" });
  }
  if (d.unrecovered_advances.count) items.push({ key: "advances", to: "/dashboard/payroll", value: inr(d.unrecovered_advances.amount), label: "Salary advances to recover", detail: `${d.unrecovered_advances.count} open` });
  if (d.missing_costs.length) items.push({ key: "costs", to: "#record-expense", value: String(d.missing_costs.length), label: d.missing_costs.length === 1 ? "Direct cost not entered" : "Direct costs not entered", detail: listed(d.missing_costs) });
  return items;
}

/** What needs a look today, above the export cards. */
function ActionStrip() {
  const { data, error, loading, reload } = useApi<ActionNeeded>("/api/reports/action-needed");
  return (
    <Card className="mb-4">
      <h2 className="text-[15px] font-bold tracking-tight text-ink">Action needed</h2>
      {error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : loading || !data ? (
        <Skeleton className="mt-3 h-20" />
      ) : (
        <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]">
          {actionItems(data).map((x) => {
            const body = (
              <>
                {x.ok ? <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-brand-ink" /> : <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-ink" />}
                <span className="min-w-0">
                  <span className="block text-base leading-tight font-extrabold tabular-nums text-ink">{x.value}</span>
                  <span className="block text-sm leading-snug text-ink">{x.label}</span>
                  <span className="block text-xs text-muted">{x.detail}</span>
                </span>
              </>
            );
            const look = cn("focus-ring flex h-full items-start gap-2 rounded-2xl p-3", x.ok ? "bg-up-soft" : "bg-warn-soft");
            return (
              <li key={x.key}>
                {x.to.startsWith("#") ? (
                  <a href={x.to} className={look}>{body}</a>
                ) : (
                  <Link to={x.to} className={look}>{body}</Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** Same rule as the server's file names: MTD while a month is still running or only its first days are chosen. */
const monthFile = (month: string) => `monthly_profit_${month === thisMonth() ? "MTD_" : ""}${month}.xlsx`;
function gstFile(from: string, to: string) {
  const [y, m] = from.split("-").map(Number);
  const last = `${from.slice(0, 7)}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  const mtd = from.endsWith("-01") && to.slice(0, 7) === from.slice(0, 7) && (to < last || todayIST() <= last);
  return `gst_sales_${mtd ? "MTD_" : ""}${from}_to_${to}.pdf`;
}

export function ReportsView() {
  const [day, setDay] = useState(todayIST);
  const [month, setMonth] = useState(thisMonth);
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(todayIST);

  const daily = useApi<{ report: Batch[] }>(day ? `/api/reports/daily-production?date=${day}` : null);
  const monthly = useApi<MonthlyProfit>(month ? `/api/reports/monthly-profit?month=${month}` : null);
  const gst = useApi<{ report: GstRow[] }>(from && to ? `/api/reports/gst-sales?from=${from}&to=${to}` : null);

  return (
    <>
      <PageHeader title="Reports" sub="Production, profit and GST sales — preview here, export for your records." />
      <ActionStrip />
      <div className="grid gap-4 xl:grid-cols-2">
        <ReportCard
          i={0}
          icon={<Factory aria-hidden />}
          title="Daily production"
          sub="Batches run on one day."
          controls={
            <Field label="Date" className="sm:w-48">
              {(p) => <Input {...p} type="date" value={day} max={todayIST()} onChange={(e) => setDay(e.target.value)} />}
            </Field>
          }
          actions={
            <DownloadButton url={`/api/reports/daily-production/export/csv?date=${day}`} name={`daily-production-${day}.csv`} size="md">
              <FileSpreadsheet aria-hidden />
              CSV
            </DownloadButton>
          }
        >
          {daily.error ? (
            <ErrorState message={daily.error} onRetry={daily.reload} />
          ) : daily.loading ? (
            <Skeleton className="h-28" />
          ) : !daily.data?.report.length ? (
            <Empty>No batches on {dateShort(day)}.</Empty>
          ) : (
            <Table head={["Batch", "Input (kg)", "Oil (L)", "Carbon (kg)", "Steel (kg)", "Status"]} minWidth="34rem">
              <tbody>
                {daily.data.report.map((b) => (
                  <tr key={b.id} className="border-b border-line last:border-0">
                    <td className={cn(td, "font-semibold text-ink")}>{b.batch_number}</td>
                    <td className={cn(td, "tabular-nums whitespace-nowrap text-muted")}>{qty(b.input_tyres)}</td>
                    <td className={cn(td, "tabular-nums whitespace-nowrap text-muted")}>{b.oil_output == null ? "—" : qty(b.oil_output)}</td>
                    <td className={cn(td, "tabular-nums whitespace-nowrap text-muted")}>{b.carbon_output == null ? "—" : qty(b.carbon_output)}</td>
                    <td className={cn(td, "tabular-nums whitespace-nowrap text-muted")}>{b.steel_output == null ? "—" : qty(b.steel_output)}</td>
                    <td className={td}>
                      <BatchBadge status={b.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </ReportCard>

        <ReportCard
          i={1}
          icon={<Receipt aria-hidden />}
          title="Monthly profit"
          sub="Net sales from issued invoices, excluding GST, less expenses."
          controls={
            <Field label="Month" className="sm:w-48">
              {(p) => <Input {...p} type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value)} />}
            </Field>
          }
          actions={
            <DownloadButton url={`/api/reports/monthly-profit/export/excel?month=${month}`} name={monthFile(month)} size="md">
              <FileSpreadsheet aria-hidden />
              Excel
            </DownloadButton>
          }
        >
          {monthly.error ? (
            <ErrorState message={monthly.error} onRetry={monthly.reload} />
          ) : monthly.loading || !monthly.data ? (
            <Skeleton className="h-28" />
          ) : (
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {[
                ["Net sales (excl. GST)", inr(monthly.data.revenue)],
                ["Gross billed", inr(monthly.data.gross_billed)],
                ["Collected", inr(monthly.data.collected)],
                ["Receivables", inr(monthly.data.receivables)],
                ["Expenses", inr(monthly.data.expense)],
                ["Net margin", monthly.data.missing_costs.length ? "Incomplete" : `${toNum(monthly.data.profit_percentage).toFixed(2)}%`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-2xl bg-navy/[0.04] p-3">
                  <dt className="text-xs text-faint">{k}</dt>
                  <dd className="mt-0.5 font-bold tabular-nums whitespace-nowrap text-ink">{v}</dd>
                </div>
              ))}
              <div className={cn("col-span-2 rounded-2xl p-3 sm:col-span-3", monthly.data.profit >= 0 ? "bg-up-soft" : "bg-down-soft")}>
                <dt className="text-xs text-muted">Net profit{monthly.data.missing_costs.length > 0 && " on recorded costs"}{monthly.data.is_mtd && " (month to date)"}</dt>
                <dd className={cn("mt-0.5 text-xl font-extrabold tabular-nums whitespace-nowrap", monthly.data.profit >= 0 ? "text-brand-ink" : "text-down")}>{inr(monthly.data.profit)}</dd>
                {monthly.data.missing_costs.length > 0 && <dd className="mt-1 text-xs text-muted">Not entered: {monthly.data.missing_costs.join(", ")}</dd>}
              </div>
            </dl>
          )}
        </ReportCard>

        <div className="min-w-0 xl:col-span-2">
          <ReportCard
            i={2}
            icon={<FileText aria-hidden />}
            title="GST sales register"
            sub="Issued invoices in a date range, with CGST, SGST and IGST."
            controls={
              <>
                <Field label="From" className="sm:w-44">
                  {(p) => <Input {...p} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}
                </Field>
                <Field label="To" className="sm:w-44">
                  {(p) => <Input {...p} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}
                </Field>
              </>
            }
            actions={
              <DownloadButton url={`/api/reports/gst-sales/export/pdf?from=${from}&to=${to}`} name={gstFile(from, to)} size="md">
                <FileText aria-hidden />
                PDF
              </DownloadButton>
            }
          >
            <GstTable state={gst} />
          </ReportCard>
        </div>

        <div id="record-expense" className="scroll-mt-24 xl:col-span-2">
          <ExpenseEntry />
        </div>
      </div>
    </>
  );
}

function GstTable({ state }: { state: ReturnType<typeof useApi<{ report: GstRow[] }>> }) {
  if (state.error) return <ErrorState message={state.error} onRetry={state.reload} />;
  if (state.loading || !state.data) return <Skeleton className="h-40" />;
  const rows = state.data.report;
  if (!rows.length) return <Empty>No GST invoices in this date range.</Empty>;
  // Cancelled invoices are listed but never counted, as in the PDF.
  const counted = rows.filter((r) => r.payment_status !== "Cancelled");
  const cancelled = rows.length - counted.length;
  const sum = (k: keyof GstRow) => counted.reduce((a, r) => a + toNum(r[k]), 0);
  return (
    <Table head={["Invoice", "Date", "Customer", "Taxable", "CGST", "SGST", "IGST", "Total", "Status"]} minWidth="56rem">
      <tbody>
        {rows.map((r) => (
          <tr key={r.invoice_number} className="border-b border-line last:border-0">
            <td className={cn(td, "font-semibold text-ink")}>{r.invoice_number}</td>
            <td className={cn(td, "whitespace-nowrap text-muted")}>{dateShort(r.invoice_date)}</td>
            <td className={cn(td, "max-w-[14rem] truncate text-ink")}>{r.customer_name}</td>
            {(["taxable_amount", "cgst", "sgst", "igst"] as const).map((k) => (
              <td key={k} className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{inr(r[k])}</td>
            ))}
            <td className={cn(td, "text-right font-bold tabular-nums whitespace-nowrap text-ink")}>{inr(r.total_amount)}</td>
            <td className={td}>
              <InvoiceBadge status={r.payment_status} />
            </td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t-2 border-line-2 font-bold text-ink">
          <td className={td} colSpan={3}>
            Total ({counted.length} invoice{counted.length === 1 ? "" : "s"}{cancelled > 0 && `, ${cancelled} cancelled not counted`})
          </td>
          {(["taxable_amount", "cgst", "sgst", "igst", "total_amount"] as const).map((k) => (
            <td key={k} className={cn(td, "text-right tabular-nums whitespace-nowrap")}>{inr(sum(k))}</td>
          ))}
          <td className={td} />
        </tr>
      </tfoot>
    </Table>
  );
}

const BATCH_TONE: Record<string, string> = {
  Planned: "bg-info-soft text-info",
  "In-Progress": "bg-warn-soft text-amber-ink",
  Completed: "bg-up-soft text-brand-ink",
};
function BatchBadge({ status }: { status: string }) {
  return <span className={cn("inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold", BATCH_TONE[status] ?? "bg-navy/[0.06] text-muted")}>{status}</span>;
}

/* ── Entry forms ───────────────────────────────────────────────────────────── */

function EntryCard({ i, icon, title, sub, onSubmit, busy, submitLabel, children, className }: { i: number; icon: ReactNode; title: string; sub: string; onSubmit: (e: FormEvent) => void; busy: boolean; submitLabel: string; children: ReactNode; className?: string }) {
  return (
    <Card i={i} className={className}>
      <form onSubmit={onSubmit} className="flex h-full flex-col">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-navy/[0.07] text-navy [&_svg]:size-5">{icon}</span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight text-ink">{title}</h2>
            <p className="text-sm text-muted">{sub}</p>
          </div>
        </div>
        <div className="mt-4 grid flex-1 gap-3 sm:grid-cols-2">{children}</div>
        <div className="mt-4 flex justify-end">
          <Button type="submit" variant="dark" disabled={busy}>
            {busy && <Spinner />}
            {submitLabel}
          </Button>
        </div>
      </form>
    </Card>
  );
}

const EXPENSE_TYPES = [
  ["Tyre Feedstock", "Tyre feedstock (purchase)"],
  ["Freight", "Freight"],
  ["Electricity", "Electricity"],
  ["Maintenance", "Plant maintenance"],
  ["Labor", "Labour and wages (other than approved payroll)"],
  ["Fuel", "Fuel and logistics"],
  ["Consumables", "Consumables and spares"],
  ["Other", "Other operational cost"],
] as const;

type EntryMode = "expense" | "advance";

/** Expense / employee advance switch (the advance mode is the Admin's). */
function ModeSwitch({ mode, onMode }: { mode: EntryMode; onMode: (m: EntryMode) => void }) {
  return (
    <div role="radiogroup" aria-label="Entry type" className="inline-flex rounded-full bg-navy/[0.06] p-1 sm:col-span-2 sm:justify-self-start">
      {(
        [
          ["expense", "Operational expense"],
          ["advance", "Employee advance"],
        ] as const
      ).map(([v, l]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={mode === v}
          onClick={() => onMode(v)}
          className={cn("focus-ring h-10 rounded-full sm:h-9 px-4 text-sm font-semibold", mode === v ? "bg-white text-navy shadow-lift" : "text-muted hover:text-ink")}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function ExpenseEntry() {
  const { user } = useAuth();
  const [mode, setMode] = useState<EntryMode>("expense");
  if (user?.role === "Admin" && mode === "advance") return <AdvanceEntry onMode={setMode} />;
  return <OperationalExpenseEntry modeSwitch={user?.role === "Admin" ? <ModeSwitch mode={mode} onMode={setMode} /> : null} />;
}

const nextMonth = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/** Installments the server will schedule (same rule as app/payroll.py: split = ceil in paise, last capped). */
function previewSchedule(amount: number, type: ScheduleType, fixed: number, count: number, start: string) {
  let left = Math.round(amount * 100);
  const per = type === "fixed" ? Math.round(fixed * 100) : type === "split" ? Math.ceil(left / Math.max(count, 1)) : left;
  const out: { month: string; amount: number }[] = [];
  let month = start;
  while (left > 0 && per > 0 && out.length < 60) {
    const due = Math.min(per, left);
    out.push({ month, amount: due / 100 });
    left -= due;
    month = nextMonth(month);
  }
  return out;
}

function AdvanceEntry({ onMode }: { onMode: (m: EntryMode) => void }) {
  const toast = useToast();
  const workers = useApi<{ data: Worker[] }>("/api/workers?status=active");
  const [workerId, setWorkerId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIST);
  const [note, setNote] = useState("");
  const [schedule, setSchedule] = useState<ScheduleType>("full");
  const [fixed, setFixed] = useState("");
  const [count, setCount] = useState("3");
  const [start, setStart] = useState("");
  const [busy, setBusy] = useState(false);
  const worker = workers.data?.data.find((w) => String(w.id) === workerId);
  const firstMonth = start || nextMonth(date.slice(0, 7));
  const plan = useMemo(
    () => (Number(amount) > 0 ? previewSchedule(Number(amount), schedule, Number(fixed), Math.trunc(Number(count)), firstMonth) : []),
    [amount, schedule, fixed, count, firstMonth],
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!worker) return toast("Choose a worker", "error");
    if (!(n > 0)) return toast("Enter an amount above ₹ 0", "error");
    setBusy(true);
    try {
      const r = await api<{ message: string }>("/api/payroll/advances", {
        method: "POST",
        body: {
          worker_id: worker.id,
          amount: n,
          date,
          note: note.trim(),
          schedule_type: schedule,
          installment_amount: schedule === "fixed" ? Number(fixed) : undefined,
          installment_count: schedule === "split" ? Number(count) : undefined,
          start_month: firstMonth,
        },
      });
      toast(r.message);
      setAmount("");
      setNote("");
      setFixed("");
      workers.reload();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <EntryCard
      i={3}
      icon={<HandCoins aria-hidden />}
      title="Give an employee advance"
      sub="Cash out against future salary. It isn't counted as an expense in profit; it's recovered through Payroll, where each deduction is confirmed."
      onSubmit={submit}
      busy={busy}
      submitLabel="Record advance"
      className="xl:col-span-2"
    >
      <ModeSwitch mode="advance" onMode={onMode} />
      <Field
        label="Worker"
        className="sm:col-span-2"
        hint={worker ? `Monthly salary ${inr(worker.monthly_salary)} · pending advance ${inr(worker.pending_advance)}` : workers.error ?? "Active workers only."}
      >
        {(p) => (
          <Select {...p} required value={workerId} onChange={(e) => setWorkerId(e.target.value)}>
            <option value="">{workers.loading ? "Loading workers…" : "Choose a worker"}</option>
            {workers.data?.data.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} — salary {inr(w.monthly_salary)}, pending {inr(w.pending_advance)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Amount (₹)">{(p) => <Input {...p} type="number" min="0.01" step="0.01" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
      <Field label="Date">{(p) => <Input {...p} type="date" required value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} />}</Field>
      <Field label="Deduction schedule">
        {(p) => (
          <Select {...p} value={schedule} onChange={(e) => setSchedule(e.target.value as ScheduleType)}>
            <option value="full">Full deduction at the next payroll</option>
            <option value="fixed">Fixed amount per month</option>
            <option value="split">Split over a number of months</option>
          </Select>
        )}
      </Field>
      {schedule === "fixed" ? (
        <Field label="Deduct per month (₹)">{(p) => <Input {...p} type="number" min="0.01" step="0.01" required value={fixed} onChange={(e) => setFixed(e.target.value)} />}</Field>
      ) : schedule === "split" ? (
        <Field label="Number of months">{(p) => <Input {...p} type="number" min="1" max="60" step="1" required value={count} onChange={(e) => setCount(e.target.value)} />}</Field>
      ) : (
        <div className="hidden sm:block" />
      )}
      <Field label="First deduction month" hint="Defaults to the month after the advance.">
        {(p) => <Input {...p} type="month" min={date.slice(0, 7)} value={firstMonth} onChange={(e) => setStart(e.target.value)} />}
      </Field>
      <Field label="Note (optional)">{(p) => <Textarea {...p} rows={1} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      {plan.length > 0 && (
        <p className="text-sm text-muted sm:col-span-2" aria-live="polite">
          Planned: {plan.slice(0, 4).map((x) => `${x.month} ${inr(x.amount)}`).join(" · ")}
          {plan.length > 4 ? ` · … ${plan.length} months` : ""}. Each month still needs your confirmation in Payroll.
        </p>
      )}
    </EntryCard>
  );
}

function OperationalExpenseEntry({ modeSwitch }: { modeSwitch: ReactNode }) {
  const toast = useToast();
  const [type, setType] = useState("Electricity");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayIST);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount);
    if (!(n > 0)) return toast("Enter an amount above ₹ 0", "error");
    setBusy(true);
    try {
      await api("/api/expenses", { method: "POST", body: { type, amount: n, date, description: description.trim() } });
      toast(`Recorded ${inr(n)} ${type} expense`);
      setAmount("");
      setDescription("");
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <EntryCard i={3} icon={<Receipt aria-hidden />} title="Record an expense" sub="Operational costs count against monthly profit." onSubmit={submit} busy={busy} submitLabel="Record expense" className="xl:col-span-2">
      {modeSwitch}
      <Field label="Category">
        {(p) => (
          <Select {...p} value={type} onChange={(e) => setType(e.target.value)}>
            {EXPENSE_TYPES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Amount (₹)">{(p) => <Input {...p} type="number" min="0.01" step="0.01" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
      <Field label="Date">{(p) => <Input {...p} type="date" required value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} />}</Field>
      <Field label="Description (optional)">{(p) => <Textarea {...p} rows={1} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
    </EntryCard>
  );
}

/* ── Plant log (Admin) ─────────────────────────────────────────────────────── */

const STATUSES = ["Planned", "In-Progress", "Completed"] as const;
const missingOutputs = (b: Batch) =>
  b.status === "Completed" && (b.oil_output == null || b.carbon_output == null || b.steel_output == null || toNum(b.oil_output) + toNum(b.carbon_output) + toNum(b.steel_output) <= 0);
const numOrNull = (s: string) => (s.trim() === "" ? null : Number(s));

/** Admin-only plant controls: batch log and open batches, tyre intake, dispatch. */
export function PlantLog() {
  const batches = useApi<{ data: Batch[] }>("/api/batches");
  const [editing, setEditing] = useState<Batch | null>(null);
  return (
    <section aria-labelledby="plant-log" className="mt-8">
      <h2 id="plant-log" className="mb-1 text-xl font-extrabold tracking-tight text-navy">
        Plant log
      </h2>
      <p className="mb-4 text-sm text-muted">Record batches, tyre intake and dispatches. Only the Admin can make these entries.</p>
      <div className="grid gap-4 xl:grid-cols-2">
        <BatchEntry key={editing?.id ?? "new"} editing={editing} onDone={() => setEditing(null)} batches={batches} />
        <OpenBatches
          batches={batches}
          onEdit={(b) => {
            setEditing(b);
            document.getElementById("batch-entry")?.scrollIntoView({ behavior: "smooth", block: "center" });
          }}
        />
        <IntakeEntry />
        <DispatchEntry />
      </div>
    </section>
  );
}

type BatchesState = ReturnType<typeof useApi<{ data: Batch[] }>>;

const blankBatch = () => ({ batch_number: "", date: todayIST(), input_tyres: "", oil: "", carbon: "", steel: "", gas: "", status: "Completed" as string });
const batchForm = (b: Batch) => {
  const s = (v: unknown) => (v == null ? "" : String(v));
  return { batch_number: b.batch_number, date: String(b.date).slice(0, 10), input_tyres: s(b.input_tyres), oil: s(b.oil_output), carbon: s(b.carbon_output), steel: s(b.steel_output), gas: s(b.gas_output), status: b.status };
};

/** Remounted (key) when another batch is picked, so the form starts from that batch. */
function BatchEntry({ batches, editing, onDone }: { batches: BatchesState; editing: Batch | null; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState(() => (editing ? batchForm(editing) : blankBatch()));
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const reset = () => {
    setF(blankBatch());
    onDone();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const outputs = { oil_output: numOrNull(f.oil), carbon_output: numOrNull(f.carbon), steel_output: numOrNull(f.steel), gas_output: numOrNull(f.gas) };
    if (f.status === "Completed" && [outputs.oil_output, outputs.carbon_output, outputs.steel_output].some((v) => v === null))
      return toast("A Completed batch needs oil, carbon and steel outputs (enter 0 where there was none).", "error");
    const body: Record<string, unknown> = { date: f.date, input_tyres: Number(f.input_tyres), status: f.status };
    for (const [k, v] of Object.entries(outputs)) if (v !== null) body[k] = v;
    setBusy(true);
    try {
      const res = editing
        ? await api<{ warnings?: string[] }>(`/api/batches/${editing.id}`, { method: "PUT", body })
        : await api<{ warnings?: string[] }>("/api/batches", { method: "POST", body: { batch_number: f.batch_number.trim(), ...body } });
      toast(editing ? `Batch ${f.batch_number} updated` : `Batch ${f.batch_number} logged`);
      (res.warnings ?? []).forEach((w) => toast(`Check batch ${f.batch_number}: ${w}`, "warn"));
      reset();
      batches.reload();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const current = editing ? STATUSES.indexOf(editing.status as (typeof STATUSES)[number]) : -1;
  return (
    <div id="batch-entry" className="min-w-0 xl:row-span-2">
      <EntryCard
        i={0}
        icon={<Factory aria-hidden />}
        title={editing ? `Update batch ${editing.batch_number}` : "Log a batch"}
        sub="Status only moves forward: Planned → In-Progress → Completed."
        onSubmit={submit}
        busy={busy}
        submitLabel={editing ? "Save batch" : "Log batch"}
        className="h-full"
      >
        <Field label="Batch number">{(p) => <Input {...p} required disabled={!!editing} value={f.batch_number} onChange={set("batch_number")} placeholder="e.g. B-2026-118" />}</Field>
        <Field label="Date">{(p) => <Input {...p} type="date" required value={f.date} max={todayIST()} onChange={set("date")} />}</Field>
        <Field label="Tyres input (kg)">{(p) => <Input {...p} type="number" min="1" step="any" required value={f.input_tyres} onChange={set("input_tyres")} />}</Field>
        <Field label="Status">
          {(p) => (
            <Select {...p} value={f.status} onChange={set("status")}>
              {STATUSES.map((s, k) => (
                <option key={s} value={s} disabled={k < current}>
                  {s}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Oil (L)">{(p) => <Input {...p} type="number" min="0" step="any" value={f.oil} onChange={set("oil")} />}</Field>
        <Field label="Carbon black (kg)">{(p) => <Input {...p} type="number" min="0" step="any" value={f.carbon} onChange={set("carbon")} />}</Field>
        <Field label="Steel (kg)">{(p) => <Input {...p} type="number" min="0" step="any" value={f.steel} onChange={set("steel")} />}</Field>
        <Field label="Gas (m³, optional)">{(p) => <Input {...p} type="number" min="0" step="any" value={f.gas} onChange={set("gas")} />}</Field>
        {editing && (
          <div className="sm:col-span-2">
            <Button variant="ghost" size="sm" onClick={reset}>
              Cancel editing
            </Button>
          </div>
        )}
      </EntryCard>
    </div>
  );
}

function OpenBatches({ batches, onEdit }: { batches: BatchesState; onEdit: (b: Batch) => void }) {
  const rows = (batches.data?.data ?? []).filter((b) => b.status !== "Completed" || missingOutputs(b));
  return (
    <Card i={1} title="Open batches" action={batches.loading ? <Loader2 aria-hidden className="size-4 animate-spin text-faint" /> : undefined}>
      {batches.error ? (
        <ErrorState message={batches.error} onRetry={batches.reload} />
      ) : batches.loading && !batches.data ? (
        <Skeleton className="h-28" />
      ) : !rows.length ? (
        <Empty>No open batches. Every completed batch has its outputs.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="font-semibold text-ink">{b.batch_number}</p>
                <p className="text-xs text-muted">
                  {dateShort(b.date)} · {qty(b.input_tyres, "kg")}
                  {missingOutputs(b) && <span className="ml-1 font-semibold text-amber-ink">· outputs missing</span>}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <BatchBadge status={b.status} />
                <Button variant="outline" size="sm" onClick={() => onEdit(b)}>
                  Update
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function IntakeEntry() {
  const toast = useToast();
  const [type, setType] = useState("Tyres");
  const [weight, setWeight] = useState("");
  const [date, setDate] = useState(todayIST);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/inventory", { method: "POST", body: { type: type.trim(), weight: Number(weight), date } });
      toast(`Recorded ${qty(weight, "kg")} ${type} intake`);
      setWeight("");
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <EntryCard i={2} icon={<Package aria-hidden />} title="Tyre intake" sub="Material received at the plant." onSubmit={submit} busy={busy} submitLabel="Record intake">
      <Field label="Material">{(p) => <Input {...p} required value={type} onChange={(e) => setType(e.target.value)} />}</Field>
      <Field label="Weight (kg)">{(p) => <Input {...p} type="number" min="1" step="1" required value={weight} onChange={(e) => setWeight(e.target.value)} />}</Field>
      <Field label="Received on" className="sm:col-span-2">{(p) => <Input {...p} type="date" required value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} />}</Field>
    </EntryCard>
  );
}

function DispatchEntry() {
  const toast = useToast();
  const [product, setProduct] = useState("Oil");
  const [quantity, setQuantity] = useState("");
  const [buyer, setBuyer] = useState("");
  const [date, setDate] = useState(todayIST);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/sales", { method: "POST", body: { product_type: product, quantity: Number(quantity), price_per_unit: 0, buyer: buyer.trim(), date } });
      toast(`Recorded dispatch of ${qty(quantity)} ${product} to ${buyer.trim()}`);
      setQuantity("");
      setBuyer("");
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <EntryCard i={3} icon={<Truck aria-hidden />} title="Dispatch" sub="Goods leaving the plant outside the order flow." onSubmit={submit} busy={busy} submitLabel="Record dispatch">
      <Field label="Product">
        {(p) => (
          <Select {...p} value={product} onChange={(e) => setProduct(e.target.value)}>
            <option value="Oil">Oil (L)</option>
            <option value="Carbon Black">Carbon black (kg)</option>
            <option value="Steel">Steel (kg)</option>
            <option value="Tyres">Whole / shredded tyres</option>
          </Select>
        )}
      </Field>
      <Field label="Quantity">{(p) => <Input {...p} type="number" min="1" step="1" required value={quantity} onChange={(e) => setQuantity(e.target.value)} />}</Field>
      <Field label="Buyer / destination">{(p) => <Input {...p} required value={buyer} onChange={(e) => setBuyer(e.target.value)} />}</Field>
      <Field label="Dispatched on">{(p) => <Input {...p} type="date" required value={date} max={todayIST()} onChange={(e) => setDate(e.target.value)} />}</Field>
    </EntryCard>
  );
}
