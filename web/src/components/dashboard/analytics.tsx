/**
 * Profit analytics (Admin, Accountant) — replaces frontend/analytics.html.
 * Reads GET /api/analytics/profit only. Per-product figures come from the
 * dispatch (sales) records with estimated costs; revenue on the dashboard is
 * net sales of issued invoices — the reconciliation table explains the gap.
 */
import { motion, useReducedMotion } from "motion/react";
import { IndianRupee, Percent, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { inr, inrCompact, qty, toNum } from "@/lib/format";
import type { ProfitAnalytics } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Table, td } from "./kit";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, KpiTile, Skeleton, useApi } from "./widgets";

const COLORS: Record<string, string> = {
  Oil: "var(--color-brand)",
  "Carbon Black": "var(--color-navy)",
  Steel: "var(--color-info)",
  "Steel Wire": "var(--color-info)",
  Gas: "var(--color-amber)",
  Tyres: "var(--color-amber)",
};
const colorOf = (p: string, k = 0) => COLORS[p] ?? ["var(--color-brand)", "var(--color-navy)", "var(--color-info)", "var(--color-amber)"][k % 4];

export function AnalyticsView() {
  const a = useApi<ProfitAnalytics>("/api/analytics/profit");
  const reduce = useReducedMotion();

  if (a.error)
    return (
      <>
        <PageHeader title="Analytics" />
        <ErrorState message={a.error} onRetry={a.reload} />
      </>
    );
  if (!a.data)
    return (
      <>
        <PageHeader title="Analytics" sub="Profit by product and how revenue reconciles." />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, k) => (
            <Skeleton key={k} className="h-36 rounded-[1.6rem]" />
          ))}
          <Skeleton className="h-80 rounded-[1.6rem] sm:col-span-2 xl:col-span-4" />
        </div>
      </>
    );

  const { metrics: m, products, highestProfitProduct: hi, lowestProfitProduct: lo, revenueContribution, reconciliation: rc } = a.data;
  const profit = toNum(m.sales_dispatch_profit);
  const margin = toNum(m.sales_dispatch_margin);
  const max = Math.max(1, ...products.flatMap((p) => [toNum(p.revenue), toNum(p.estimated_cost), Math.abs(toNum(p.profit))]));
  const contribution = [...revenueContribution].sort((x, y) => toNum(y.revenue) - toNum(x.revenue));

  return (
    <>
      <PageHeader title="Analytics" sub="Profit by product from dispatch records, and how it reconciles with invoiced revenue." />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile i={0} icon={<IndianRupee aria-hidden />} label="Dispatch revenue" value={toNum(m.sales_dispatch_revenue)} format={inrCompact} title={inr(m.sales_dispatch_revenue)} sub={`Across ${m.products_count} product type${m.products_count === 1 ? "" : "s"}`} />
        <KpiTile i={1} icon={<Wallet aria-hidden />} tone="navy" label="Estimated cost" value={toNum(m.sales_dispatch_cost)} format={inrCompact} title={inr(m.sales_dispatch_cost)} sub={`+ ${inr(m.total_expenses)} operational expenses`} />
        <KpiTile i={2} icon={profit >= 0 ? <TrendingUp aria-hidden /> : <TrendingDown aria-hidden />} tone={profit >= 0 ? "brand" : "amber"} label="Gross profit" value={profit} format={inrCompact} title={inr(profit)} sub={hi ? `Best: ${hi.product}` : undefined} />
        <KpiTile i={3} icon={<Percent aria-hidden />} tone="info" label="Margin" value={margin} format={(n) => `${n.toFixed(1)}%`} sub={margin >= 0 ? "Above breakeven" : "Below breakeven"} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card i={4} title="Revenue, cost and profit by product" className="xl:col-span-2">
          {!products.length ? (
            <Empty>No sales data yet.</Empty>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap gap-4 text-xs font-semibold text-muted">
                {[
                  ["Revenue", "bg-brand"],
                  ["Est. cost", "bg-navy/40"],
                  ["Profit", "bg-up"],
                ].map(([l, c]) => (
                  <span key={l} className="inline-flex items-center gap-1.5">
                    <span aria-hidden className={cn("size-2.5 rounded-sm", c)} />
                    {l}
                  </span>
                ))}
              </div>
              <ul className="space-y-5">
                {products.map((p, k) => (
                  <li key={p.product}>
                    <div className="mb-1.5 flex items-baseline justify-between gap-3">
                      <span className="font-bold text-ink">{p.product}</span>
                      <span className="text-xs text-faint">{qty(p.quantity)} sold</span>
                    </div>
                    {[
                      { label: "Revenue", v: toNum(p.revenue), cls: "bg-brand" },
                      { label: "Est. cost", v: toNum(p.estimated_cost), cls: "bg-navy/40" },
                      { label: "Profit", v: toNum(p.profit), cls: toNum(p.profit) >= 0 ? "bg-up" : "bg-down" },
                    ].map((bar, j) => (
                      <div key={bar.label} className="flex items-center gap-3 py-0.5">
                        <span className="w-16 shrink-0 text-xs text-faint">{bar.label}</span>
                        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-navy/[0.05]">
                          <motion.div
                            className={cn("h-full rounded-full", bar.cls)}
                            initial={{ width: reduce ? `${(Math.abs(bar.v) / max) * 100}%` : 0 }}
                            animate={{ width: `${(Math.abs(bar.v) / max) * 100}%` }}
                            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.1 + k * 0.06 + j * 0.03 }}
                          />
                        </div>
                        <span className={cn("w-28 shrink-0 text-right text-xs font-semibold tabular-nums whitespace-nowrap", bar.label === "Profit" && bar.v < 0 ? "text-down" : "text-ink")}>{inr(bar.v)}</span>
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>

        <Card i={5} title="Share of revenue">
          {!contribution.length ? (
            <Empty>No revenue yet.</Empty>
          ) : (
            <>
              <div className="flex h-4 overflow-hidden rounded-full" role="img" aria-label={contribution.map((c) => `${c.product} ${toNum(c.contribution).toFixed(1)}%`).join(", ")}>
                {contribution.map((c, k) => (
                  <motion.span
                    key={c.product}
                    style={{ background: colorOf(c.product, k) }}
                    initial={{ width: reduce ? `${toNum(c.contribution)}%` : 0 }}
                    animate={{ width: `${toNum(c.contribution)}%` }}
                    transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.2 + k * 0.05 }}
                  />
                ))}
              </div>
              <ul className="mt-4 space-y-2.5">
                {contribution.map((c, k) => (
                  <li key={c.product} className="flex items-center justify-between gap-3 text-sm">
                    <span className="inline-flex items-center gap-2 font-semibold text-ink">
                      <span aria-hidden className="size-2.5 rounded-full" style={{ background: colorOf(c.product, k) }} />
                      {c.product}
                    </span>
                    <span className="tabular-nums whitespace-nowrap text-muted">
                      {inr(c.revenue)} · <span className="font-bold text-ink">{toNum(c.contribution).toFixed(1)}%</span>
                    </span>
                  </li>
                ))}
              </ul>
              {(hi || lo) && (
                <dl className="mt-5 grid gap-2 border-t border-line pt-4 text-sm">
                  {hi && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-faint">Most profitable</dt>
                      <dd className="font-semibold text-brand-ink">
                        {hi.product} · {inr(hi.profit)}
                      </dd>
                    </div>
                  )}
                  {lo && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-faint">Least profitable</dt>
                      <dd className={cn("font-semibold", toNum(lo.profit) >= 0 ? "text-ink" : "text-down")}>
                        {lo.product} · {inr(lo.profit)}
                      </dd>
                    </div>
                  )}
                </dl>
              )}
            </>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card i={6} title="Profit breakdown">
          {!products.length ? (
            <Empty>No sales data yet.</Empty>
          ) : (
            <Table head={["Product", "Qty", "Revenue", "Cost", "Profit", "Margin"]} minWidth="36rem">
              <tbody>
                {products.map((p) => (
                  <tr key={p.product} className="border-b border-line last:border-0">
                    <td className={cn(td, "font-semibold text-ink")}>{p.product}</td>
                    <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{qty(p.quantity)}</td>
                    <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-ink")}>{inr(p.revenue)}</td>
                    <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{inr(p.estimated_cost)}</td>
                    <td className={cn(td, "text-right font-semibold tabular-nums whitespace-nowrap", toNum(p.profit) >= 0 ? "text-brand-ink" : "text-down")}>{inr(p.profit)}</td>
                    <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{toNum(p.profit_percentage).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line-2 font-bold text-ink">
                  <td className={td}>Total</td>
                  <td className={td} />
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap")}>{inr(m.sales_dispatch_revenue)}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap")}>{inr(m.sales_dispatch_cost)}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap", profit >= 0 ? "text-brand-ink" : "text-down")}>{inr(profit)}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap")}>{margin.toFixed(1)}%</td>
                </tr>
              </tfoot>
            </Table>
          )}
        </Card>

        <Card i={7} title="Revenue reconciliation">
          {!rc ? (
            <Empty>Reconciliation is not available.</Empty>
          ) : (
            <dl className="divide-y divide-line text-sm">
              {[
                { k: "Dispatch revenue (excl. GST)", v: rc.dispatchRevenue, note: "Value of goods dispatched, from sales records.", strong: true },
                { k: "Not yet invoiced", v: rc.uninvoicedDispatch, note: "Dispatches without a formal invoice." },
                { k: "Net sales (invoices, excl. GST)", v: rc.invoiceTaxable, note: "The revenue figure on the dashboard.", strong: true },
                { k: "GST collected", v: rc.gstCollected, note: "Owed to the government, so not revenue." },
                { k: "Gross billed (incl. GST)", v: rc.invoiceTotal, note: "Total billed to customers.", strong: true },
                { k: "Variance (invoice vs dispatch)", v: rc.variance, note: "Expected from tax and uninvoiced stock." },
              ].map((r) => (
                <div key={r.k} className="flex items-start justify-between gap-4 py-2.5">
                  <dt>
                    <span className={cn(r.strong ? "font-semibold text-ink" : "pl-3 text-muted")}>{r.k}</span>
                    <span className={cn("block text-xs text-faint", !r.strong && "pl-3")}>{r.note}</span>
                  </dt>
                  <dd className={cn("whitespace-nowrap tabular-nums", r.strong ? "font-bold text-ink" : "text-muted")}>{inr(r.v)}</dd>
                </div>
              ))}
            </dl>
          )}
        </Card>
      </div>
    </>
  );
}
