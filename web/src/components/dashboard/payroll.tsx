/**
 * Payroll / salary approval (migration 006) and the start-of-month advance alerts.
 *  - PayrollView: one month — each worker's fixed salary, the salary advances
 *    due that month and an explicit decision for each (Mark as deducted with the
 *    scheduled or an edited amount, Defer, Void). "Approve salary" stays
 *    disabled until every due advance is resolved; an approved month is locked.
 *    Approval records the gross salary once as a 'Labor' expense (server-side).
 *    PDF / Excel exports for Admin and Accountant; actions are Admin-only.
 *  - PayrollNoticesProvider + PayrollBanner + PayrollBell: from the 1st of the
 *    month, the Admin sees the advances due this month that nobody has
 *    reviewed yet, with a link to the review. Nothing is deducted silently.
 */
import { AnimatePresence, motion } from "motion/react";
import { Bell, CheckCircle2, ChevronRight, FileSpreadsheet, FileText, HandCoins, Lock, RotateCcw, SkipForward, Trash2, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { dateShort, inr, toNum } from "@/lib/format";
import type { PayrollItem, PayrollMonth, PayrollNotices, PayrollRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { DownloadButton, errText, Input, Spinner, todayIST, useConfirm, useToast } from "./kit";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, Skeleton, useApi } from "./widgets";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLabel = (m: string) => {
  const [y, mm] = m.split("-").map(Number);
  return mm >= 1 && mm <= 12 ? `${MONTHS[mm - 1]} ${y}` : m;
};
const SCHEDULE_LABEL = { full: "Full at next payroll", fixed: "Fixed per month", split: "Split over months" } as const;

/* ── Notifications (Admin) ─────────────────────────────────────────────────── */

interface NoticeState {
  data: PayrollNotices | undefined;
  reload: () => void;
}
const NoticeCtx = createContext<NoticeState>({ data: undefined, reload: () => {} });
export const usePayrollNotices = () => useContext(NoticeCtx);

/** Loads this month's unreviewed advances once for the banner and the bell (Admin only). */
export function PayrollNoticesProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [data, setData] = useState<PayrollNotices>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const ctl = new AbortController();
    api<PayrollNotices>("/api/payroll/notifications", { signal: ctl.signal })
      .then(setData)
      .catch(() => {
        /* the alert is a convenience; the Payroll page shows errors */
      });
    return () => ctl.abort();
  }, [enabled, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return <NoticeCtx.Provider value={{ data: enabled ? data : undefined, reload }}>{children}</NoticeCtx.Provider>;
}

const reviewLink = (period: string) => `/dashboard/payroll?month=${period}`;

export function PayrollBanner() {
  const { data } = usePayrollNotices();
  const [hidden, setHidden] = useState<string | null>(null);
  if (!data || data.count === 0 || hidden === `${data.period}:${data.count}`) return null;
  const total = data.items.reduce((a, i) => a + toNum(i.installment_due), 0);
  return (
    <motion.div
      role="status"
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      className="mb-6 flex flex-col gap-3 rounded-[1.6rem] border border-amber/40 bg-warn-soft p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-amber/25 text-amber-ink">
          <HandCoins aria-hidden className="size-5" />
        </span>
        <div>
          <p className="font-bold text-ink">
            {data.count} salary advance{data.count === 1 ? "" : "s"} due in {monthLabel(data.period)} need{data.count === 1 ? "s" : ""} review
          </p>
          <p className="text-sm text-muted">
            {inr(total)} scheduled. Mark each as deducted, defer it or void it before approving salaries — nothing is deducted automatically.
          </p>
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        <Link to={reviewLink(data.period)} className="focus-ring inline-flex h-11 items-center gap-1.5 rounded-full bg-navy px-5 text-sm font-semibold text-white shadow-lift hover:bg-navy-deep">
          Review payroll
          <ChevronRight aria-hidden className="size-4" />
        </Link>
        <Button variant="ghost" size="icon" aria-label="Hide until something changes" onClick={() => setHidden(`${data.period}:${data.count}`)}>
          <X aria-hidden />
        </Button>
      </div>
    </motion.div>
  );
}

export function PayrollBell() {
  const { data } = usePayrollNotices();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const count = data?.count ?? 0;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={count ? `Notifications: ${count} salary advance${count === 1 ? "" : "s"} to review` : "Notifications"}
        className="focus-ring relative grid size-11 place-items-center rounded-full bg-white/70 text-ink shadow-lift hover:bg-white"
      >
        <Bell aria-hidden className="size-5" />
        {count > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-down px-1 text-[11px] font-bold leading-5 text-white">{count}</span>
        )}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Notifications"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, transition: { duration: 0.12 } }}
            className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-[min(22rem,calc(100vw-1.5rem))] origin-top-right rounded-3xl bg-surface p-2 shadow-pop"
          >
            <p className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-faint">{data ? `Payroll · ${monthLabel(data.period)}` : "Payroll"}</p>
            {!count ? (
              <p className="px-3 py-4 text-sm text-muted">No salary advances waiting for review.</p>
            ) : (
              <ul className="max-h-80 overflow-y-auto">
                {data!.items.map((i) => (
                  <li key={i.advance_id}>
                    <Link to={reviewLink(data!.period)} onClick={() => setOpen(false)} className="focus-ring block rounded-2xl px-3 py-2.5 hover:bg-navy/[0.05]">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-ink">{i.worker_name}</span>
                        <span className="whitespace-nowrap text-sm font-bold tabular-nums text-amber-ink">{inr(i.installment_due)}</span>
                      </span>
                      <span className="block truncate text-xs text-faint">
                        Advance of {dateShort(i.advance_date)}
                        {i.note ? ` · ${i.note}` : ""} · balance {inr(i.remaining)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <div className="my-1 h-px bg-line" />
            <Link to={reviewLink(data?.period ?? todayIST().slice(0, 7))} onClick={() => setOpen(false)} className="focus-ring flex min-h-11 items-center justify-between rounded-2xl px-3 text-sm font-semibold text-brand-ink hover:bg-brand-soft">
              Open payroll review
              <ChevronRight aria-hidden className="size-4" />
            </Link>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ── Payroll review ────────────────────────────────────────────────────────── */

function ActionBadge({ item }: { item: PayrollItem }) {
  if (item.action === "deducted")
    return <span className="inline-flex rounded-full bg-up-soft px-2.5 py-1 text-xs font-bold text-brand-ink">Deducted {inr(item.action_amount)}</span>;
  if (item.action === "deferred") return <span className="inline-flex rounded-full bg-info-soft px-2.5 py-1 text-xs font-bold text-info">Deferred</span>;
  if (item.status === "void") return <span className="inline-flex rounded-full bg-navy/[0.06] px-2.5 py-1 text-xs font-bold text-muted">Void</span>;
  return <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-1 text-xs font-bold text-amber-ink">Needs review</span>;
}

function AdvanceItem({ item, month, row, isAdmin, onChanged }: { item: PayrollItem; month: string; row: PayrollRow; isAdmin: boolean; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(String(item.installment_due ?? ""));
  const [busy, setBusy] = useState(false);
  const pending = item.action_id == null && item.status === "open";

  const run = async (fn: () => Promise<{ message?: string }>) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r.message) toast(r.message);
      setEditing(false);
      onChanged();
    } catch (err) {
      toast(errText(err), "error");
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  const deduct = () => {
    const n = Number(amount);
    if (!(n > 0)) return toast("Enter an amount above ₹ 0", "error");
    if (n > toNum(item.remaining)) return toast(`At most the remaining ${inr(item.remaining)}`, "error");
    return run(() => api(`/api/payroll/advances/${item.id}/deduct`, { method: "POST", body: { month, amount: n } }));
  };
  const defer = () => run(() => api(`/api/payroll/advances/${item.id}/defer`, { method: "POST", body: { month } }));
  const undo = () => run(() => api(`/api/payroll/advances/${item.id}/actions/${month}`, { method: "DELETE" }));
  const voidIt = async () => {
    const reason = await confirm({
      title: `Void ${row.worker.name}'s advance of ${inr(item.amount)}?`,
      body: "Use this for an advance entered by mistake. Its cash-out record is removed and it will not be deducted. This can't be undone.",
      confirmLabel: "Void advance",
      danger: true,
      reasonLabel: "Reason",
    });
    if (!reason) return;
    await run(() => api(`/api/payroll/advances/${item.id}/void`, { method: "POST", body: { reason: reason === true ? "" : reason } }));
  };

  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-navy/[0.035] p-3.5 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
          Advance of {inr(item.amount)} on {dateShort(item.advance_date)}
          <ActionBadge item={item} />
        </p>
        <p className="mt-0.5 text-xs text-muted">
          {item.note ? `${item.note} · ` : ""}
          {SCHEDULE_LABEL[item.schedule_type]}
          {item.schedule_type === "fixed" && item.installment_amount ? ` (${inr(item.installment_amount)})` : ""}
          {item.schedule_type === "split" && item.installment_count ? ` (${item.installment_count} months)` : ""} · balance {inr(item.remaining_before)} · due this month{" "}
          <strong className="text-ink">{inr(item.installment_due)}</strong>
        </p>
      </div>
      {isAdmin && !row.approved && (
        <div className="flex flex-wrap items-center gap-2">
          {pending && editing && (
            <>
              <label className="sr-only" htmlFor={`amt-${item.id}-${month}`}>
                Amount to deduct
              </label>
              <Input id={`amt-${item.id}-${month}`} type="number" min="0.01" step="0.01" max={toNum(item.remaining)} value={amount} onChange={(e) => setAmount(e.target.value)} className="h-10 w-32 sm:h-9" />
              <Button size="sm" variant="dark" disabled={busy} onClick={deduct}>
                {busy && <Spinner />}
                Confirm
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </>
          )}
          {pending && !editing && (
            <>
              <Button size="sm" variant="dark" disabled={busy} onClick={() => setEditing(true)}>
                <CheckCircle2 aria-hidden />
                Mark as deducted
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={defer}>
                <SkipForward aria-hidden />
                Defer
              </Button>
              <Button size="sm" variant="ghost" className="text-down" disabled={busy} onClick={voidIt}>
                <Trash2 aria-hidden />
                Void
              </Button>
            </>
          )}
          {item.action_id != null && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={undo}>
              {busy ? <Spinner /> : <RotateCcw aria-hidden />}
              Undo
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function WorkerPayroll({ row, month, isAdmin, i, onChanged }: { row: PayrollRow; month: string; isAdmin: boolean; i: number; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const approve = async () => {
    const ok = await confirm({
      title: `Approve ${row.worker.name}'s salary for ${monthLabel(month)}?`,
      body: (
        <>
          Salary {inr(row.gross_salary)} − advance deduction {inr(row.advance_deduction)} = net pay <strong className="text-ink">{inr(row.net_pay)}</strong>. The gross salary {inr(row.gross_salary)} is recorded as a Labour and wages expense, and the month is locked.
        </>
      ),
      confirmLabel: "Approve salary",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ message: string }>("/api/payroll/approve", { method: "POST", body: { worker_id: row.worker.id, month } });
      toast(r.message);
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  return (
    <Card i={i}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-[15px] font-bold tracking-tight text-ink">
            {row.worker.name}
            {row.worker.status === "inactive" && <span className="ml-2 text-xs font-semibold text-faint">(inactive)</span>}
          </h2>
          <p className="text-sm text-muted">{row.worker.designation || "Worker"}</p>
        </div>
        <dl className="grid grid-cols-3 gap-4 text-right text-sm">
          <div>
            <dt className="text-xs text-faint">Salary</dt>
            <dd className="font-semibold tabular-nums text-ink">{inr(row.gross_salary)}</dd>
          </div>
          <div>
            <dt className="text-xs text-faint">Advance deduction</dt>
            <dd className="font-semibold tabular-nums text-ink">{toNum(row.advance_deduction) ? `− ${inr(row.advance_deduction)}` : inr(0)}</dd>
          </div>
          <div>
            <dt className="text-xs text-faint">Net pay</dt>
            <dd className="font-extrabold tabular-nums text-navy">{inr(row.net_pay)}</dd>
          </div>
        </dl>
      </div>
      {row.items.length > 0 && (
        <ul className="mt-4 grid gap-2" aria-label={`Salary advances due for ${row.worker.name}`}>
          {row.items.map((it) => (
            <AdvanceItem key={`${it.id}-${month}-${it.action_id ?? "open"}`} item={it} month={month} row={row} isAdmin={isAdmin} onChanged={onChanged} />
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
        {row.approved ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-up-soft px-3 py-1.5 text-sm font-bold text-brand-ink">
            <Lock aria-hidden className="size-3.5" />
            Approved {row.record?.approved_at ? dateShort(row.record.approved_at) : ""} · locked
          </span>
        ) : (
          <>
            {row.pending_count > 0 && (
              <p className="text-sm text-amber-ink" id={`gate-${row.worker.id}`}>
                Resolve {row.pending_count} advance{row.pending_count === 1 ? "" : "s"} first
              </p>
            )}
            {isAdmin ? (
              <Button variant="primary" disabled={!row.can_approve || busy} aria-describedby={row.pending_count ? `gate-${row.worker.id}` : undefined} onClick={approve}>
                {busy && <Spinner />}
                Approve salary
              </Button>
            ) : (
              <span className="text-sm text-faint">Awaiting Admin approval</span>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

export function PayrollView() {
  const { user } = useAuth();
  const isAdmin = user?.role === "Admin";
  const notices = usePayrollNotices();
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get("month");
  const month = fromUrl && /^\d{4}-(0[1-9]|1[0-2])$/.test(fromUrl) ? fromUrl : todayIST().slice(0, 7);
  const state = useApi<PayrollMonth>(`/api/payroll?month=${month}`);
  const changed = () => {
    state.reload();
    notices.reload();
  };
  const t = state.data?.totals;
  return (
    <>
      <PageHeader
        title="Payroll"
        sub={isAdmin ? "Fixed monthly salaries less the salary-advance deductions you confirm." : "Fixed monthly salaries and advance deductions (read-only)."}
        action={
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm font-semibold text-ink">
              Month
              <Input type="month" value={month} onChange={(e) => e.target.value && setParams({ month: e.target.value })} className="w-44" />
            </label>
            <DownloadButton url={`/api/payroll/export/pdf?month=${month}`} name={`payroll_${month}.pdf`} size="md">
              <FileText aria-hidden />
              PDF
            </DownloadButton>
            <DownloadButton url={`/api/payroll/export/excel?month=${month}`} name={`payroll_${month}.xlsx`} size="md">
              <FileSpreadsheet aria-hidden />
              Excel
            </DownloadButton>
          </div>
        }
      />
      {t && (
        <div className="mb-4 grid gap-3 sm:grid-cols-4">
          {[
            ["Salaries", inr(t.gross_salary)],
            ["Advance deductions", inr(t.advance_deduction)],
            ["Net pay", inr(t.net_pay)],
            ["Approved", `${t.approved} of ${t.workers}`],
          ].map(([k, v]) => (
            <div key={k} className="glass rounded-[1.4rem] p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-faint">{k}</p>
              <p className="mt-1 text-lg font-extrabold tabular-nums text-navy">{v}</p>
            </div>
          ))}
        </div>
      )}
      {state.error ? (
        <ErrorState message={state.error} onRetry={state.reload} />
      ) : state.loading && !state.data ? (
        <Skeleton className="h-64" />
      ) : !state.data?.workers.length ? (
        <Empty>
          No workers on the payroll for {monthLabel(month)}.{" "}
          <Link to="/dashboard/workers" className="font-semibold text-brand-ink underline">
            Manage workers
          </Link>
        </Empty>
      ) : (
        <div className={cn("grid gap-4", state.loading && "opacity-70")}>
          {state.data.workers.map((row, i) => (
            <WorkerPayroll key={row.worker.id} row={row} month={state.data!.period} isAdmin={isAdmin} i={i} onChanged={changed} />
          ))}
        </div>
      )}
    </>
  );
}
