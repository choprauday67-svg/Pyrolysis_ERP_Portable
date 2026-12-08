/**
 * One order: details, history and every action the signed-in role may take.
 * Replaces the order modals of the classic dashboard (frontend/biz-dashboard.js).
 *
 *   Buyer       submit payment (POST /:id/payment), download the GST invoice
 *   Accountant  verify / reject payment, order history, download the invoice
 *   Admin       the above, plus accept (issues the invoice), start processing,
 *               ship (deducts stock), complete, reject, cancel
 *
 * The buttons mirror backend_py/app/routers/bookings.py; the server decides.
 * A 409 means the order changed meanwhile: the sheet reloads it.
 */
import { Ban, Banknote, CheckCircle2, CircleDollarSign, CircleX, Cog, FileCheck2, FileDown, History, PackageCheck, Truck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { COMPANY, COMPANY_STATE_CODE, PAYMENT_REF_RE } from "@/lib/company";
import { dateShort, inr, qty } from "@/lib/format";
import type { Booking, BookingActionResponse, BookingEvent, PaymentDetailsResponse } from "@/lib/types";
import { cn } from "@/lib/utils";
import { DownloadButton, errText, Field, Input, Sheet, Spinner, useConfirm, useToast } from "./kit";
import { orderRef, StatusBadge, unitFor } from "./orders";
import { PaymentDetailsWarning } from "./settings";
import { ErrorState, Skeleton, useApi } from "./widgets";

const BEFORE_SHIPPING = ["Pending Payment", "Pending Approval", "Accepted", "Processing"];
const FINISHED = ["Completed", "Rejected", "Cancelled"];

/** What the order is waiting for, from the point of view of the role looking at it. */
function nextStep(o: Booking, role: string): { text: string; tone: "info" | "warn" | "ok" | "down" } | null {
  const buyer = role === "Buyer";
  const pay = o.payment_status ?? "";
  if (o.status === "Rejected" || o.status === "Cancelled") {
    return {
      tone: "down",
      text: o.refund_due
        ? buyer
          ? "This order was closed after payment. Your payment will be refunded."
          : "Closed after payment: a refund is due to the buyer."
        : o.refunded_at
          ? `This order was ${o.status.toLowerCase()} and the payment was refunded${o.refund_reference ? ` (${o.refund_reference})` : ""}.`
          : `This order was ${o.status.toLowerCase()}.`,
    };
  }
  if (o.status === "Completed") return { tone: "ok", text: "Delivered and completed." };
  if (o.status === "Shipped") return { tone: "info", text: buyer ? "Your order has left the plant." : "Shipped. Mark it completed once it is delivered." };
  if (pay === "Failed")
    return { tone: "warn", text: buyer ? "Your payment details could not be verified. Please submit them again." : "Payment details were rejected; waiting for the buyer to submit them again." };
  if (pay === "Pending")
    return { tone: "warn", text: buyer ? "Pay the amount below and submit the transaction reference to confirm your order." : "Waiting for the buyer to pay and submit the transaction reference." };
  if (pay === "Pending Verification")
    return o.payment_method === "Cash"
      ? { tone: "info", text: buyer ? "Payment submitted. The plant is checking the cash receipt." : "Check this receipt number against the cash book, then verify or reject it." }
      : { tone: "info", text: buyer ? "Payment submitted. The plant is checking it with the bank." : "Check this transaction reference against the bank statement, then verify or reject it." };
  if (pay === "Paid" && !o.invoice_id)
    return { tone: "info", text: buyer ? "Payment verified. The plant will accept the order and issue your GST invoice." : role === "Admin" ? "Payment verified. Accept the order to issue the GST invoice." : "Payment verified. Waiting for the Admin to accept the order." };
  if (o.status === "Accepted" || o.status === "Processing")
    return { tone: "info", text: buyer ? "Accepted. Your order is being prepared for dispatch." : "Accepted and invoiced. Ship it when it is loaded (stock is deducted then)." };
  return null;
}

const ACTION_LABEL: Record<string, string> = {
  create: "Order placed",
  submit_payment: "Payment details submitted",
  verify_payment: "Payment verified",
  reject_payment: "Payment rejected",
  accept: "Accepted, GST invoice issued",
  process: "Processing started",
  ship: "Shipped, stock deducted",
  complete: "Completed",
  reject: "Order rejected",
  cancel: "Order cancelled",
  refund: "Refund recorded",
};

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-2 text-sm">
      <dt className="text-faint">{k}</dt>
      <dd className="min-w-0 break-words text-right font-semibold text-ink">{v}</dd>
    </div>
  );
}

const TONE = {
  info: "bg-info-soft text-info",
  warn: "bg-amber-soft text-amber-ink",
  ok: "bg-up-soft text-up",
  down: "bg-down-soft text-down",
};

export function OrderSheet({
  id,
  fallback,
  onClose,
  showCustomer,
  onChanged,
}: {
  id: number | null;
  fallback: Booking | null;
  onClose: () => void;
  showCustomer: boolean;
  onChanged?: () => void;
}) {
  const { user } = useAuth();
  const role = user?.role ?? "Buyer";
  const staff = role === "Admin" || role === "Accountant";
  const detail = useApi<{ success: boolean; data: Booking }>(id ? `/api/bookings/${id}` : null);
  const events = useApi<{ success: boolean; data: BookingEvent[] }>(id && staff ? `/api/bookings/${id}/events` : null);
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);

  const fresh = detail.data?.data && detail.data.data.id === id ? detail.data.data : null;
  const o = fresh ?? (fallback && fallback.id === id ? fallback : null);

  const refresh = () => {
    detail.reload();
    events.reload();
    onChanged?.();
  };

  const run = async (key: string, path: string, body?: unknown, method: "POST" | "PATCH" = "POST") => {
    setBusy(key);
    try {
      const r = await api<BookingActionResponse>(path, { method, body });
      toast(r.message || "Order updated");
      if (r.booking?.refund_due && (key === "reject" || key === "cancel")) toast(`Order ${orderRef(r.booking)} was already paid: a refund is due to the buyer.`, "warn");
      refresh();
      return true;
    } catch (err) {
      toast(errText(err), "error");
      if (err instanceof ApiError && err.status === 409) refresh();
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!o) {
    return (
      <Sheet open={id !== null} onClose={onClose} eyebrow="Order" title="Loading…">
        {detail.error ? <ErrorState message={detail.error} onRetry={detail.reload} /> : <Skeleton className="h-64" />}
      </Sheet>
    );
  }

  const ref = orderRef(o);
  const pay = o.payment_status ?? "";
  const invoiceNo = o.invoice_number || o.generated_invoice_number;
  const mine = role === "Buyer" && o.user_id === user?.id;
  const canPay = (mine || role === "Admin") && ["Pending", "Failed"].includes(pay) && ["Pending Payment", "Pending Approval"].includes(o.status);
  const canVerify = staff && pay === "Pending Verification" && !FINISHED.includes(o.status);
  const admin = role === "Admin";
  const canAccept = admin && pay === "Paid" && ["Pending Approval", "Pending Payment"].includes(o.status) && !o.invoice_id;
  const canProcess = admin && o.status === "Accepted";
  const canShip = admin && ["Accepted", "Processing"].includes(o.status) && pay === "Paid" && Boolean(o.invoice_id);
  const canComplete = admin && o.status === "Shipped";
  const canClose = admin && BEFORE_SHIPPING.includes(o.status);
  const canRefund = admin && Boolean(o.refund_due);
  const step = nextStep(o, role);

  const verify = async () => {
    const ok = await confirm({
      title: `Verify payment for ${ref}?`,
      body: (
        <>
          Confirm that <strong>{inr(o.grand_total)}</strong> with reference <strong>{o.payment_reference || "—"}</strong> {o.payment_method === "Cash" ? "was received at the plant counter" : "has arrived in the bank account"}. The
          order is then ready to be accepted.
        </>
      ),
      confirmLabel: "Mark as paid",
    });
    if (ok) run("verify", `/api/bookings/${o.id}/verify-payment`);
  };
  const rejectPayment = async () => {
    const reason = await confirm({
      title: `Reject the payment details of ${ref}?`,
      body: "The order goes back to Pending Payment and the buyer is asked to submit the details again.",
      confirmLabel: "Reject payment",
      danger: true,
      reasonLabel: "What is wrong with the payment? (the buyer sees this)",
    });
    if (typeof reason === "string") run("reject-payment", `/api/bookings/${o.id}/reject-payment`, { reason });
  };
  const accept = async () => {
    const ok = await confirm({
      title: `Accept ${ref}?`,
      body: "This issues the GST tax invoice for the order. An issued invoice can't be edited, only cancelled.",
      confirmLabel: "Accept and issue invoice",
    });
    if (ok) run("accept", `/api/bookings/${o.id}/accept`);
  };
  const setStatus = async (status: "Processing" | "Shipped" | "Completed") => {
    if (status === "Shipped") {
      const ok = await confirm({
        title: `Mark ${ref} as shipped?`,
        body: `${qty(o.quantity, unitFor(o.product_type))} of ${o.product_type} is deducted from finished-goods stock. This can't be undone, and the order can no longer be rejected or cancelled.`,
        confirmLabel: "Mark shipped",
      });
      if (!ok) return;
    }
    run(status, `/api/bookings/${o.id}/status`, { status }, "PATCH");
  };
  const close = async (kind: "reject" | "cancel") => {
    const paid = pay === "Paid";
    const reason = await confirm({
      title: `${kind === "reject" ? "Reject" : "Cancel"} order ${ref}?`,
      body: (
        <>
          {kind === "reject" ? "Use this when the plant can't fulfil the order." : "Use this when the buyer withdraws the order."}{" "}
          {paid ? "It is already paid, so it will be marked for refund" : "It can't be reopened"}
          {o.invoice_id ? ` and its invoice ${invoiceNo ?? ""} is cancelled.` : "."}
        </>
      ),
      confirmLabel: kind === "reject" ? "Reject order" : "Cancel order",
      danger: true,
      reasonLabel: "Reason (the buyer sees this)",
    });
    if (typeof reason !== "string") return;
    if (kind === "reject") run("reject", `/api/bookings/${o.id}/reject`, { reason });
    else run("cancel", `/api/bookings/${o.id}/status`, { status: "Cancelled", reason }, "PATCH");
  };

  const recordRefund = async () => {
    const reference = await confirm({
      title: `Record the refund for ${ref}?`,
      body: (
        <>
          Confirm that <strong>{inr(o.payment_amount ?? o.grand_total)}</strong> was paid back to the buyer. Enter the bank UTR / reference of the refund
          (6–40 letters, digits, _ - /). This can't be undone.
        </>
      ),
      confirmLabel: "Record refund",
      reasonLabel: "Refund UTR / reference",
    });
    if (typeof reference === "string") run("refund", `/api/bookings/${o.id}/refund`, { refund_reference: reference.trim() });
  };

  const working = busy !== null;
  const footer =
    o.invoice_id || canVerify || canAccept || canProcess || canShip || canComplete || canRefund ? (
      <>
        {o.invoice_id ? (
          <DownloadButton url={`/api/bookings/${o.id}/invoice`} name={`${invoiceNo || ref}.pdf`} size="md">
            <FileDown aria-hidden />
            GST invoice
          </DownloadButton>
        ) : null}
        {canVerify && (
          <>
            <Button variant="outline" onClick={rejectPayment} disabled={working} className="text-down">
              {busy === "reject-payment" ? <Spinner /> : <CircleX aria-hidden />}
              Reject payment
            </Button>
            <Button onClick={verify} disabled={working}>
              {busy === "verify" ? <Spinner /> : <Banknote aria-hidden />}
              Verify payment
            </Button>
          </>
        )}
        {canAccept && (
          <Button onClick={accept} disabled={working}>
            {busy === "accept" ? <Spinner /> : <FileCheck2 aria-hidden />}
            Accept and invoice
          </Button>
        )}
        {canProcess && (
          <Button variant="outline" onClick={() => setStatus("Processing")} disabled={working}>
            {busy === "Processing" ? <Spinner /> : <Cog aria-hidden />}
            Start processing
          </Button>
        )}
        {canShip && (
          <Button onClick={() => setStatus("Shipped")} disabled={working}>
            {busy === "Shipped" ? <Spinner /> : <Truck aria-hidden />}
            Mark shipped
          </Button>
        )}
        {canComplete && (
          <Button onClick={() => setStatus("Completed")} disabled={working}>
            {busy === "Completed" ? <Spinner /> : <PackageCheck aria-hidden />}
            Mark completed
          </Button>
        )}
        {canRefund && (
          <Button onClick={recordRefund} disabled={working}>
            {busy === "refund" ? <Spinner /> : <CircleDollarSign aria-hidden />}
            Record refund
          </Button>
        )}
      </>
    ) : undefined;

  return (
    <Sheet open={id !== null} onClose={onClose} eyebrow="Order" title={ref} footer={footer} wide={staff}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={o.status} />
          {pay && <span className="rounded-full bg-navy/[0.06] px-2.5 py-1 text-xs font-semibold text-muted">Payment: {pay}</span>}
          {Boolean(o.refund_due) && <span className="rounded-full bg-amber-soft px-2.5 py-1 text-xs font-bold text-amber-ink">Refund due</span>}
          {!o.refund_due && o.refunded_at && (
            <span className="rounded-full bg-navy/[0.06] px-2.5 py-1 text-xs font-semibold text-muted">Refunded{o.refund_reference ? ` · ${o.refund_reference}` : ""}</span>
          )}
          <span className="text-sm text-faint">Placed {dateShort(o.created_at)}</span>
        </div>

        {step && <p className={cn("rounded-2xl p-4 text-sm", TONE[step.tone])}>{step.text}</p>}

        {o.rejection_reason && (pay === "Failed" || FINISHED.includes(o.status)) && (
          <div className="rounded-2xl bg-down-soft p-4 text-sm text-down">
            <p className="font-bold">{pay === "Failed" && !FINISHED.includes(o.status) ? "Why the payment was rejected" : "Reason"}</p>
            <p className="mt-1 whitespace-pre-line">{o.rejection_reason}</p>
          </div>
        )}

        {canPay && <PaymentForm order={o} busy={busy === "pay"} onSubmit={(body) => run("pay", `/api/bookings/${o.id}/payment`, body)} />}

        <dl className="divide-y divide-line">
          {showCustomer && <Row k="Buyer" v={o.customer_name || "—"} />}
          {showCustomer && o.customer_email && <Row k="Email" v={o.customer_email} />}
          <Row k="Product" v={o.product_type} />
          <Row k="Quantity" v={qty(o.quantity, unitFor(o.product_type))} />
          {o.unit_price != null && <Row k="Rate" v={`${inr(o.unit_price)} / ${unitFor(o.product_type) || "unit"}`} />}
        </dl>

        <div className="rounded-2xl bg-navy/[0.04] p-4">
          <dl className="divide-y divide-line">
            {o.taxable_amount != null && <Row k="Taxable value" v={inr(o.taxable_amount)} />}
            {o.tax_amount != null && <Row k={o.billing_state_code && o.billing_state_code !== COMPANY_STATE_CODE ? "IGST 18%" : "GST 18% (CGST + SGST)"} v={inr(o.tax_amount)} />}
            <Row k="Grand total" v={<span className="text-base">{o.grand_total != null ? inr(o.grand_total) : "—"}</span>} />
          </dl>
        </div>

        <dl className="divide-y divide-line">
          {o.payment_method && <Row k="Payment method" v={o.payment_method} />}
          {o.payment_reference && <Row k="Transaction / UTR" v={<span className="font-mono">{o.payment_reference}</span>} />}
          {o.payment_date && <Row k="Submitted" v={dateShort(o.payment_date)} />}
          {o.payment_verified_at && <Row k="Verified" v={dateShort(o.payment_verified_at)} />}
          {invoiceNo && <Row k="GST invoice" v={invoiceNo} />}
          {o.shipped_at && <Row k="Shipped" v={dateShort(o.shipped_at)} />}
        </dl>

        {(o.billing_name || o.billing_gstin || o.billing_address) && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-faint">Billed to</p>
            <p className="mt-1 text-sm font-semibold text-ink">{o.billing_name || o.customer_name}</p>
            {o.billing_gstin && <p className="font-mono text-xs text-muted">GSTIN {o.billing_gstin}</p>}
            {o.billing_address && <p className="whitespace-pre-line text-sm text-muted">{o.billing_address}</p>}
            {o.billing_state && <p className="text-sm text-muted">Place of supply: {o.billing_state}</p>}
          </div>
        )}
        {o.delivery_address && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-faint">Delivery address</p>
            <p className="mt-1 whitespace-pre-line text-sm text-ink">{o.delivery_address}</p>
          </div>
        )}
        {o.notes && (
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-faint">Notes</p>
            <p className="mt-1 whitespace-pre-line text-sm text-ink">{o.notes}</p>
          </div>
        )}

        {staff && <Timeline state={events} />}

        {canClose && (
          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            <Button variant="ghost" onClick={() => close("reject")} disabled={working} className="text-down">
              {busy === "reject" ? <Spinner /> : <Ban aria-hidden />}
              Reject order
            </Button>
            <Button variant="ghost" onClick={() => close("cancel")} disabled={working} className="text-down">
              {busy === "cancel" ? <Spinner /> : <CircleX aria-hidden />}
              Cancel order
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

function PaymentForm({ order, busy, onSubmit }: { order: Booking; busy: boolean; onSubmit: (body: { payment_method: string; payment_reference: string }) => Promise<boolean> }) {
  const res = useApi<PaymentDetailsResponse>("/api/settings/payment-details");
  // UPI and Cash always; bank transfer only once the Admin has saved bank details (server decides).
  const methods = res.data?.payment_methods ?? ["UPI", "Cash"];
  const [picked, setPicked] = useState<string>();
  const method = picked && methods.includes(picked) ? picked : methods.includes(order.payment_method ?? "") ? order.payment_method! : methods[0];
  const [refNo, setRefNo] = useState("");
  const [error, setError] = useState<string>();
  const cash = method === "Cash";
  const submit = async () => {
    const v = refNo.trim();
    if (!v) return setError(cash ? "Enter the cash receipt number" : "Enter the UPI / bank transaction reference");
    if (!PAYMENT_REF_RE.test(v)) return setError("6–40 letters, digits, '_', '-' or '/'");
    setError(undefined);
    if (await onSubmit({ payment_method: method, payment_reference: v })) setRefNo("");
  };
  return (
    <form
      className="space-y-4 rounded-2xl border border-line-2 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-bold text-ink">Pay for this order</p>
        <p className="text-lg font-extrabold tabular-nums text-ink">{inr(order.grand_total)}</p>
      </div>
      <div role="radiogroup" aria-label="Payment method" className="flex flex-wrap gap-2">
        {methods.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={method === m}
            onClick={() => setPicked(m)}
            className={cn(
              "focus-ring inline-flex h-11 items-center rounded-full px-4 text-sm font-semibold transition-colors",
              method === m ? "bg-navy text-white" : "bg-navy/[0.05] text-muted hover:text-ink",
            )}
          >
            {m}
          </button>
        ))}
      </div>
      <PayTo res={res} method={method} order={order} />
      <Field
        label={cash ? "Cash receipt number" : method === "UPI" ? "UPI transaction ID / UTR" : "Bank UTR / transaction reference"}
        error={error}
        hint={cash ? "From the receipt the plant counter gives you." : "Shown on your UPI app or bank receipt."}
      >
        {(p) => <Input {...p} value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder={cash ? "e.g. RCPT-0012" : "e.g. 412345678901"} autoComplete="off" maxLength={40} />}
      </Field>
      <Button type="submit" disabled={busy} className="w-full sm:w-auto">
        {busy ? <Spinner /> : <CheckCircle2 aria-hidden />}
        Submit for verification
      </Button>
    </form>
  );
}

function Timeline({ state }: { state: ReturnType<typeof useApi<{ success: boolean; data: BookingEvent[] }>> }) {
  const list = state.data?.data ?? [];
  return (
    <section aria-labelledby="order-history">
      <h3 id="order-history" className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-faint">
        <History aria-hidden className="size-4" />
        History
      </h3>
      {state.error ? (
        <ErrorState message={state.error} onRetry={state.reload} />
      ) : state.loading && !state.data ? (
        <Skeleton className="h-24" />
      ) : list.length === 0 ? (
        <p className="text-sm text-faint">No history recorded for this order.</p>
      ) : (
        <ol className="space-y-3 border-l-2 border-line pl-4">
          {list.map((e) => (
            <li key={e.id} className="relative">
              <span aria-hidden className="absolute -left-[1.4rem] top-1.5 size-2.5 rounded-full bg-brand" />
              <p className="text-sm font-semibold text-ink">
                {ACTION_LABEL[e.action] ?? (e.to_status ? `Moved to ${e.to_status}` : e.action)}
              </p>
              <p className="text-xs text-faint">
                {dateShort(e.created_at)}
                {e.actor_name ? ` · ${e.actor_name}` : ""}
              </p>
              {e.note && <p className="mt-0.5 whitespace-pre-line text-sm text-muted">{e.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Where to pay for the chosen method, from GET /api/settings/payment-details (set by the Admin; no defaults). */
function PayTo({ res, method, order }: { res: ReturnType<typeof useApi<PaymentDetailsResponse>>; method: string; order: Booking }) {
  if (res.loading && !res.data) return <Skeleton className="h-24" />;
  if (res.error) return <ErrorState message={res.error} onRetry={res.reload} />;
  const r = res.data;
  const box = "rounded-xl bg-navy/[0.04] p-3 text-sm";
  if (method === "Cash") {
    return (
      <p className={cn(box, "text-muted")}>
        Pay <span className="font-semibold text-ink">{inr(order.grand_total)}</span> in cash at the plant counter
        ({COMPANY.location}) and enter the receipt number below. The accountant confirms it before the order is accepted.
      </p>
    );
  }
  if (method === "UPI") {
    const upi = r?.data.upi_id;
    if (!upi) {
      return (
        <p role="alert" className="rounded-xl border border-amber-300/70 bg-amber-50 p-3 text-sm text-amber-900">
          The plant’s UPI ID is not set up yet. Please choose Cash or contact the plant before paying.
        </p>
      );
    }
    const link = `upi://pay?${new URLSearchParams({ pa: upi, pn: COMPANY.name, am: Number(order.grand_total).toFixed(2), cu: "INR", tn: `Order ${orderRef(order)}` })}`;
    return (
      <div className={cn(box, "space-y-2")}>
        <p className="text-xs font-semibold uppercase tracking-wider text-faint">Pay by UPI to</p>
        <p className="break-all font-mono text-base font-semibold text-ink">{upi}</p>
        <a href={link} className="focus-ring inline-flex h-11 items-center gap-2 rounded-full bg-brand px-4 font-semibold text-white hover:bg-brand-strong">
          Open UPI app to pay {inr(order.grand_total)}
        </a>
        <p className="text-xs text-faint">On a phone this opens GPay, PhonePe, Paytm or your bank’s app with the amount filled in.</p>
      </div>
    );
  }
  if (!r?.bank_configured) return <PaymentDetailsWarning missing={r?.missing} />;
  const d = r.data;
  const row = (k: string, v: string | null, mono = false) =>
    v ? (
      <>
        <dt className="text-faint">{k}</dt>
        <dd className={cn("min-w-0 break-words font-semibold text-ink", mono && "font-mono")}>{v}</dd>
      </>
    ) : null;
  return (
    <dl className={box}>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-faint">Pay to</p>
      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {row("Beneficiary", d.account_holder)}
        {row("Bank", d.branch ? `${d.bank_name}, ${d.branch}` : d.bank_name)}
        {row("Account", d.account_number, true)}
        {row("IFSC", d.ifsc, true)}
      </div>
    </dl>
  );
}
