import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, FileText, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { dateShort, inr, qty } from "@/lib/format";
import type { Booking } from "@/lib/types";
import { cn } from "@/lib/utils";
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

const TABS = [
  { id: "all", label: "All", match: () => true },
  { id: "open", label: "Open", match: (s: string) => ["Pending Payment", "Pending Approval", "Accepted", "Processing"].includes(s) },
  { id: "shipped", label: "Shipped", match: (s: string) => s === "Shipped" },
  { id: "completed", label: "Completed", match: (s: string) => s === "Completed" },
  { id: "closed", label: "Rejected / Cancelled", match: (s: string) => s === "Rejected" || s === "Cancelled" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function OrdersTable({
  orders,
  showCustomer,
  limit,
  controls = true,
}: {
  orders: Booking[];
  showCustomer: boolean;
  limit?: number;
  controls?: boolean;
}) {
  const [tab, setTab] = useState<TabId>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Booking | null>(null);

  const counts = useMemo(() => Object.fromEntries(TABS.map((t) => [t.id, orders.filter((o) => t.match(o.status)).length])), [orders]);

  const rows = useMemo(() => {
    const t = TABS.find((x) => x.id === tab)!;
    const needle = q.trim().toLowerCase();
    const list = orders.filter(
      (o) =>
        t.match(o.status) &&
        (!needle ||
          [orderRef(o), o.customer_name, o.customer_email, o.product_type, o.invoice_number, o.generated_invoice_number]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(needle))),
    );
    return limit ? list.slice(0, limit) : list;
  }, [orders, tab, q, limit]);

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
              className="h-11 w-full rounded-full border border-line-2 bg-white/80 pl-10 pr-4 text-sm placeholder:text-faint focus:border-brand focus:outline-none"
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
                        onClick={() => setOpen(o)}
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
                  onClick={() => setOpen(o)}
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
      <OrderSheet order={open} onClose={() => setOpen(null)} showCustomer={showCustomer} />
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-2 text-sm">
      <dt className="text-faint">{k}</dt>
      <dd className="text-right font-semibold text-ink">{v}</dd>
    </div>
  );
}

function OrderSheet({ order, onClose, showCustomer }: { order: Booking | null; onClose: () => void; showCustomer: boolean }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!order) return;
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus();
    };
  }, [order, onClose]);

  const invoice = order?.invoice_number || order?.generated_invoice_number;
  // Portalled to <body>: the cards animate with transforms, which would trap the sheet's z-index under the header.
  return createPortal(
    <AnimatePresence>
      {order && (
        <>
          <motion.div
            key="scrim"
            className="fixed inset-0 z-50 bg-navy-deep/40 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
            onClick={onClose}
          />
          <motion.aside
            key="sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="order-sheet-title"
            className="fixed inset-y-2 right-2 z-50 flex w-[min(28rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-[1.6rem] bg-surface shadow-pop"
            initial={{ x: "105%" }}
            animate={{ x: 0 }}
            exit={{ x: "105%", transition: { duration: 0.2, ease: [0.65, 0, 0.35, 1] } }}
            transition={{ type: "spring", bounce: 0.12, duration: 0.5 }}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line p-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-faint">Order</p>
                <h2 id="order-sheet-title" className="text-xl font-extrabold tracking-tight text-ink">{orderRef(order)}</h2>
                <div className="mt-2"><StatusBadge status={order.status} /></div>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={onClose}
                className="focus-ring grid size-11 place-items-center rounded-full text-faint hover:bg-navy/[0.06] hover:text-ink"
                aria-label="Close order details"
              >
                <X aria-hidden />
              </button>
            </div>
            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              <dl className="divide-y divide-line">
                <Row k="Placed" v={dateShort(order.created_at)} />
                {showCustomer && <Row k="Customer" v={order.customer_name || "—"} />}
                {showCustomer && order.customer_email && <Row k="Email" v={order.customer_email} />}
                <Row k="Product" v={order.product_type} />
                <Row k="Quantity" v={qty(order.quantity, unitFor(order.product_type))} />
                {order.unit_price != null && <Row k="Unit price" v={inr(order.unit_price)} />}
              </dl>
              <div className="rounded-2xl bg-navy/[0.04] p-4">
                <dl className="divide-y divide-line">
                  {order.taxable_amount != null && <Row k="Taxable value" v={inr(order.taxable_amount)} />}
                  {order.tax_amount != null && <Row k="GST" v={inr(order.tax_amount)} />}
                  <Row k="Grand total" v={<span className="text-base">{order.grand_total != null ? inr(order.grand_total) : "—"}</span>} />
                </dl>
              </div>
              <dl className="divide-y divide-line">
                <Row k="Payment" v={order.payment_status || "—"} />
                {order.payment_method && <Row k="Method" v={order.payment_method} />}
                {order.payment_reference && <Row k="Reference" v={order.payment_reference} />}
                {order.payment_amount != null && <Row k="Amount paid" v={inr(order.payment_amount)} />}
                {invoice && (
                  <Row
                    k="Invoice"
                    v={
                      <span className="inline-flex items-center gap-1.5">
                        <FileText aria-hidden className="size-4 text-brand-ink" />
                        {invoice}
                      </span>
                    }
                  />
                )}
                {Boolean(order.refund_due) && <Row k="Refund" v={<span className="text-down">Refund due</span>} />}
              </dl>
              {order.rejection_reason && (
                <div className="rounded-2xl bg-down-soft p-4 text-sm text-down">
                  <p className="font-bold">Reason</p>
                  <p className="mt-1">{order.rejection_reason}</p>
                </div>
              )}
              {order.delivery_address && (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-faint">Delivery address</p>
                  <p className="mt-1 whitespace-pre-line text-sm text-ink">{order.delivery_address}</p>
                </div>
              )}
              {order.notes && (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-faint">Notes</p>
                  <p className="mt-1 whitespace-pre-line text-sm text-ink">{order.notes}</p>
                </div>
              )}
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}
