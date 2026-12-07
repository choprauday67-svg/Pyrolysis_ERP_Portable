import { AnimatePresence, motion } from "motion/react";
import { Check, Clock, Loader2, Pencil, ShieldCheck, X } from "lucide-react";
import { useId, useMemo, useState, type FormEvent } from "react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { dateShort, inr, toNum } from "@/lib/format";
import type { ListResponse, Rate, RateChange } from "@/lib/types";
import { cn } from "@/lib/utils";
import { unitFor } from "./orders";
import { AreaChart, Card, Empty, ErrorState, Skeleton, Trend, useApi } from "./widgets";

/** Rates in a fixed, familiar order; anything else the Admin added follows. */
const ORDER = ["Oil", "Carbon Black", "Steel"];
const sortRates = (rows: Rate[]) =>
  [...rows].sort((a, b) => {
    const ia = ORDER.indexOf(a.product_type);
    const ib = ORDER.indexOf(b.product_type);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.product_type.localeCompare(b.product_type);
  });

const perUnit = (product: string) => {
  const u = unitFor(product);
  return u ? `per ${u}` : "per unit";
};

function changeOf(product: string, history: RateChange[] | undefined): number | null {
  const last = history?.find((h) => h.product_type === product && h.previous_price != null);
  if (!last) return null;
  const prev = toNum(last.previous_price);
  return prev ? ((toNum(last.unit_price) - prev) / prev) * 100 : null;
}

function timeAgo(v: string | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Compact card: today's rates, as set by the Admin (the prices buyers are charged). */
export function RatesCard({ i = 0, className }: { i?: number; className?: string }) {
  const rates = useApi<ListResponse<Rate>>("/api/rates");
  const history = useApi<ListResponse<RateChange>>("/api/rates/history?limit=50");
  const rows = sortRates(rates.data?.data ?? []);
  return (
    <Card
      i={i}
      className={className}
      title="Today’s rates"
      action={
        <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2.5 py-1 text-xs font-semibold text-brand-ink">
          <ShieldCheck aria-hidden className="size-3.5" />
          Set by Harit Mangal
        </span>
      }
    >
      {rates.error ? (
        <ErrorState message={rates.error} onRetry={rates.reload} />
      ) : rates.loading && !rates.data ? (
        <Skeleton className="h-40" />
      ) : rows.length === 0 ? (
        <Empty>No rates have been set yet.</Empty>
      ) : (
        <ul className="space-y-1">
          {rows.map((r) => {
            const ch = changeOf(r.product_type, history.data?.data);
            return (
              <li key={r.product_type} className="flex items-center justify-between gap-3 rounded-2xl px-2 py-2.5 hover:bg-white/50">
                <div>
                  <p className="font-semibold text-ink">{r.product_type}</p>
                  <p className="text-xs text-faint">updated {timeAgo(r.updated_at)}</p>
                </div>
                <div className="flex items-center gap-2.5">
                  <p className="whitespace-nowrap text-right">
                    <span className="text-lg font-extrabold tracking-tight text-ink">{inr(r.unit_price)}</span>
                    <span className="block text-xs text-faint">{perUnit(r.product_type)}</span>
                  </p>
                  {ch !== null && <Trend value={ch} />}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function RateEditor({ rate, onSaved }: { rate: Rate; onSaved: (message: string) => void }) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(toNum(rate.unit_price)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) {
      setError("Enter a rate above ₹ 0.");
      return;
    }
    setBusy(true);
    try {
      const res = await api<{ message: string }>("/api/rates", { method: "POST", body: { product_type: rate.product_type, unit_price: n } });
      setEditing(false);
      onSaved(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the rate.");
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => {
          setValue(String(toNum(rate.unit_price)));
          setEditing(true);
        }}
        className="focus-ring inline-flex h-10 items-center gap-1.5 rounded-full bg-navy px-4 text-sm font-semibold text-white shadow-lift hover:bg-navy-deep"
      >
        <Pencil aria-hidden className="size-3.5" />
        Change rate
      </button>
    );
  }
  return (
    <form onSubmit={submit} className="w-full">
      <label htmlFor={id} className="text-xs font-semibold text-muted">
        New rate for {rate.product_type} (₹ {perUnit(rate.product_type)})
      </label>
      <div className="mt-1.5 flex gap-2">
        <div className="relative flex-1">
          <span aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-semibold text-faint">₹</span>
          <input
            id={id}
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            max="100000"
            required
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-err` : undefined}
            className="h-11 w-full rounded-2xl border border-line-2 bg-white pl-8 pr-3 text-base font-semibold text-ink focus:border-brand focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="focus-ring grid size-11 place-items-center rounded-full bg-brand-strong text-white shadow-lift hover:bg-brand-ink disabled:opacity-60"
          aria-label={`Save the new ${rate.product_type} rate`}
        >
          {busy ? <Loader2 aria-hidden className="size-5 animate-spin" /> : <Check aria-hidden className="size-5" />}
        </button>
        <button
          type="button"
          onClick={() => {
            setEditing(false);
            setError(null);
          }}
          className="focus-ring grid size-11 place-items-center rounded-full bg-navy/[0.06] text-muted hover:text-ink"
          aria-label="Cancel"
        >
          <X aria-hidden className="size-5" />
        </button>
      </div>
      {error && (
        <p id={`${id}-err`} role="alert" className="mt-1.5 text-sm font-medium text-down">
          {error}
        </p>
      )}
      <p className="mt-1.5 text-xs text-faint">New orders are priced at this rate as soon as you save. Existing orders keep their price.</p>
    </form>
  );
}

const COLORS = ["var(--color-brand)", "var(--color-navy)", "var(--color-info)", "var(--color-amber)"];

export function RatesView() {
  const { user } = useAuth();
  const isAdmin = user?.role === "Admin";
  const rates = useApi<ListResponse<Rate>>("/api/rates");
  const history = useApi<ListResponse<RateChange>>("/api/rates/history?limit=200");
  const [toast, setToast] = useState<string | null>(null);
  const rows = sortRates(rates.data?.data ?? []);
  const changes = useMemo(() => history.data?.data ?? [], [history.data]);

  const saved = (message: string) => {
    rates.reload();
    history.reload();
    setToast(message);
    window.setTimeout(() => setToast(null), 3200);
  };

  return (
    <>
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        className="mb-6"
      >
        <h1 className="text-2xl font-extrabold tracking-tight text-navy sm:text-3xl">Rates</h1>
        <p className="mt-1.5 text-sm text-muted sm:text-base">
          {isAdmin
            ? "The prices buyers are charged. A change applies to new orders straight away and shows on every account."
            : "Current prices for our recovered materials, set by Harit Mangal Industries."}
        </p>
      </motion.div>

      {rates.error && <ErrorState message={rates.error} onRetry={rates.reload} />}
      <div className="grid gap-4 md:grid-cols-3">
        {rates.loading && !rates.data
          ? Array.from({ length: 3 }, (_, k) => <Skeleton key={k} className="h-72 rounded-[1.6rem]" />)
          : rows.map((r, k) => {
              const points = changes
                .filter((h) => h.product_type === r.product_type)
                .slice()
                .reverse()
                .map((h) => ({ label: dateShort(h.changed_at).replace(/ \d{4}$/, ""), value: toNum(h.unit_price) }));
              const ch = changeOf(r.product_type, changes);
              return (
                <Card key={r.product_type} i={k}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-[15px] font-bold text-ink">{r.product_type}</h2>
                      <p className="mt-2 text-3xl font-extrabold tracking-tight text-ink">{inr(r.unit_price)}</p>
                      <p className="text-sm text-faint">{perUnit(r.product_type)}</p>
                    </div>
                    {ch !== null && <Trend value={ch} />}
                  </div>
                  <div className="mt-4">
                    {points.length >= 2 ? (
                      <AreaChart label={`${r.product_type} rate history`} height={120} ticks={3} baseline="auto" color={COLORS[k % COLORS.length]} data={points} format={(n) => inr(n)} />
                    ) : (
                      <p className="rounded-2xl bg-navy/[0.04] px-3 py-6 text-center text-xs text-faint">The chart appears after the first change.</p>
                    )}
                  </div>
                  <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-faint">
                    <Clock aria-hidden className="size-3.5" />
                    Updated {timeAgo(r.updated_at)}
                  </p>
                  {isAdmin && (
                    <div className="mt-4 border-t border-line pt-4">
                      <RateEditor rate={r} onSaved={saved} />
                    </div>
                  )}
                </Card>
              );
            })}
      </div>

      <Card i={4} className="mt-4" title="Change history">
        {history.error ? (
          <ErrorState message={history.error} onRetry={history.reload} />
        ) : changes.length === 0 ? (
          <Empty>No changes recorded yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs font-semibold uppercase tracking-wider text-faint">
                  <th scope="col" className="py-2.5 pr-3 font-semibold">When</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Product</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">From</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">To</th>
                  {isAdmin && <th scope="col" className="py-2.5 pl-3 font-semibold">Changed by</th>}
                </tr>
              </thead>
              <tbody>
                {changes.slice(0, 25).map((h) => (
                  <tr key={h.id} className="border-b border-line last:border-0">
                    <td className="py-3 pr-3 text-muted">{timeAgo(h.changed_at)}</td>
                    <td className="px-3 py-3 font-semibold text-ink">{h.product_type}</td>
                    <td className="px-3 py-3 text-right text-muted">{h.previous_price != null ? inr(h.previous_price) : "—"}</td>
                    <td className="px-3 py-3 text-right font-semibold text-ink">{inr(h.unit_price)}</td>
                    {isAdmin && <td className="py-3 pl-3 text-muted">{h.changed_by_name ?? "—"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <AnimatePresence>
        {toast && (
          <motion.p
            role="status"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16, transition: { duration: 0.15 } }}
            className={cn(
              "fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full bg-navy px-5 py-3 text-sm font-semibold text-white shadow-pop md:bottom-8",
            )}
          >
            {toast}
          </motion.p>
        )}
      </AnimatePresence>
    </>
  );
}
