/**
 * Customers (Admin, Accountant) — replaces frontend/customers.html.
 * The Accountant adds and edits; only the Admin deletes (server-enforced).
 */
import { Pencil, Trash2, UserPlus } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Customer } from "@/lib/types";
import { cn } from "@/lib/utils";
import { errText, Field, Input, SearchBox, Sheet, Spinner, Table, td, Textarea, useConfirm, useToast } from "./kit";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, Skeleton, useApi } from "./widgets";

export function CustomersView() {
  const { user } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const list = useApi<{ customers: Customer[] }>("/api/customers");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Customer | "new" | null>(null);

  const all = useMemo(() => list.data?.customers ?? [], [list.data]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter((c) => !s || c.name.toLowerCase().includes(s) || c.gst_number.toLowerCase().includes(s) || (c.phone ?? "").includes(s));
  }, [all, q]);

  const remove = async (c: Customer) => {
    const ok = await confirm({ title: `Delete ${c.name}?`, body: "Their past invoices keep the customer details. This cannot be undone.", confirmLabel: "Delete customer", danger: true });
    if (!ok) return;
    try {
      await api(`/api/customers/${c.id}`, { method: "DELETE" });
      toast("Customer deleted");
      list.reload();
    } catch (err) {
      toast(errText(err), "error");
    }
  };

  return (
    <>
      <PageHeader
        title="Customers"
        sub="Saved billing details for invoices."
        action={
          <Button onClick={() => setEditing("new")}>
            <UserPlus aria-hidden />
            Add customer
          </Button>
        }
      />
      <Card i={0}>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted">
            <span className="font-bold text-ink">{shown.length}</span> {shown.length === 1 ? "customer" : "customers"}
          </p>
          <SearchBox value={q} onChange={setQ} label="Search name, GSTIN or phone" className="sm:w-80" />
        </div>
        {list.error ? (
          <ErrorState message={list.error} onRetry={list.reload} />
        ) : list.loading && !list.data ? (
          <Skeleton className="h-56" />
        ) : shown.length === 0 ? (
          <Empty>{all.length ? "No customers match your search." : "No customers saved yet."}</Empty>
        ) : (
          <Table head={["Name", "GSTIN", "Phone", "Address", ""]} stickyActions>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className="border-b border-line last:border-0">
                  <td className={cn(td, "font-bold text-ink")}>{c.name}</td>
                  <td className={cn(td, "font-mono text-xs text-muted")}>{c.gst_number}</td>
                  <td className={cn(td, "whitespace-nowrap text-muted")}>{c.phone || "—"}</td>
                  <td className={cn(td, "max-w-[18rem] text-muted")}>
                    <span className="line-clamp-2">{c.address}</span>
                  </td>
                  <td className={cn(td, "text-right")}>
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => setEditing(c)}
                        className="focus-ring grid size-10 place-items-center rounded-full text-muted hover:bg-navy/[0.06] hover:text-ink"
                        aria-label={`Edit ${c.name}`}
                      >
                        <Pencil aria-hidden className="size-4" />
                      </button>
                      {user?.role === "Admin" && (
                        <button
                          type="button"
                          onClick={() => remove(c)}
                          className="focus-ring grid size-10 place-items-center rounded-full text-muted hover:bg-down-soft hover:text-down"
                          aria-label={`Delete ${c.name}`}
                        >
                          <Trash2 aria-hidden className="size-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <CustomerSheet
        key={editing === null ? "closed" : editing === "new" ? "new" : editing.id}
        customer={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          list.reload();
        }}
      />
    </>
  );
}

function CustomerSheet({ customer, onClose, onSaved }: { customer: Customer | "new" | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const existing = customer && customer !== "new" ? customer : null;
  const [name, setName] = useState(existing?.name ?? "");
  const [gst, setGst] = useState(existing?.gst_number ?? "");
  const [phone, setPhone] = useState(existing?.phone ?? "");
  const [address, setAddress] = useState(existing?.address ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const body = { name: name.trim(), gst_number: gst.trim().toUpperCase(), phone: phone.trim(), address: address.trim() };
    const e: Record<string, string> = {};
    if (!body.name) e.name = "Name is required";
    if (!body.gst_number) e.gst = "GSTIN is required";
    else if (body.gst_number.length !== 15) e.gst = "GST number must be 15 characters long";
    if (!body.address) e.address = "Address is required";
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      if (existing) await api(`/api/customers/${existing.id}`, { method: "PUT", body });
      else await api("/api/customers", { method: "POST", body });
      toast(existing ? "Customer updated" : "Customer saved");
      onSaved();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={customer !== null}
      onClose={onClose}
      eyebrow={existing ? "Edit customer" : "New customer"}
      title={existing ? existing.name : "Add customer"}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Spinner />}
            {existing ? "Save changes" : "Save customer"}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field label="Name / organisation" error={errors.name}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoComplete="organization" autoFocus />}
        </Field>
        <Field label="GSTIN" error={errors.gst} hint="15 characters, e.g. 23ABCDE1234F1Z5">
          {(p) => <Input {...p} value={gst} maxLength={15} className="font-mono uppercase" onChange={(e) => setGst(e.target.value.toUpperCase())} />}
        </Field>
        <Field label="Phone (optional)">{(p) => <Input {...p} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />}</Field>
        <Field label="Billing address" error={errors.address}>
          {(p) => <Textarea {...p} rows={3} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="street-address" />}
        </Field>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
