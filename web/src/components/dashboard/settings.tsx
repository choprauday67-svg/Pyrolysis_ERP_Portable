/**
 * Admin: the plant's payment (beneficiary) details. Saved in the settings table
 * with POST /api/settings/bank-details (Admin only); the invoice PDF and the
 * buyer's payment screen both read them (app/payment_details.py). There are no
 * built-in defaults: until they are saved, buyers and invoices show a warning.
 */
import { AlertTriangle, Landmark, Save } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import type { PaymentDetails, PaymentDetailsResponse } from "@/lib/types";
import { errText, Field, Input, Spinner, useToast } from "./kit";
import { PageHeader } from "./views";
import { Card, ErrorState, Skeleton, useApi } from "./widgets";

const EMPTY: PaymentDetails = {
  account_holder: "",
  bank_name: "",
  account_number: "",
  ifsc: "",
  branch: "",
  upi_id: "",
};
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const UPI_RE = /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9]{1,63}$/;
const BANK_FIELDS = [
  "account_holder",
  "bank_name",
  "account_number",
  "ifsc",
] as const;

/** Shown wherever payment details are missing; never replaced by made-up values. */
export function PaymentDetailsWarning({
  missing,
  admin,
}: {
  missing?: string[];
  admin?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex gap-3 rounded-xl border border-amber-300/70 bg-amber-50 p-3 text-sm text-amber-900"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p>
        <span className="font-semibold">
          The plant’s bank details are not set up yet.
        </span>{" "}
        {admin
          ? `Buyers can pay by UPI or Cash; bank transfer is offered once these are saved${missing?.length ? ` (missing: ${missing.join(", ")})` : ""}.`
          : "Please pay by UPI or Cash, or contact the plant."}
      </p>
    </div>
  );
}

export function SettingsView() {
  const res = useApi<PaymentDetailsResponse>("/api/settings/payment-details");
  return (
    <>
      <PageHeader
        title="Settings"
        sub="Payment details used on invoices and shown to buyers when they pay."
      />
      {res.error ? (
        <ErrorState message={res.error} onRetry={res.reload} />
      ) : !res.data ? (
        <Skeleton className="h-96" />
      ) : (
        <PaymentDetailsForm initial={res.data} />
      )}
    </>
  );
}

function PaymentDetailsForm({ initial }: { initial: PaymentDetailsResponse }) {
  const toast = useToast();
  const [form, setForm] = useState<PaymentDetails>(
    () =>
      Object.fromEntries(
        Object.keys(EMPTY).map((k) => [
          k,
          initial.data[k as keyof PaymentDetails] ?? "",
        ]),
      ) as unknown as PaymentDetails,
  );
  const [errors, setErrors] = useState<
    Partial<Record<keyof PaymentDetails, string>>
  >({});
  const [saving, setSaving] = useState(false);
  const [status, setStatus] =
    useState<
      Pick<
        PaymentDetailsResponse,
        "bank_configured" | "upi_configured" | "missing"
      >
    >(initial);

  const set =
    (k: keyof PaymentDetails) => (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));
  const v = (k: keyof PaymentDetails) => (form[k] ?? "").trim();

  const save = async () => {
    const e: typeof errors = {};
    const anyBank = BANK_FIELDS.some((k) => v(k));
    if (anyBank)
      for (const k of BANK_FIELDS)
        if (!v(k)) e[k] = "Required with the other bank fields";
    if (!anyBank && !v("upi_id"))
      e.account_holder = "Enter the bank account details, a UPI ID, or both";
    const acct = v("account_number").replace(/\s+/g, "");
    if (acct && !/^\d{9,18}$/.test(acct)) e.account_number = "9 to 18 digits";
    if (v("ifsc") && !IFSC_RE.test(v("ifsc").toUpperCase()))
      e.ifsc = "4 letters, 0, then 6 letters or digits";
    if (v("upi_id") && !UPI_RE.test(v("upi_id")))
      e.upi_id = "Looks like name@bank";
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      const r = await api<PaymentDetailsResponse>(
        "/api/settings/bank-details",
        {
          method: "POST",
          body: {
            ...Object.fromEntries(
              Object.keys(EMPTY).map((k) => [k, v(k as keyof PaymentDetails)]),
            ),
            account_number: acct,
            ifsc: v("ifsc").toUpperCase(),
          },
        },
      );
      setStatus(r);
      toast(r.message ?? "Payment details saved.");
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      i={0}
      title={
        <span className="inline-flex items-center gap-2">
          <Landmark aria-hidden className="size-4" /> Payment details
        </span>
      }
      className="max-w-3xl"
    >
      {!status.bank_configured && !status.upi_configured && (
        <PaymentDetailsWarning missing={status.missing} admin />
      )}
      {!status.bank_configured && status.upi_configured && (
        <p className="rounded-xl bg-navy/[0.04] p-3 text-sm text-muted">
          Only UPI is set up; buyers won’t see bank transfer details.
        </p>
      )}
      <form
        className="mt-4 grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field
          label="Beneficiary (account holder) name"
          error={errors.account_holder}
        >
          {(p) => (
            <Input
              {...p}
              value={form.account_holder ?? ""}
              onChange={set("account_holder")}
              maxLength={100}
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="Bank name" error={errors.bank_name}>
          {(p) => (
            <Input
              {...p}
              value={form.bank_name ?? ""}
              onChange={set("bank_name")}
              maxLength={100}
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="Account number" error={errors.account_number}>
          {(p) => (
            <Input
              {...p}
              value={form.account_number ?? ""}
              onChange={set("account_number")}
              inputMode="numeric"
              maxLength={24}
              className="font-mono"
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="IFSC" error={errors.ifsc}>
          {(p) => (
            <Input
              {...p}
              value={form.ifsc ?? ""}
              onChange={set("ifsc")}
              maxLength={11}
              className="font-mono uppercase"
              autoComplete="off"
            />
          )}
        </Field>
        <Field label="Branch (optional)" error={errors.branch}>
          {(p) => (
            <Input
              {...p}
              value={form.branch ?? ""}
              onChange={set("branch")}
              maxLength={100}
              autoComplete="off"
            />
          )}
        </Field>
        <Field
          label="UPI ID (optional)"
          error={errors.upi_id}
          hint="e.g. name@bank"
        >
          {(p) => (
            <Input
              {...p}
              value={form.upi_id ?? ""}
              onChange={set("upi_id")}
              maxLength={320}
              className="font-mono"
              autoComplete="off"
            />
          )}
        </Field>
        <div className="flex items-center justify-end gap-3 sm:col-span-2">
          <p className="mr-auto text-xs text-faint">
            Only the Admin can change these. Buyers see them on the payment
            screen; invoices print them.
          </p>
          <Button type="submit" disabled={saving}>
            {saving ? <Spinner /> : <Save aria-hidden />}
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}
