import { motion } from "motion/react";
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Boxes,
  Cable,
  CircleGauge,
  Droplets,
  Factory,
  Flame,
  Gauge,
  Info,
  Layers,
  PiggyBank,
  ReceiptIndianRupee,
  Recycle,
  TrendingUp,
  Trophy,
  ShoppingCart,
  Wallet,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { buttonVariants } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";
import { dateShort, inr, inrCompact, pct, qty, toNum } from "@/lib/format";
import type { Booking, DashboardStats, ListResponse, PeriodRow, ProductionKpis } from "@/lib/types";
import { RatesCard } from "./rates";
import { cn } from "@/lib/utils";
import { OrdersTable } from "./orders";
import { AreaChart, Card, Empty, ErrorState, KpiTile, LevelBar, Ring, Skeleton, useApi, type Point } from "./widgets";

/* ── Helpers ───────────────────────────────────────────────────────────────── */

/** "12/6/2026" (server's M/D/YYYY) or "2026-12-06" → "6 Dec". */
function shortDay(s: string): string {
  const mdY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  const d = mdY ? new Date(Number(mdY[3]), Number(mdY[1]) - 1, Number(mdY[2])) : new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function monthLabel(period: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) return period;
  return new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export function PageHeader({ title, sub, action }: { title: string; sub?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
      className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"
    >
      <div>
        <h1 className="text-balance text-2xl font-extrabold tracking-tight text-navy sm:text-3xl">{title}</h1>
        {sub && <p className="mt-1.5 text-sm text-muted sm:text-base">{sub}</p>}
      </div>
      {action}
    </motion.div>
  );
}

const PRODUCTS = [
  { key: "oil", name: "Pyrolysis Oil", unit: "L", icon: Droplets, color: "var(--color-brand)" },
  { key: "carbon", name: "Carbon Black", unit: "kg", icon: Layers, color: "var(--color-navy)" },
  { key: "steel", name: "Steel Wire", unit: "kg", icon: Cable, color: "var(--color-info)" },
  { key: "gas", name: "Gas", unit: "", icon: Flame, color: "var(--color-amber)" },
] as const;

function LoadingGrid() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true" aria-label="Loading">
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-36 rounded-[1.6rem]" />
      ))}
      <Skeleton className="h-72 rounded-[1.6rem] sm:col-span-2 xl:col-span-3" />
      <Skeleton className="h-72 rounded-[1.6rem]" />
    </div>
  );
}

/* ── Admin / Accountant overview ───────────────────────────────────────────── */

export function OverviewView() {
  const { user } = useAuth();
  const stats = useApi<DashboardStats>("/api/dashboard/stats");
  const orders = useApi<ListResponse<Booking>>("/api/bookings/all");
  const first = user?.name?.split(/\s+/)[0] ?? "";

  const header = (
    <PageHeader
      title={`${greeting()}${first ? `, ${first}` : ""}`}
      sub={new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
      action={
        <Link
          to="/dashboard/orders"
          className="focus-ring inline-flex h-11 items-center gap-2 self-start rounded-full bg-navy px-5 text-sm font-semibold text-white shadow-lift hover:bg-navy-deep"
        >
          Review orders
          <ArrowRight aria-hidden className="size-4" />
        </Link>
      }
    />
  );

  if (stats.loading && !stats.data) return (<>{header}<LoadingGrid /></>);
  if (stats.error || !stats.data) return (<>{header}<ErrorState message={stats.error ?? "No data"} onRetry={stats.reload} /></>);

  const { summary: s, alerts, charts, strategy } = stats.data;
  const oil: Point[] = [...charts.oilTrends].reverse().map((d) => ({ label: shortDay(d.date), value: toNum(d.quantity) }));
  const eff: Point[] = [...charts.efficiencyTrends].reverse().map((d) => ({ label: shortDay(d.date), value: toNum(d.efficiency) }));
  const stock = { oil: s.currentOilStock, carbon: s.currentCarbonStock, steel: s.currentSteelStock, gas: s.currentGasStock };
  const limits: Partial<Record<string, number>> = { oil: alerts.thresholds.OIL, carbon: alerts.thresholds.CARBON };
  const pendingApproval = (orders.data?.data ?? []).filter((o) => o.status === "Pending Approval" || o.payment_status === "Pending Verification").length;

  return (
    <>
      {header}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile
          i={0}
          icon={<ReceiptIndianRupee />}
          label="Net sales"
          value={s.netSales}
          format={inrCompact}
          title={inr(s.netSales)}
          sub={<>GST output {inrCompact(s.gstOutput)} · Gross billed {inrCompact(s.grossBilled)}</>}
        />
        <KpiTile
          i={1}
          tone="info"
          icon={<Wallet />}
          label="Collected"
          value={s.collected}
          format={inrCompact}
          title={inr(s.collected)}
          sub={<>Receivables <span className="font-semibold text-ink">{inrCompact(s.receivables)}</span></>}
        />
        <KpiTile
          i={2}
          tone={s.netProfit >= 0 ? "brand" : "amber"}
          icon={<PiggyBank />}
          label="Net profit"
          value={s.netProfit}
          format={inrCompact}
          title={inr(s.netProfit)}
          sub={<>Expenses {inrCompact(s.totalExpenses)}</>}
        />
        <KpiTile
          i={3}
          tone="amber"
          icon={<Gauge />}
          label="Average oil yield"
          value={toNum(s.avgEfficiency)}
          format={(n) => pct(n, 2)}
          sub="Oil output per tyre input, completed batches"
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card i={4} className="xl:col-span-2" title="Oil output, latest batches" action={<span className="text-xs font-semibold text-faint">litres per batch</span>}>
          <AreaChart label="Oil output per batch" data={oil} format={(n) => qty(n, "L", 0)} />
        </Card>
        <Card
          i={5}
          title="Alerts"
          action={
            alerts.list.length > 0 ? (
              <span className="rounded-full bg-down-soft px-2.5 py-1 text-xs font-bold text-down">{alerts.list.length}</span>
            ) : undefined
          }
        >
          {alerts.list.length === 0 ? (
            <Empty>All clear: stock, invoices and production look normal.</Empty>
          ) : (
            <ul className="space-y-2">
              {alerts.list.map((a, k) => (
                <li key={`${a.type}-${k}`} className="flex gap-3 rounded-2xl bg-white/55 p-3">
                  <span
                    className={cn(
                      "grid size-8 shrink-0 place-items-center rounded-xl",
                      ["INVOICE", "PAYMENT"].includes(a.type) ? "bg-warn-soft text-warn" : "bg-down-soft text-down",
                    )}
                  >
                    {["INVOICE", "PAYMENT"].includes(a.type) ? <Info aria-hidden className="size-4" /> : <AlertTriangle aria-hidden className="size-4" />}
                  </span>
                  <p className="text-sm leading-snug text-ink">{a.message}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Card i={6} title="Stock on hand" action={<Link to="/dashboard/production" className="focus-ring rounded text-sm font-semibold text-brand-ink hover:underline">Production</Link>}>
          <ul className="space-y-4">
            <li>
              <div className="mb-1.5 flex items-center justify-between text-sm">
                <span className="inline-flex items-center gap-2 font-semibold text-ink">
                  <Recycle aria-hidden className="size-4 text-faint" />
                  Raw tyres
                </span>
                <span className="font-bold text-ink">{qty(s.currentStock, "kg")}</span>
              </div>
              <LevelBar value={toNum(s.currentStock)} threshold={alerts.thresholds.TYRE} color="var(--color-amber)" />
            </li>
            {PRODUCTS.map((p) => (
              <li key={p.key}>
                <div className="mb-1.5 flex items-center justify-between text-sm">
                  <span className="inline-flex items-center gap-2 font-semibold text-ink">
                    <p.icon aria-hidden className="size-4 text-faint" />
                    {p.name}
                  </span>
                  <span className="font-bold text-ink">{qty(stock[p.key], p.unit, 0)}</span>
                </div>
                <LevelBar value={toNum(stock[p.key])} threshold={limits[p.key]} color={p.color} />
                <p className="mt-1 text-xs text-faint">Produced to date {qty(s.totalProduction[p.key], p.unit)}</p>
              </li>
            ))}
          </ul>
          {s.tyreDataGap > 0 && (
            <p className="mt-4 rounded-2xl bg-warn-soft px-3 py-2 text-xs font-medium text-warn">
              Tyre data gap: {qty(s.tyreDataGap, "kg")} consumed without a recorded purchase.
            </p>
          )}
        </Card>

        <Card i={7} title="Top buyers">
          {strategy.topBuyers.length === 0 ? (
            <Empty>No sales recorded yet.</Empty>
          ) : (
            <ol className="space-y-1">
              {strategy.topBuyers.map((b, k) => (
                <li key={b.buyer} className="flex items-center gap-3 rounded-2xl px-2 py-2 hover:bg-white/50">
                  <span
                    className={cn(
                      "grid size-8 shrink-0 place-items-center rounded-full text-xs font-extrabold",
                      k === 0 ? "bg-amber text-navy" : "bg-navy/[0.07] text-muted",
                    )}
                  >
                    {k === 0 ? <Trophy aria-hidden className="size-4" /> : k + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-ink">{b.buyer}</p>
                    <p className="text-xs text-faint">{qty(b.total_output)} units · avg {inr(b.avg_price)}</p>
                  </div>
                  <p className="font-bold text-ink" title={inr(b.total_profit)}>{inrCompact(b.total_profit)}</p>
                </li>
              ))}
            </ol>
          )}
          {strategy.recommendedAction !== "N/A" && (
            <p className="mt-4 flex gap-2 rounded-2xl bg-brand-soft px-3 py-2.5 text-sm font-medium text-brand-ink">
              <TrendingUp aria-hidden className="mt-0.5 size-4 shrink-0" />
              {strategy.recommendedAction}
            </p>
          )}
        </Card>

        <RatesCard i={8} className="lg:col-span-2 xl:col-span-1" />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card i={9} title="Oil yield trend" action={<span className="text-xs font-semibold text-faint">% of tyre input</span>}>
          <AreaChart label="Oil yield per batch" data={eff} height={180} color="var(--color-amber)" format={(n) => pct(n, 2)} />
        </Card>
        <Card
          i={10}
          className="xl:col-span-2"
          title="Recent orders"
          action={
            <Link to="/dashboard/orders" className="focus-ring inline-flex items-center gap-1 rounded text-sm font-semibold text-brand-ink hover:underline">
              {pendingApproval > 0 ? `${pendingApproval} awaiting review · ` : ""}View all
              <ArrowRight aria-hidden className="size-4" />
            </Link>
          }
        >
          {orders.error ? (
            <ErrorState message={orders.error} onRetry={orders.reload} />
          ) : orders.loading && !orders.data ? (
            <Skeleton className="h-48" />
          ) : (
            <OrdersTable orders={orders.data?.data ?? []} showCustomer limit={6} controls={false} onChanged={orders.reload} />
          )}
        </Card>
      </div>
    </>
  );
}

/* ── Orders ────────────────────────────────────────────────────────────────── */

export function OrdersView({ mine }: { mine: boolean }) {
  const res = useApi<ListResponse<Booking>>(mine ? "/api/bookings/my" : "/api/bookings/all");
  const [params] = useSearchParams();
  const initialOpen = Number(params.get("order")) || null;
  const list = res.data?.data ?? [];
  const open = list.filter((o) => ["Pending Payment", "Pending Approval", "Accepted", "Processing"].includes(o.status)).length;
  return (
    <>
      <PageHeader
        title={mine ? "My orders" : "Orders"}
        sub={
          res.data
            ? `${list.length} order${list.length === 1 ? "" : "s"} · ${open} open`
            : mine
              ? "Your orders with Harit Mangal Industries"
              : "Every buyer order, newest first"
        }
        action={
          mine ? (
            <Link to="/dashboard/new-order" className={buttonVariants()}>
              <ShoppingCart aria-hidden />
              Place an order
            </Link>
          ) : undefined
        }
      />
      <Card>
        {res.error ? (
          <ErrorState message={res.error} onRetry={res.reload} />
        ) : res.loading && !res.data ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading orders">
            {Array.from({ length: 6 }, (_, k) => (
              <Skeleton key={k} className="h-12" />
            ))}
          </div>
        ) : (
          <OrdersTable orders={list} showCustomer={!mine} onChanged={res.reload} initialOpen={initialOpen} />
        )}
      </Card>
    </>
  );
}

/* ── Production ────────────────────────────────────────────────────────────── */

function TotalsCard({ title, t, i }: { title: string; t: ProductionKpis["today"]; i: number }) {
  return (
    <Card i={i} title={title} action={<span className="text-xs font-semibold text-faint">{t.batches} batch{t.batches === 1 ? "" : "es"}</span>}>
      <dl className="grid grid-cols-2 gap-3">
        {PRODUCTS.map((p) => (
          <div key={p.key} className="rounded-2xl bg-white/55 p-3">
            <dt className="inline-flex items-center gap-1.5 text-xs font-semibold text-faint">
              <p.icon aria-hidden className="size-3.5" />
              {p.name}
            </dt>
            <dd className="mt-1 text-lg font-extrabold tracking-tight text-ink">{qty(t[p.key], p.unit)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm text-muted">
        Tyres processed <span className="font-semibold text-ink">{qty(t.tyres, "kg")}</span>
      </p>
    </Card>
  );
}

export function ProductionView() {
  const res = useApi<ProductionKpis>("/api/dashboard/production-kpis");
  const header = <PageHeader title="Production" sub="Completed batches, stock and plant utilisation." />;
  if (res.loading && !res.data) return (<>{header}<LoadingGrid /></>);
  if (res.error || !res.data) return (<>{header}<ErrorState message={res.error ?? "No data"} onRetry={res.reload} /></>);
  const k = res.data;
  const daily: Point[] = [...k.daily].reverse().map((d: PeriodRow) => ({ label: shortDay(d.period), value: toNum(d.oil) }));
  const limits: Partial<Record<string, number>> = { oil: k.thresholds.oil, carbon: k.thresholds.carbon };

  return (
    <>
      {header}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile i={0} icon={<Droplets />} label="Oil produced, all time" value={k.allTime.oil} format={(n) => qty(n, "L", 0)} sub={`${k.allTime.batches} completed batches`} />
        <KpiTile i={1} tone="navy" icon={<Recycle />} label="Tyres processed" value={k.allTime.tyres} format={(n) => qty(n, "kg", 0)} sub="All completed batches" />
        <KpiTile i={2} tone="amber" icon={<CircleGauge />} label="Average oil yield" value={k.efficiency} format={(n) => pct(n, 2)} sub="Oil output per tyre input" />
        <KpiTile i={3} tone="info" icon={<Boxes />} label="Raw tyre stock" value={k.stock.tyres} format={(n) => qty(n, "kg", 0)} sub={`Low-stock level ${qty(k.thresholds.tyres, "kg")}`} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card i={4} className="xl:col-span-2" title="Daily oil output, last 30 days" action={<span className="text-xs font-semibold text-faint">litres</span>}>
          <AreaChart label="Daily oil output" data={daily} format={(n) => qty(n, "L", 0)} />
        </Card>
        <Card i={5} title="Batch utilisation">
          <div className="flex flex-col items-center gap-5 sm:flex-row xl:flex-col">
            <Ring value={k.utilization.percentage} label="completed" />
            <dl className="grid w-full grid-cols-3 gap-2 text-center">
              {[
                ["Completed", k.utilization.completed, "text-up"],
                ["In progress", k.utilization.inProgress, "text-info"],
                ["Planned", k.utilization.planned, "text-amber-ink"],
              ].map(([label, v, tone]) => (
                <div key={label as string} className="flex flex-col-reverse rounded-2xl bg-white/55 p-3">
                  <dt className="text-xs font-semibold text-faint">{label as string}</dt>
                  <dd className={cn("text-xl font-extrabold", tone as string)}>{v as number}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <TotalsCard i={6} title="Today" t={k.today} />
        <TotalsCard i={7} title="This month" t={k.thisMonth} />
        <Card i={8} title="Stock on hand">
          <ul className="space-y-4">
            {PRODUCTS.map((p) => (
              <li key={p.key}>
                <div className="mb-1.5 flex items-center justify-between text-sm">
                  <span className="inline-flex items-center gap-2 font-semibold text-ink">
                    <p.icon aria-hidden className="size-4 text-faint" />
                    {p.name}
                  </span>
                  <span className="font-bold text-ink">{qty(k.stock[p.key], p.unit, 0)}</span>
                </div>
                <LevelBar value={toNum(k.stock[p.key])} threshold={limits[p.key]} color={p.color} />
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card i={9} className="mt-4" title="Monthly output" action={<Factory aria-hidden className="size-4 text-faint" />}>
        {k.monthly.length === 0 ? (
          <Empty>No completed batches yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs font-semibold uppercase tracking-wider text-faint">
                  <th scope="col" className="py-2.5 pr-3 font-semibold">Month</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Batches</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Tyres</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Oil</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Carbon black</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Steel</th>
                  <th scope="col" className="py-2.5 pl-3 text-right font-semibold">Oil yield</th>
                </tr>
              </thead>
              <tbody>
                {k.monthly.map((m) => (
                  <tr key={m.period} className="border-b border-line last:border-0">
                    <th scope="row" className="py-3 pr-3 font-bold text-ink">{monthLabel(m.period)}</th>
                    <td className="px-3 py-3 text-right text-muted">{m.batches}</td>
                    <td className="px-3 py-3 text-right text-muted">{qty(m.tyres, "kg")}</td>
                    <td className="px-3 py-3 text-right font-semibold text-ink">{qty(m.oil, "L")}</td>
                    <td className="px-3 py-3 text-right text-muted">{qty(m.carbon, "kg")}</td>
                    <td className="px-3 py-3 text-right text-muted">{qty(m.steel, "kg")}</td>
                    <td className="py-3 pl-3 text-right text-muted">{m.avg_yield != null ? pct(m.avg_yield, 2) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

/* ── Buyer home ────────────────────────────────────────────────────────────── */

export function BuyerHome() {
  const { user } = useAuth();
  const orders = useApi<ListResponse<Booking>>("/api/bookings/my");
  const list = orders.data?.data ?? [];
  const spent = list.filter((o) => !["Rejected", "Cancelled"].includes(o.status)).reduce((s, o) => s + toNum(o.grand_total), 0);
  const open = list.filter((o) => ["Pending Payment", "Pending Approval", "Accepted", "Processing"].includes(o.status)).length;
  const last = list[0];
  return (
    <>
      <PageHeader title={`${greeting()}${user?.name ? `, ${user.name}` : ""}`} sub="Your orders and today’s rates." />
      <div className="grid gap-4 sm:grid-cols-3">
        <KpiTile i={0} icon={<Boxes />} label="Orders placed" value={list.length} format={(n) => String(Math.round(n))} sub={`${open} open`} />
        <KpiTile i={1} tone="info" icon={<Banknote />} label="Order value" value={spent} format={inrCompact} title={inr(spent)} sub="Excluding rejected and cancelled orders" />
        <KpiTile
          i={2}
          tone="amber"
          icon={<ReceiptIndianRupee />}
          label="Last order"
          value={toNum(last?.grand_total)}
          format={last ? inrCompact : () => "—"}
          sub={last ? `${last.product_type} · ${dateShort(last.created_at)}` : "No orders yet"}
        />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card i={3} className="xl:col-span-2" title="My orders">
          {orders.error ? (
            <ErrorState message={orders.error} onRetry={orders.reload} />
          ) : orders.loading && !orders.data ? (
            <Skeleton className="h-48" />
          ) : (
            <OrdersTable orders={list} showCustomer={false} limit={8} controls={false} onChanged={orders.reload} />
          )}
        </Card>
        <RatesCard i={4} />
      </div>
    </>
  );
}
