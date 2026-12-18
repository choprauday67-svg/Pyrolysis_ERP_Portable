/**
 * Invoices (Admin, Accountant) — replaces frontend/invoice.html.
 * Same API and rules: Draft → issued (Pending/Paid/Overdue, locked) → Cancelled
 * (keeps its number, needs a reason). Only the Admin deletes, and only drafts
 * that did not come from an order. Tax shown here is a preview; the server
 * computes the stored amounts from tax_percent and the buyer's GSTIN state.
 */
import { motion } from "motion/react";
import { Ban, Clock, FileDown, FilePlus2, Plus, Receipt, RefreshCw, Send, Trash2, Wallet } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { dateShort, inr, inrCompact, qty, toNum } from "@/lib/format";
import type { Customer, Invoice, InvoiceItem, InvoiceStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { DownloadButton, errText, Field, Input, SearchBox, Select, Sheet, Spinner, Table, td, Textarea, todayIST, useConfirm, useToast } from "./kit";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, KpiTile, Skeleton, useApi } from "./widgets";

const ISSUED = ["Pending", "Paid", "Overdue"] as const;
const COMPANY_STATE_CODE = "23"; // Madhya Pradesh; the server makes the final IGST decision
const TAX_RATES = [0, 5, 12, 18, 28];
const PRODUCTS = ["Pyrolysis Oil", "Carbon Black", "Scrap Steel Wire", "Synthesis Gas"];
// HSN codes the plant bills under (same as backend_py/app/routers/bookings.py HSN).
const HSN_BY_PRODUCT: [RegExp, string][] = [
  [/carbon/i, "28030010"],
  [/steel|wire/i, "72044900"],
  [/oil/i, "27101990"],
];
const hsnFor = (desc: string) => HSN_BY_PRODUCT.find(([re]) => re.test(desc))?.[1] ?? "";
const GSTIN = /^\d{2}[A-Z0-9]{13}$/;
// Dispatch details printed on the invoice (all optional, ≤100 characters each).
const DISPATCH = [
  { key: "transport_name", label: "Transport" },
  { key: "vehicle_number", label: "Vehicle no." },
  { key: "station", label: "Station" },
  { key: "eway_bill_number", label: "E-way bill no." },
  { key: "gr_rr_number", label: "GR/RR no." },
] as const;
type DispatchKey = (typeof DISPATCH)[number]["key"];
const noDispatch = (): Record<DispatchKey, string> => ({ transport_name: "", vehicle_number: "", station: "", eway_bill_number: "", gr_rr_number: "" });

const TONE: Record<string, string> = {
  Draft: "bg-navy/[0.07] text-muted",
  Pending: "bg-warn-soft text-amber-ink",
  Paid: "bg-up-soft text-brand-ink",
  Overdue: "bg-down-soft text-down",
  Cancelled: "bg-navy/[0.05] text-faint line-through decoration-1",
};

export function InvoiceBadge({ status }: { status: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold", TONE[status] ?? TONE.Draft)}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {status}
    </span>
  );
}

const gstOf = (inv: Pick<Invoice, "cgst" | "sgst" | "igst">) => toNum(inv.cgst) + toNum(inv.sgst) + toNum(inv.igst);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const FILTERS = ["All", "Draft", "Pending", "Overdue", "Paid", "Cancelled"] as const;

export function InvoicesView() {
  const list = useApi<{ invoices: Invoice[] }>("/api/invoices");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [openId, setOpenId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);

  const all = useMemo(() => list.data?.invoices ?? [], [list.data]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter(
      (i) =>
        (filter === "All" || i.payment_status === filter) &&
        (!s || i.invoice_number.toLowerCase().includes(s) || i.customer_name.toLowerCase().includes(s) || (i.gst_number ?? "").toLowerCase().includes(s)),
    );
  }, [all, q, filter]);

  const sums = useMemo(() => {
    const by = (st: string[]) => all.filter((i) => st.includes(String(i.payment_status)));
    const total = (xs: Invoice[]) => xs.reduce((a, i) => a + toNum(i.total_amount), 0);
    return {
      outstanding: total(by(["Pending", "Overdue"])),
      overdue: by(["Overdue"]).length,
      paid: total(by(["Paid"])),
      drafts: by(["Draft"]).length,
      issued: by([...ISSUED]).length,
    };
  }, [all]);

  const count = (f: string) => (f === "All" ? all.length : all.filter((i) => i.payment_status === f).length);

  return (
    <>
      <PageHeader
        title="Invoices"
        sub="GST invoices: drafts, issued bills, payments and cancellations."
        action={
          <Button onClick={() => setCreating(true)}>
            <FilePlus2 aria-hidden />
            New invoice
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <KpiTile i={0} icon={<Clock aria-hidden />} tone="amber" label="Outstanding" value={sums.outstanding} format={inrCompact} title={inr(sums.outstanding)} sub={sums.overdue ? `${sums.overdue} overdue` : "Pending and overdue invoices"} />
        <KpiTile i={1} icon={<Wallet aria-hidden />} label="Collected" value={sums.paid} format={inrCompact} title={inr(sums.paid)} sub="Invoices marked paid" />
        <KpiTile i={2} icon={<Receipt aria-hidden />} tone="navy" label="Issued" value={sums.issued} format={(n) => String(Math.round(n))} sub={`${sums.drafts} draft${sums.drafts === 1 ? "" : "s"} waiting to be issued`} />
      </div>

      <Card i={3} className="mt-4">
        <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div role="tablist" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => (
              <button
                key={f}
                role="tab"
                type="button"
                aria-selected={filter === f}
                onClick={() => setFilter(f)}
                className={cn(
                  "focus-ring inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition-colors sm:h-9",
                  filter === f ? "bg-navy text-white" : "bg-navy/[0.05] text-muted hover:text-ink",
                )}
              >
                {f}
                <span className={cn("text-xs", filter === f ? "text-white/70" : "text-faint")}>{count(f)}</span>
              </button>
            ))}
          </div>
          <SearchBox value={q} onChange={setQ} label="Search invoice no., customer or GSTIN" className="lg:w-80" />
        </div>

        {list.error ? (
          <ErrorState message={list.error} onRetry={list.reload} />
        ) : list.loading && !list.data ? (
          <Skeleton className="h-64" />
        ) : shown.length === 0 ? (
          <Empty>{all.length ? "No invoices match your filter." : "No invoices yet. Create the first one with “New invoice”."}</Empty>
        ) : (
          <>
          {/* Desktop table */}
          <div className="hidden md:block">
          <Table head={["Invoice", "Date", "Customer", "Taxable", "GST", "Total", "Status"]}>
            <tbody>
              {shown.map((inv) => (
                <tr
                  key={inv.id}
                  onClick={() => setOpenId(inv.id)}
                  className="cursor-pointer border-b border-line transition-colors last:border-0 hover:bg-white/60"
                >
                  <td className={td}>
                    <button type="button" onClick={() => setOpenId(inv.id)} className="focus-ring whitespace-nowrap rounded font-bold text-ink hover:text-brand-ink">
                      {inv.payment_status === "Draft" ? "Draft" : inv.invoice_number}
                    </button>
                    {inv.booking_id ? <span className="block text-xs text-faint">from an order</span> : null}
                  </td>
                  <td className={cn(td, "whitespace-nowrap text-muted")}>{dateShort(inv.invoice_date)}</td>
                  <td className={cn(td, "max-w-[16rem] truncate font-medium text-ink")}>{inv.customer_name}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{inr(inv.taxable_amount)}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{inr(gstOf(inv))}</td>
                  <td className={cn(td, "text-right font-bold tabular-nums whitespace-nowrap text-ink")}>{inr(inv.total_amount)}</td>
                  <td className={td}>
                    <InvoiceBadge status={String(inv.payment_status)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          </div>
          {/* Mobile cards: the whole card opens the invoice */}
          <ul className="space-y-2 md:hidden">
            {shown.map((inv) => (
              <li key={inv.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(inv.id)}
                  className="focus-ring w-full rounded-2xl bg-white/60 p-4 text-left hover:bg-white/80"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 truncate font-bold text-ink">{inv.payment_status === "Draft" ? "Draft" : inv.invoice_number}</p>
                    <InvoiceBadge status={String(inv.payment_status)} />
                  </div>
                  <p className="mt-1 truncate text-sm text-muted">
                    {dateShort(inv.invoice_date)} · {inv.customer_name}
                    {inv.booking_id ? " · from an order" : ""}
                  </p>
                  <p className="mt-1 text-sm font-semibold tabular-nums text-ink">
                    {inr(inv.total_amount)}
                    <span className="font-normal text-faint"> incl. GST {inr(gstOf(inv))}</span>
                  </p>
                </button>
              </li>
            ))}
          </ul>
          </>
        )}
      </Card>

      <InvoiceSheet id={openId} onClose={() => setOpenId(null)} onChanged={list.reload} />
      <NewInvoiceSheet open={creating} onClose={() => setCreating(false)} onCreated={list.reload} />
    </>
  );
}

/* ── Details and actions ───────────────────────────────────────────────────── */

const ZOHO_LABEL: Record<string, string> = {
  sent: "In Zoho Invoice",
  paid: "Paid in Zoho Invoice",
  void: "Voided in Zoho Invoice",
  payment_pending: "Zoho payment pending",
  void_pending: "Zoho void pending",
};

function ZohoBadge({ status }: { status?: string | null }) {
  const pending = status === "payment_pending" || status === "void_pending";
  return (
    <span className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", pending ? "bg-amber-soft text-amber-ink" : "bg-brand-soft text-brand-ink")}>
      {ZOHO_LABEL[status ?? "sent"] ?? "In Zoho Invoice"}
    </span>
  );
}

function InvoiceSheet({ id, onClose, onChanged }: { id: number | null; onClose: () => void; onChanged: () => void }) {
  const { user } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const detail = useApi<{ invoice: Invoice; items: InvoiceItem[] }>(id ? `/api/invoices/${id}` : null);
  const [busy, setBusy] = useState(false);
  const inv = detail.data?.invoice && detail.data.invoice.id === id ? detail.data.invoice : undefined;
  const items = inv ? (detail.data?.items ?? []) : [];
  const status = String(inv?.payment_status ?? "");
  const issued = (ISSUED as readonly string[]).includes(status);

  const run = async (fn: () => Promise<{ message?: string }>, ok: string, close = false) => {
    setBusy(true);
    try {
      const r = await fn();
      toast(r.message || ok);
      onChanged();
      if (close) onClose();
      else detail.reload();
    } catch (err) {
      toast(errText(err), "error");
      detail.reload();
    } finally {
      setBusy(false);
    }
  };

  const setStatus = (next: string) =>
    run(() => api(`/api/invoices/${inv!.id}/status`, { method: "PATCH", body: { payment_status: next } }), "Invoice updated");

  const issue = async () => {
    const ok = await confirm({
      title: `Issue ${inv!.invoice_number}?`,
      body: "It gets the next invoice number and can no longer be edited or deleted — only cancelled.",
      confirmLabel: "Issue invoice",
    });
    if (ok) setStatus("Pending");
  };
  const cancel = async () => {
    const reason = await confirm({
      title: `Cancel invoice ${inv!.invoice_number}?`,
      body: "The invoice keeps its number and stays on record as Cancelled. This cannot be undone.",
      confirmLabel: "Cancel invoice",
      danger: true,
      reasonLabel: "Reason for cancelling",
    });
    if (typeof reason === "string") run(() => api(`/api/invoices/${inv!.id}/cancel`, { method: "POST", body: { reason } }), `Invoice ${inv!.invoice_number} cancelled`);
  };
  const remove = async () => {
    const ok = await confirm({ title: `Delete draft ${inv!.invoice_number}?`, body: "This cannot be undone.", confirmLabel: "Delete draft", danger: true });
    if (ok) run(() => api(`/api/invoices/${inv!.id}`, { method: "DELETE" }), `Invoice ${inv!.invoice_number} deleted.`, true);
  };

  const intra = inv ? toNum(inv.igst) === 0 : true;

  return (
    <Sheet
      open={id !== null}
      onClose={onClose}
      eyebrow="Invoice"
      title={inv?.invoice_number ?? "Loading…"}
      wide
      footer={
        inv && (
          <>
            <DownloadButton url={`/api/invoices/${inv.id}/pdf`} name={`${inv.invoice_number}.pdf`} size="md">
              <FileDown aria-hidden />
              PDF
            </DownloadButton>
            {status === "Draft" && user?.role === "Admin" && !inv.booking_id && (
              <Button variant="outline" onClick={remove} disabled={busy} className="text-down">
                <Trash2 aria-hidden />
                Delete draft
              </Button>
            )}
            {issued && (
              <Button variant="outline" onClick={cancel} disabled={busy} className="text-down">
                <Ban aria-hidden />
                Cancel invoice
              </Button>
            )}
            {status === "Draft" && (
              <Button onClick={issue} disabled={busy}>
                {busy ? <Spinner /> : <Send aria-hidden />}
                Issue invoice
              </Button>
            )}
          </>
        )
      }
    >
      {detail.error ? (
        <ErrorState message={detail.error} onRetry={detail.reload} />
      ) : !inv ? (
        <div className="space-y-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-40" />
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <InvoiceBadge status={status} />
            <span className="text-sm text-muted">{dateShort(inv.invoice_date)}</span>
            {inv.booking_id ? <span className="rounded-full bg-info-soft px-2.5 py-1 text-xs font-semibold text-info">Created from order #{inv.booking_id}</span> : null}
            {inv.zoho_invoice_id ? <ZohoBadge status={inv.zoho_status} /> : null}
          </div>

          {inv.zoho_invoice_id && (inv.zoho_status === "payment_pending" || inv.zoho_status === "void_pending") && (
            <div className="flex flex-col gap-3 rounded-2xl bg-amber-soft p-4 text-sm text-amber-ink sm:flex-row sm:items-center sm:justify-between">
              <p>
                {inv.zoho_status === "payment_pending"
                  ? "The payment is recorded here but didn’t reach Zoho Invoice."
                  : "The invoice is cancelled here but wasn’t voided in Zoho Invoice."}
              </p>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => run(() => api(`/api/invoices/${inv.id}/zoho-sync`, { method: "POST" }), "Zoho Invoice is up to date")}
              >
                <RefreshCw aria-hidden />
                Retry in Zoho
              </Button>
            </div>
          )}

          {issued && (
            <div className="flex flex-col gap-2 rounded-2xl bg-navy/[0.04] p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted">Payment status</p>
              <div role="radiogroup" aria-label="Payment status" className="flex gap-1.5">
                {ISSUED.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={status === s}
                    disabled={busy}
                    onClick={() => status !== s && setStatus(s)}
                    className={cn(
                      "focus-ring h-10 rounded-full px-4 text-sm font-semibold transition-colors disabled:opacity-60",
                      status === s ? "bg-navy text-white" : "bg-white text-muted shadow-lift hover:text-ink",
                    )}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {status === "Cancelled" && inv.cancel_reason && (
            <div className="rounded-2xl bg-down-soft p-4 text-sm text-down">
              <p className="font-bold">Cancelled</p>
              <p className="mt-1 whitespace-pre-line">{inv.cancel_reason}</p>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-faint">Billed to</p>
              <p className="mt-1 font-bold text-ink">{inv.customer_name}</p>
              <p className="whitespace-pre-line text-sm text-muted">{inv.address}</p>
              {inv.phone && <p className="text-sm text-muted">{inv.phone}</p>}
              {DISPATCH.some((d) => inv[d.key]) && (
                <p className="mt-2 text-sm text-muted">
                  {DISPATCH.filter((d) => inv[d.key])
                    .map((d) => `${d.label} ${inv[d.key]}`)
                    .join(" · ")}
                </p>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-faint">GSTIN</p>
              <p className="mt-1 font-mono text-sm font-semibold text-ink">{inv.gst_number}</p>
              <p className="mt-2 text-xs font-semibold uppercase tracking-wider text-faint">Supply</p>
              <p className="mt-1 text-sm text-ink">{intra ? "Within Madhya Pradesh (CGST + SGST)" : "Inter-state (IGST)"}</p>
            </div>
          </div>

          <Table head={["Item", "Qty", "Rate", "GST", "Total"]} minWidth="0">
            <tbody>
              {items.map((it) => (
                <tr key={it.id} className="border-b border-line last:border-0">
                  <td className={cn(td, "min-w-0 break-words font-medium text-ink")}>{it.product_description}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{qty(it.quantity, "", 0)}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{inr(it.rate)}</td>
                  <td className={cn(td, "text-right tabular-nums whitespace-nowrap text-muted")}>{toNum(it.tax_percent)}%</td>
                  <td className={cn(td, "text-right font-semibold tabular-nums whitespace-nowrap text-ink")}>{inr(it.total_amount)}</td>
                </tr>
              ))}
            </tbody>
          </Table>

          <Totals taxable={toNum(inv.taxable_amount)} cgst={toNum(inv.cgst)} sgst={toNum(inv.sgst)} igst={toNum(inv.igst)} total={toNum(inv.total_amount)} />
        </div>
      )}
    </Sheet>
  );
}

function Totals({ taxable, cgst, sgst, igst, total, preview }: { taxable: number; cgst: number; sgst: number; igst: number; total: number; preview?: boolean }) {
  const row = (k: string, v: number, strong = false) => (
    <div className={cn("flex justify-between gap-4 py-1.5 text-sm", strong && "border-t border-line pt-3 text-base")}>
      <dt className={strong ? "font-bold text-ink" : "text-muted"}>{k}</dt>
      <dd className={cn("tabular-nums whitespace-nowrap", strong ? "font-extrabold text-ink" : "font-semibold text-ink")}>{inr(v)}</dd>
    </div>
  );
  return (
    <div className="ml-auto w-full max-w-xs rounded-2xl bg-navy/[0.04] p-4">
      <dl>
        {row("Taxable value", taxable)}
        {igst > 0 ? row("IGST", igst) : (
          <>
            {row("CGST", cgst)}
            {row("SGST", sgst)}
          </>
        )}
        {row(preview ? "Total (preview)" : "Grand total", total, true)}
      </dl>
      {preview && <p className="mt-2 text-xs text-faint">The server works out the final tax when you save.</p>}
    </div>
  );
}

/* ── New invoice ───────────────────────────────────────────────────────────── */

interface Line {
  key: number;
  product_description: string;
  quantity: string;
  rate: string;
  tax_percent: number;
  hsn_code: string;
  /** The HSN was typed by hand: changing the product no longer replaces it. */
  hsnEdited: boolean;
}
const newLine = (): Line => ({ key: Date.now() + Math.random(), product_description: "", quantity: "1", rate: "", tax_percent: 18, hsn_code: "", hsnEdited: false });

// Whole paise, rounded like backend_py/app/money.py (toPrecision(15), then half away
// from zero), so the preview equals what the server stores; it rejects a gap over 1 paisa.
const paise = (n: number) => {
  const c = Number(n.toPrecision(15));
  return Number.isFinite(c) ? Math.sign(c) * Math.round(Math.abs(c)) || 0 : 0;
};

function lineTax(l: Line, inter: boolean) {
  const tp = paise(toNum(l.quantity) * toNum(l.rate) * 100);
  const taxable = tp / 100;
  if (inter) {
    const igst = paise((tp * l.tax_percent) / 100);
    return { taxable, cgst: 0, sgst: 0, igst: igst / 100, total: (tp + igst) / 100 };
  }
  const half = paise((tp * (l.tax_percent / 2)) / 100);
  return { taxable, cgst: half / 100, sgst: half / 100, igst: 0, total: (tp + half * 2) / 100 };
}

function NewInvoiceSheet({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const customers = useApi<{ customers: Customer[] }>(open ? "/api/customers" : null);
  const [customerId, setCustomerId] = useState("");
  const [name, setName] = useState("");
  const [gst, setGst] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [date, setDate] = useState(todayIST);
  const [dispatch, setDispatch] = useState(noDispatch);
  const [status, setStatus] = useState<InvoiceStatus>("Pending");
  const [inter, setInter] = useState(false);
  const [lines, setLines] = useState<Line[]>(() => [newLine()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const syncSupply = (g: string) => {
    const v = g.trim().toUpperCase();
    if (GSTIN.test(v)) setInter(v.slice(0, 2) !== COMPANY_STATE_CODE);
  };
  const reset = () => {
    setCustomerId("");
    setName("");
    setGst("");
    setPhone("");
    setAddress("");
    setDate(todayIST());
    setDispatch(noDispatch());
    setStatus("Pending");
    setInter(false);
    setLines([newLine()]);
    setErrors({});
  };

  const pick = (id: string) => {
    setCustomerId(id);
    const c = customers.data?.customers.find((x) => String(x.id) === id);
    if (!c) return;
    setName(c.name);
    setGst(c.gst_number);
    setPhone(c.phone ?? "");
    setAddress(c.address);
    syncSupply(c.gst_number);
  };

  const computed = lines.map((l) => lineTax(l, inter));
  const t = computed.reduce(
    (a, c) => ({ taxable: a.taxable + c.taxable, cgst: a.cgst + c.cgst, sgst: a.sgst + c.sgst, igst: a.igst + c.igst, total: a.total + c.total }),
    { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 },
  );
  const update = (key: number, patch: Partial<Line>) => setLines((xs) => xs.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const save = async () => {
    const e: Record<string, string> = {};
    const g = gst.trim().toUpperCase();
    if (!name.trim()) e.name = "Customer name is required";
    if (!g) e.gst = "GST number is required";
    else if (g.length !== 15) e.gst = "GST number must be 15 characters long";
    if (!address.trim()) e.address = "Address is required";
    if (!lines.length) e.lines = "Add at least one line item";
    else if (lines.some((l) => !l.product_description.trim())) e.lines = "All items need a description";
    else if (lines.some((l) => toNum(l.quantity) <= 0)) e.lines = "Every item needs a quantity above 0";
    setErrors(e);
    if (Object.keys(e).length) return;

    setSaving(true);
    try {
      const res = await api<{ invoice_number: string }>("/api/invoices", {
        method: "POST",
        body: {
          customer_id: customerId ? Number(customerId) : null,
          customer_name: name.trim(),
          gst_number: g,
          address: address.trim(),
          phone: phone.trim(),
          invoice_date: date,
          ...Object.fromEntries(DISPATCH.map((d) => [d.key, dispatch[d.key].trim()])),
          payment_status: status,
          supply_type: inter ? "inter" : "intra",
          items: lines.map((l, k) => ({
            product_description: l.product_description.trim(),
            quantity: toNum(l.quantity),
            rate: toNum(l.rate),
            tax_percent: l.tax_percent,
            hsn_code: l.hsn_code.trim(),
            taxable_amount: computed[k].taxable,
            cgst: computed[k].cgst,
            sgst: computed[k].sgst,
            igst: computed[k].igst,
            total_amount: computed[k].total,
          })),
        },
      });
      toast(status === "Draft" ? "Draft saved. Issue it from the list when it is final." : `Invoice ${res.invoice_number} created`);
      reset();
      onCreated();
      onClose();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      eyebrow="New"
      title="Create invoice"
      wide
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Spinner />}
            {status === "Draft" ? "Save draft" : "Save and issue"}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <section className="space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-faint">Customer</h3>
          <Field label="Saved customer" hint={customers.error ? "Saved customers could not be loaded — type the details below." : "Fills in the details below."}>
            {(p) => (
              <Select {...p} value={customerId} onChange={(e) => pick(e.target.value)}>
                <option value="">— Choose a saved customer —</option>
                {(customers.data?.customers ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.gst_number})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Customer name" error={errors.name}>
              {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoComplete="organization" />}
            </Field>
            <Field label="GSTIN" error={errors.gst} hint="15 characters. Sets CGST/SGST or IGST from the state code.">
              {(p) => (
                <Input
                  {...p}
                  value={gst}
                  maxLength={15}
                  className="font-mono uppercase"
                  onChange={(e) => setGst(e.target.value.toUpperCase())}
                  onBlur={(e) => syncSupply(e.target.value)}
                />
              )}
            </Field>
            <Field label="Phone (optional)">{(p) => <Input {...p} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />}</Field>
            <Field label="Invoice date">{(p) => <Input {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          </div>
          <Field label="Billing address" error={errors.address}>
            {(p) => <Textarea {...p} rows={2} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="street-address" />}
          </Field>
        </section>

        <section className="space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-faint">Dispatch (optional)</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            {DISPATCH.map((d) => (
              <Field key={d.key} label={d.label}>
                {(p) => <Input {...p} maxLength={100} value={dispatch[d.key]} onChange={(e) => setDispatch((x) => ({ ...x, [d.key]: e.target.value }))} />}
              </Field>
            ))}
          </div>
        </section>

        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold uppercase tracking-wider text-faint">Items</h3>
            <div role="radiogroup" aria-label="Type of supply" className="flex rounded-full bg-navy/[0.06] p-1">
              {[
                { v: false, l: "Within MP · CGST+SGST" },
                { v: true, l: "Inter-state · IGST" },
              ].map((o) => (
                <button
                  key={String(o.v)}
                  type="button"
                  role="radio"
                  aria-checked={inter === o.v}
                  onClick={() => setInter(o.v)}
                  className={cn("focus-ring h-10 rounded-full sm:h-9 px-3 text-xs font-semibold", inter === o.v ? "bg-white text-ink shadow-lift" : "text-muted")}
                >
                  {o.l}
                </button>
              ))}
            </div>
          </div>
          <datalist id="invoice-products">
            {PRODUCTS.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          <div className="space-y-3">
            {lines.map((l, k) => (
              <motion.div
                key={l.key}
                layout
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                className="grid grid-cols-2 gap-3 rounded-2xl border border-line bg-white/60 p-3 sm:grid-cols-4"
              >
                <Field label={`Item ${k + 1}`} className="col-span-2 sm:col-span-3">
                  {(p) => (
                    <Input
                      {...p}
                      list="invoice-products"
                      value={l.product_description}
                      onChange={(e) => update(l.key, { product_description: e.target.value, ...(l.hsnEdited ? {} : { hsn_code: hsnFor(e.target.value) }) })}
                      placeholder="Product or service"
                    />
                  )}
                </Field>
                <Field label="HSN">
                  {(p) => <Input {...p} inputMode="numeric" maxLength={8} className="font-mono" value={l.hsn_code} onChange={(e) => update(l.key, { hsn_code: e.target.value.replace(/\D/g, ""), hsnEdited: true })} />}
                </Field>
                <Field label="Qty">{(p) => <Input {...p} type="number" min="0" step="0.001" inputMode="decimal" className="text-right" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} />}</Field>
                <Field label="Rate (₹)">{(p) => <Input {...p} type="number" min="0" step="0.01" inputMode="decimal" className="text-right" value={l.rate} onChange={(e) => update(l.key, { rate: e.target.value })} />}</Field>
                <Field label="GST">
                  {(p) => (
                    <Select {...p} value={l.tax_percent} onChange={(e) => update(l.key, { tax_percent: Number(e.target.value) })}>
                      {TAX_RATES.map((r) => (
                        <option key={r} value={r}>
                          {r}%
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <div className="col-span-2 flex items-end justify-between gap-2 sm:col-span-1 sm:flex-col sm:items-end">
                  <p className="text-sm font-bold tabular-nums whitespace-nowrap text-ink sm:pt-6">{inr(computed[k].total)}</p>
                  <button
                    type="button"
                    onClick={() => setLines((xs) => xs.filter((x) => x.key !== l.key))}
                    disabled={lines.length === 1}
                    className="focus-ring grid size-10 place-items-center rounded-full text-faint hover:bg-down-soft hover:text-down disabled:opacity-40"
                    aria-label={`Remove item ${k + 1}`}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </button>
                </div>
              </motion.div>
            ))}
          </div>
          {errors.lines && <p className="text-sm font-semibold text-down">{errors.lines}</p>}
          <Button variant="outline" size="sm" onClick={() => setLines((xs) => [...xs, newLine()])}>
            <Plus aria-hidden />
            Add item
          </Button>
        </section>

        <div className="grid gap-4 sm:grid-cols-2 sm:items-start">
          <Field label="Save as" hint="Issued invoices can’t be edited or deleted later — only cancelled.">
            {(p) => (
              <Select {...p} value={status} onChange={(e) => setStatus(e.target.value as InvoiceStatus)}>
                <option value="Pending">Issued — payment pending</option>
                <option value="Paid">Issued — paid</option>
                <option value="Overdue">Issued — overdue</option>
                <option value="Draft">Draft (not issued yet)</option>
              </Select>
            )}
          </Field>
          <Totals preview taxable={round2(t.taxable)} cgst={round2(t.cgst)} sgst={round2(t.sgst)} igst={round2(t.igst)} total={round2(t.total)} />
        </div>
      </div>
    </Sheet>
  );
}
