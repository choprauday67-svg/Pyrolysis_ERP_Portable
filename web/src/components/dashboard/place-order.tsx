/**
 * Buyer: place an order (POST /api/bookings). Replaces the booking form of the
 * classic buyer dashboard. The server prices the order from the Admin-set rate
 * (live_rates) and decides CGST + SGST or IGST; the figures here are a preview.
 * After placing it the buyer lands on the order, where they submit payment.
 */
import { ShoppingCart } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { COMPANY, COMPANY_STATE_CODE, GST_STATES, GSTIN_RE } from "@/lib/company";
import { dateShort, inr, toNum } from "@/lib/format";
import type { Booking, Rate } from "@/lib/types";
import { cn } from "@/lib/utils";
import { errText, Field, Input, Select, Spinner, Textarea, useToast } from "./kit";
import { unitFor } from "./orders";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, Skeleton, useApi } from "./widgets";

const UNIT_LABEL = (product: string) => (unitFor(product) === "L" ? "litres" : "kg");
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function PlaceOrderView() {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const rates = useApi<{ success: boolean; data: Rate[] }>("/api/rates");
  const list = useMemo(() => (rates.data?.data ?? []).filter((r) => toNum(r.unit_price) > 0), [rates.data]);

  const [product, setProduct] = useState("");
  const [quantity, setQuantity] = useState("");
  const [delivery, setDelivery] = useState("");
  const [notes, setNotes] = useState("");
  const [billingName, setBillingName] = useState("");
  const [gstin, setGstin] = useState("");
  const [billingAddress, setBillingAddress] = useState("");
  const [state, setState] = useState(COMPANY_STATE_CODE);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const selected = list.find((r) => r.product_type === product) ?? list[0];
  const q = Number(quantity);
  const rate = toNum(selected?.unit_price);
  const taxable = q > 0 ? round2(rate * q) : 0;
  const gst = round2(taxable * 0.18);
  const g = gstin.trim().toUpperCase();
  const placeCode = /^\d{2}/.test(g) && GST_STATES.some(([c]) => c === g.slice(0, 2)) ? g.slice(0, 2) : state;
  const interstate = placeCode !== COMPANY_STATE_CODE;

  const onGstin = (v: string) => {
    setGstin(v);
    const code = v.trim().slice(0, 2);
    if (/^\d{2}$/.test(code) && GST_STATES.some(([c]) => c === code)) setState(code);
  };

  const submit = async () => {
    const e: Record<string, string> = {};
    if (!selected) e.product = "Choose a product";
    if (!(q > 0) || !Number.isFinite(q)) e.quantity = "Enter a quantity above 0";
    if (g && !GSTIN_RE.test(g)) e.gstin = "GSTIN must be 15 characters, e.g. 23ABCDE1234F1Z5";
    if (g && GSTIN_RE.test(g) && g.slice(0, 2) !== state) e.state = "This GSTIN belongs to a different state";
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      const r = await api<{ message?: string; bookingId: number; orderRef?: string; booking?: Booking }>("/api/bookings", {
        method: "POST",
        body: {
          product_type: selected!.product_type,
          quantity: q,
          delivery_address: delivery.trim(),
          notes: notes.trim(),
          billing_name: billingName.trim(),
          billing_gstin: g,
          billing_address: billingAddress.trim() || delivery.trim(),
          billing_state_code: state,
        },
      });
      toast(`Order ${r.orderRef ?? `#${r.bookingId}`} placed. Submit your payment to confirm it.`);
      navigate(`/dashboard/orders?order=${r.bookingId}`);
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader title="Place an order" sub={`Buy directly from the ${COMPANY.location} plant at today’s rates.`} />
      {rates.error ? (
        <ErrorState message={rates.error} onRetry={rates.reload} />
      ) : rates.loading && !rates.data ? (
        <Skeleton className="h-96" />
      ) : list.length === 0 ? (
        <Empty>No products are on sale right now. Please contact the plant.</Empty>
      ) : (
        <form
          className="grid gap-4 xl:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="space-y-4 xl:col-span-2">
            <Card i={0} title="Product">
              <div role="radiogroup" aria-label="Product" className="grid gap-2 sm:grid-cols-3">
                {list.map((r) => {
                  const on = r.product_type === selected?.product_type;
                  return (
                    <button
                      key={r.product_type}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setProduct(r.product_type)}
                      className={cn(
                        "focus-ring rounded-2xl border p-4 text-left transition-colors",
                        on ? "border-brand bg-brand-soft" : "border-line-2 bg-white/60 hover:bg-white",
                      )}
                    >
                      <p className="font-bold text-ink">{r.product_type}</p>
                      <p className="mt-1 text-lg font-extrabold tabular-nums text-ink">
                        {inr(r.unit_price)}
                        <span className="text-sm font-semibold text-muted"> / {unitFor(r.product_type) || "kg"}</span>
                      </p>
                      <p className="text-xs text-faint">Rate set {dateShort(r.updated_at)}</p>
                    </button>
                  );
                })}
              </div>
              {errors.product && <p className="mt-2 text-sm text-down">{errors.product}</p>}
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field label={`Quantity (${UNIT_LABEL(selected?.product_type ?? "")})`} error={errors.quantity}>
                  {(p) => <Input {...p} type="number" inputMode="decimal" min="0" step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="e.g. 1000" />}
                </Field>
                <Field label="Delivery address" hint="Or “Plant gate pickup”.">
                  {(p) => <Input {...p} value={delivery} onChange={(e) => setDelivery(e.target.value)} maxLength={500} placeholder="e.g. Industrial Area, Malanpur" />}
                </Field>
              </div>
              <Field label="Notes for the plant (optional)" className="mt-4">
                {(p) => <Textarea {...p} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="e.g. Deliver in 200 L drums" />}
              </Field>
            </Card>

            <Card i={1} title="GST billing details">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Legal / business name" hint={`Leave blank to use ${user?.name ?? "your account name"}.`}>
                  {(p) => <Input {...p} value={billingName} onChange={(e) => setBillingName(e.target.value)} maxLength={120} />}
                </Field>
                <Field label="GSTIN (optional)" error={errors.gstin} hint="Leave blank if unregistered.">
                  {(p) => <Input {...p} value={gstin} onChange={(e) => onGstin(e.target.value.toUpperCase())} maxLength={15} className="font-mono uppercase" placeholder="23ABCDE1234F1Z5" autoComplete="off" />}
                </Field>
                <Field label="Billing address" hint="Leave blank to use the delivery address.">
                  {(p) => <Input {...p} value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} maxLength={500} />}
                </Field>
                <Field label="State (place of supply)" error={errors.state}>
                  {(p) => (
                    <Select {...p} value={state} onChange={(e) => setState(e.target.value)}>
                      {GST_STATES.map(([code, name]) => (
                        <option key={code} value={code}>
                          {name} ({code})
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              </div>
            </Card>
          </div>

          <Card i={2} title="Order summary" className="h-fit xl:sticky xl:top-24">
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Rate</dt>
                <dd className="font-semibold tabular-nums text-ink">
                  {inr(rate)} / {unitFor(selected?.product_type ?? "") || "kg"}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Taxable value</dt>
                <dd className="font-semibold tabular-nums text-ink">{inr(taxable)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">{interstate ? "IGST 18%" : "CGST 9% + SGST 9%"}</dt>
                <dd className="font-semibold tabular-nums text-ink">{inr(gst)}</dd>
              </div>
              <div className="flex justify-between gap-3 border-t border-line pt-3 text-base">
                <dt className="font-bold text-ink">Total</dt>
                <dd className="font-extrabold tabular-nums text-ink">{inr(round2(taxable + gst))}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-faint">
              {interstate ? "Supply outside Madhya Pradesh: IGST applies." : "Supply within Madhya Pradesh: CGST + SGST apply."} The plant confirms the final amount
              when the order is placed.
            </p>
            <Button type="submit" disabled={saving} className="mt-4 w-full">
              {saving ? <Spinner /> : <ShoppingCart aria-hidden />}
              Place order
            </Button>
            <p className="mt-3 text-xs text-faint">
              Next: pay by UPI or in cash at the plant, then submit the UPI transaction ID or cash receipt number. The GST invoice is issued once the payment is verified and the order accepted.
            </p>
          </Card>
        </form>
      )}
    </>
  );
}
