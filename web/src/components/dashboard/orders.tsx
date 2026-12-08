import { ChevronRight, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { dateShort, inr, qty } from "@/lib/format";
import type { Booking } from "@/lib/types";
import { cn } from "@/lib/utils";
import { OrderSheet } from "./order-sheet";
import { Empty } from "./widgets";

export const orderRef = (b: Booking) => b.order_ref || `#BK-${String(b.id).padStart(4, "0")}`;

export function unitFor(product: string): string {
  const p = product.toLowerCase();
  if (p.includes("oil")) return "L";
  if (p.includes("gas")) return "";
  return "kg";
}

const STATUS_TONE: Record<string, string> = {
  "Pending Payment": "bg-warn-soft text-warn",
  "Pending Approval": "bg-info-soft text-info",
  Accepted: "bg-brand-soft text-brand-ink",
  Processing: "bg-info-soft text-info",
  Shipped: "bg-brand-soft text-brand-ink",
  Completed: "bg-up-soft text-up",
  Rejected: "bg-down-soft text-down",
  Cancelled: "bg-down-soft text-down",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold", STATUS_TONE[status] ?? "bg-navy/[0.06] text-muted")}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {status}
    </span>
  );
}

/** Orders waiting on staff: a payment to check, a paid order to accept, an accepted order to ship. */
export const needsStaffAction = (o: Booking) =>
  !["Completed", "Rejected", "Cancelled"].includes(o.status) &&
  (o.payment_status === "Pending Verification" ||
    (o.payment_status === "Paid" && ["Pending Approval", "Pending Payment", "Accepted", "Processing"].includes(o.status)));
/** Orders waiting on the buyer: payment not submitted or rejected. */
export const needsBuyerAction = (o: Booking) =>
  ["Pending Payment", "Pending Approval"].includes(o.status) && ["Pending", "Failed"].includes(o.payment_status ?? "");

const TABS = [
  { id: "all", label: "All", match: () => true },
  { id: "action", label: "Needs action", match: (o: Booking, staff: boolean) => (staff ? needsStaffAction(o) : needsBuyerAction(o)) },
  { id: "open", label: "Open", match: (o: Booking) => ["Pending Payment", "Pending Approval", "Accepted", "Processing"].includes(o.status) },
  { id: "shipped", label: "Shipped", match: (o: Booking) => o.status === "Shipped" },
  { id: "completed", label: "Completed", match: (o: Booking) => o.status === "Completed" },
  { id: "closed", label: "Rejected / Cancelled", match: (o: Booking) => o.status === "Rejected" || o.status === "Cancelled" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function OrdersTable({
  orders,
  showCustomer,
  limit,
  controls = true,
  onChanged,
  initialOpen = null,
}: {
  orders: Booking[];
  showCustomer: boolean;
  limit?: number;
  controls?: boolean;
  /** Called after an order action succeeded (or found the order changed), to reload the list. */
  onChanged?: () => void;
  /** Order to open on arrival (e.g. ?order=ID after placing it). */
  initialOpen?: number | null;
}) {
  const [tab, setTab] = useState<TabId>("all");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<number | null>(initialOpen);
  const open = orders.find((o) => o.id === openId) ?? null;

  const counts = useMemo(() => Object.fromEntries(TABS.map((t) => [t.id, orders.filter((o) => t.match(o, showCustomer)).length])), [orders, showCustomer]);

  const rows = useMemo(() => {
    const t = TABS.find((x) => x.id === tab)!;
    const needle = q.trim().toLowerCase();
    const list = orders.filter(
      (o) =>
        t.match(o, showCustomer) &&
        (!needle ||
          [orderRef(o), o.customer_name, o.customer_email, o.product_type, o.invoice_number, o.generated_invoice_number]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(needle))),
    );
    return limit ? list.slice(0, limit) : list;
  }, [orders, tab, q, limit, showCustomer]);

  return (
    <div>
      {controls && (
        <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div role="tablist" aria-label="Filter orders by status" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  "focus-ring inline-flex h-10 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors",
                  tab === t.id ? "bg-navy text-white" : "text-muted hover:bg-white/70 hover:text-ink",
                )}
              >
                {t.label}
                <span className={cn("rounded-full px-1.5 text-xs", tab === t.id ? "bg-white/20" : "bg-navy/[0.07]")}>{counts[t.id]}</span>
              </button>
            ))}
          </div>
          <label className="relative block lg:w-72">
            <span className="sr-only">Search orders</span>
            <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search order, customer, invoice…"
              className="h-11 w-full rounded-full border border-line-2 bg-white/80 pl-10 pr-4 text-base placeholder:text-faint sm:text-sm focus:border-brand focus:outline-none"
            />
          </label>
        </div>
      )}

      {rows.length === 0 ? (
        <Empty>{orders.length ? "No orders match this filter." : "No orders yet."}</Empty>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs font-semibold uppercase tracking-wider text-faint">
                  <th scope="col" className="py-2.5 pr-3 font-semibold">Order</th>
                  {showCustomer && <th scope="col" className="px-3 py-2.5 font-semibold">Customer</th>}
                  <th scope="col" className="px-3 py-2.5 font-semibold">Product</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Quantity</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">Total</th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">Status</th>
                  <th scope="col" className="py-2.5 pl-3"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id} className="group border-b border-line last:border-0 hover:bg-white/50">
                    <td className="py-3 pr-3">
                      <p className="font-bold text-ink">{orderRef(o)}</p>
                      <p className="text-xs text-faint">{dateShort(o.created_at)}</p>
                    </td>
                    {showCustomer && (
                      <td className="max-w-[14rem] px-3 py-3">
                        <p className="truncate font-semibold text-ink">{o.customer_name || "—"}</p>
                        <p className="truncate text-xs text-faint">{o.customer_email}</p>
                      </td>
                    )}
                    <td className="px-3 py-3 font-medium text-ink">{o.product_type}</td>
                    <td className="px-3 py-3 text-right text-muted">{qty(o.quantity, unitFor(o.product_type))}</td>
                    <td className="px-3 py-3 text-right font-semibold text-ink">{o.grand_total != null ? inr(o.grand_total) : "—"}</td>
                    <td className="px-3 py-3"><StatusBadge status={o.status} /></td>
                    <td className="py-3 pl-3 text-right">
                      <button
                        type="button"
                        onClick={() => setOpenId(o.id)}
                        className="focus-ring inline-flex size-10 items-center justify-center rounded-full text-faint hover:bg-white hover:text-ink"
                        aria-label={`Show details of order ${orderRef(o)}`}
                      >
                        <ChevronRight aria-hidden className="size-5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile cards */}
          <ul className="space-y-2 md:hidden">
            {rows.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(o.id)}
                  className="focus-ring w-full rounded-2xl bg-white/60 p-4 text-left hover:bg-white/80"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-bold text-ink">{orderRef(o)}</p>
                    <StatusBadge status={o.status} />
                  </div>
                  <p className="mt-1 text-sm text-muted">
                    {o.product_type} · {qty(o.quantity, unitFor(o.product_type))}
                    {showCustomer && o.customer_name ? ` · ${o.customer_name}` : ""}
                  </p>
                  <p className="mt-1 text-sm font-semibold text-ink">{o.grand_total != null ? inr(o.grand_total) : "—"}</p>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <OrderSheet id={openId} fallback={open} onClose={() => setOpenId(null)} showCustomer={showCustomer} onChanged={onChanged} />
    </div>
  );
}

