/**
 * Workers directory (migration 006). Admin: add, edit, set inactive, delete
 * (refused by the server once a worker has advance or payroll history).
 * Accountant: read-only. Each worker has a fixed monthly salary — no
 * attendance, no pro-rata.
 */
import { Pencil, Plus, Trash2, UserRound } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { inr } from "@/lib/format";
import type { Worker, WorkerStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { errText, Field, Input, SearchBox, Select, Sheet, Spinner, Table, td, Textarea, useConfirm, useToast } from "./kit";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, Skeleton, useApi } from "./widgets";

export function WorkerStatusBadge({ status }: { status: WorkerStatus }) {
  return (
    <span className={cn("inline-flex rounded-full px-2.5 py-1 text-xs font-bold", status === "active" ? "bg-up-soft text-brand-ink" : "bg-navy/[0.06] text-muted")}>
      {status === "active" ? "Active" : "Inactive"}
    </span>
  );
}

interface Draft {
  name: string;
  phone: string;
  designation: string;
  monthly_salary: string;
  status: WorkerStatus;
  notes: string;
}
const blank: Draft = { name: "", phone: "", designation: "", monthly_salary: "", status: "active", notes: "" };
const toDraft = (w: Worker): Draft => ({
  name: w.name,
  phone: w.phone ?? "",
  designation: w.designation ?? "",
  monthly_salary: String(w.monthly_salary ?? ""),
  status: w.status,
  notes: w.notes ?? "",
});

function WorkerSheet({ editing, open, onClose, onSaved }: { editing: Worker | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [d, setD] = useState<Draft>(editing ? toDraft(editing) : blank);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setD((x) => ({ ...x, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const salary = Number(d.monthly_salary);
    if (!d.name.trim()) return toast("Enter the worker's name", "error");
    if (!(salary >= 0) || d.monthly_salary.trim() === "") return toast("Enter the monthly salary", "error");
    setBusy(true);
    try {
      const body = { ...d, monthly_salary: salary };
      if (editing) await api(`/api/workers/${editing.id}`, { method: "PUT", body });
      else await api("/api/workers", { method: "POST", body });
      toast(editing ? `Saved ${d.name.trim()}` : `Added ${d.name.trim()}`);
      onSaved();
      onClose();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      eyebrow="Workers"
      title={editing ? `Edit ${editing.name}` : "Add a worker"}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="worker-form" variant="dark" disabled={busy}>
            {busy && <Spinner />}
            {editing ? "Save changes" : "Add worker"}
          </Button>
        </>
      }
    >
      <form id="worker-form" onSubmit={submit} className="grid gap-4">
        <Field label="Name">{(p) => <Input {...p} required maxLength={120} value={d.name} onChange={set("name")} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Designation">{(p) => <Input {...p} maxLength={80} value={d.designation} onChange={set("designation")} />}</Field>
          <Field label="Phone">{(p) => <Input {...p} type="tel" maxLength={20} value={d.phone} onChange={set("phone")} />}</Field>
          <Field label="Monthly salary (₹)" hint="Fixed every month; no attendance or pro-rata.">
            {(p) => <Input {...p} type="number" min="0" step="0.01" inputMode="decimal" required value={d.monthly_salary} onChange={set("monthly_salary")} />}
          </Field>
          <Field label="Status" hint="Inactive workers keep their history but get no new advances.">
            {(p) => (
              <Select {...p} value={d.status} onChange={set("status")}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </Select>
            )}
          </Field>
        </div>
        <Field label="Notes (optional)">{(p) => <Textarea {...p} rows={3} maxLength={500} value={d.notes} onChange={set("notes")} />}</Field>
      </form>
    </Sheet>
  );
}

export function WorkersView() {
  const { user } = useAuth();
  const isAdmin = user?.role === "Admin";
  const toast = useToast();
  const confirm = useConfirm();
  const state = useApi<{ data: Worker[] }>("/api/workers");
  const [q, setQ] = useState("");
  const [sheet, setSheet] = useState<{ open: boolean; editing: Worker | null; n: number }>({ open: false, editing: null, n: 0 });
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (state.data?.data ?? []).filter((w) => !s || [w.name, w.designation, w.phone].some((v) => v?.toLowerCase().includes(s)));
  }, [state.data, q]);

  const remove = async (w: Worker) => {
    const ok = await confirm({
      title: `Delete ${w.name}?`,
      body: "Only a worker without advance or payroll history can be deleted. Otherwise set them inactive.",
      confirmLabel: "Delete worker",
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/workers/${w.id}`, { method: "DELETE" });
      toast(`Deleted ${w.name}`);
      state.reload();
    } catch (err) {
      toast(errText(err), "error");
    }
  };

  return (
    <>
      <PageHeader
        title="Workers"
        sub={isAdmin ? "Fixed monthly salaries and pending salary advances." : "Fixed monthly salaries and pending salary advances (read-only)."}
        action={
          isAdmin && (
            <Button variant="dark" onClick={() => setSheet((s) => ({ open: true, editing: null, n: s.n + 1 }))}>
              <Plus aria-hidden />
              Add worker
            </Button>
          )
        }
      />
      <Card>
        <SearchBox value={q} onChange={setQ} label="Search workers" className="mb-4 max-w-sm" />
        {state.error ? (
          <ErrorState message={state.error} onRetry={state.reload} />
        ) : state.loading && !state.data ? (
          <Skeleton className="h-48" />
        ) : !rows.length ? (
          <Empty>{q ? "No workers match your search." : "No workers yet."}</Empty>
        ) : (
          <Table head={["Worker", "Designation", "Phone", "Monthly salary", "Pending advance", "Status", ...(isAdmin ? [""] : [])]} minWidth="48rem" stickyActions={isAdmin}>
            <tbody>
              {rows.map((w) => (
                <tr key={w.id} className="border-b border-line last:border-0">
                  <td className={cn(td, "font-semibold text-ink")}>
                    <span className="flex items-center gap-2">
                      <UserRound aria-hidden className="size-4 text-faint" />
                      {w.name}
                    </span>
                    {w.notes && <span className="mt-0.5 block max-w-[16rem] truncate text-xs font-normal text-faint">{w.notes}</span>}
                  </td>
                  <td className={cn(td, "text-muted")}>{w.designation || "—"}</td>
                  <td className={cn(td, "text-muted")}>{w.phone || "—"}</td>
                  <td className={cn(td, "whitespace-nowrap tabular-nums text-ink")}>{inr(w.monthly_salary)}</td>
                  <td className={cn(td, "whitespace-nowrap tabular-nums", (w.pending_advance ?? 0) > 0 ? "font-semibold text-amber-ink" : "text-faint")}>{inr(w.pending_advance)}</td>
                  <td className={td}>
                    <WorkerStatusBadge status={w.status} />
                  </td>
                  {isAdmin && (
                    <td className={cn(td, "whitespace-nowrap text-right")}>
                      <Button size="sm" variant="ghost" aria-label={`Edit ${w.name}`} onClick={() => setSheet((s) => ({ open: true, editing: w, n: s.n + 1 }))}>
                        <Pencil aria-hidden />
                        Edit
                      </Button>
                      <Button size="sm" variant="ghost" className="text-down" aria-label={`Delete ${w.name}`} onClick={() => remove(w)}>
                        <Trash2 aria-hidden />
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <WorkerSheet
        key={sheet.n}
        open={sheet.open}
        editing={sheet.editing}
        onClose={() => setSheet((s) => ({ ...s, open: false }))}
        onSaved={state.reload}
      />
    </>
  );
}
