/**
 * Users (Admin only) — replaces frontend/users.html.
 * Roles that can be assigned: Admin, Accountant, Buyer. Accounts that still
 * carry the retired "Production Employee" role are shown so the Admin can
 * move them to another role or deactivate them; they can't sign in.
 */
import { Pencil, Power, RefreshCw, Trash2, UserPlus } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { dateShort } from "@/lib/format";
import type { UserRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { errText, Field, Input, SearchBox, Select, Sheet, Spinner, Table, td, useConfirm, useToast } from "./kit";
import { PageHeader } from "./views";
import { Card, Empty, ErrorState, Skeleton, useApi } from "./widgets";

const ROLES = ["Admin", "Accountant", "Buyer"] as const;
const ROLE_TONE: Record<string, string> = {
  Admin: "bg-navy text-white",
  Accountant: "bg-amber-soft text-amber-ink",
  Buyer: "bg-brand-soft text-brand-ink",
};
const active = (u: UserRow) => u.is_active === 1 || u.is_active === true;

function RoleBadge({ role }: { role: string }) {
  const retired = !(ROLES as readonly string[]).includes(role);
  return (
    <span className={cn("inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold", retired ? "bg-down-soft text-down" : ROLE_TONE[role])}>
      {retired ? `${role} · retired` : role}
    </span>
  );
}

export function UsersView() {
  const { user: me } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const list = useApi<{ users: UserRow[] }>("/api/users");
  const [q, setQ] = useState("");
  const [role, setRole] = useState("");
  const [editing, setEditing] = useState<UserRow | "new" | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const all = useMemo(() => list.data?.users ?? [], [list.data]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter((u) => (!role || u.role === role) && (!s || u.name?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s)));
  }, [all, q, role]);
  const roleOptions = useMemo(() => [...new Set([...ROLES, ...all.map((u) => u.role)])], [all]);

  const toggle = async (u: UserRow) => {
    const next = !active(u);
    if (!next) {
      const ok = await confirm({ title: `Deactivate ${u.name}?`, body: "They are signed out and can't sign in until an Admin activates the account again.", confirmLabel: "Deactivate", danger: true });
      if (!ok) return;
    }
    setBusyId(u.id);
    try {
      const r = await api<{ message?: string }>(`/api/users/${u.id}/status`, { method: "PATCH", body: { is_active: next } });
      toast(r.message || `User account ${next ? "activated" : "deactivated"}`);
      list.reload();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusyId(null);
    }
  };
  const remove = async (u: UserRow) => {
    const ok = await confirm({
      title: `Delete ${u.name}?`,
      body: "This permanently removes the account. Users with orders or verified payments can't be deleted — deactivate them instead.",
      confirmLabel: "Delete user",
      danger: true,
    });
    if (!ok) return;
    setBusyId(u.id);
    try {
      await api(`/api/users/${u.id}`, { method: "DELETE" });
      toast("User deleted");
      list.reload();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <PageHeader
        title="Users"
        sub="Staff and buyer accounts. Role or status changes sign the person out everywhere."
        action={
          <Button onClick={() => setEditing("new")}>
            <UserPlus aria-hidden />
            Add user
          </Button>
        }
      />
      <Card i={0}>
        <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-2">
            <label htmlFor="role-filter" className="sr-only">
              Filter by role
            </label>
            <Select id="role-filter" value={role} onChange={(e) => setRole(e.target.value)} className="h-11 w-auto rounded-full">
              <option value="">All roles</option>
              {roleOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
            <Button variant="ghost" size="icon" onClick={list.reload} aria-label="Refresh">
              <RefreshCw aria-hidden className={cn(list.loading && "animate-spin")} />
            </Button>
          </div>
          <SearchBox value={q} onChange={setQ} label="Search name or email" className="md:w-80" />
        </div>
        {list.error ? (
          <ErrorState message={list.error} onRetry={list.reload} />
        ) : list.loading && !list.data ? (
          <Skeleton className="h-64" />
        ) : shown.length === 0 ? (
          <Empty>No user accounts match your search.</Empty>
        ) : (
          <Table head={["User", "Role", "Status", "Joined", ""]} stickyActions>
            <tbody>
              {shown.map((u) => {
                const self = me?.id === u.id;
                const on = active(u);
                return (
                  <tr key={u.id} className={cn("border-b border-line last:border-0", !on && "opacity-60")}>
                    <td className={td}>
                      <p className="font-bold text-ink">
                        {u.name} {self && <span className="text-xs font-semibold text-brand-ink">(you)</span>}
                      </p>
                      <p className="text-xs text-muted">{u.email}</p>
                    </td>
                    <td className={td}>
                      <RoleBadge role={u.role} />
                    </td>
                    <td className={td}>
                      <span className={cn("inline-flex items-center gap-1.5 text-sm font-semibold", on ? "text-brand-ink" : "text-faint")}>
                        <span aria-hidden className={cn("size-2 rounded-full", on ? "bg-brand" : "bg-faint")} />
                        {on ? "Active" : "Deactivated"}
                      </span>
                    </td>
                    <td className={cn(td, "whitespace-nowrap text-muted")}>{u.created_at ? dateShort(u.created_at) : "—"}</td>
                    <td className={cn(td, "text-right")}>
                      <div className="flex justify-end gap-1">
                        <button type="button" onClick={() => setEditing(u)} className="focus-ring grid size-10 place-items-center rounded-full text-muted hover:bg-navy/[0.06] hover:text-ink" aria-label={`Edit ${u.name}`}>
                          <Pencil aria-hidden className="size-4" />
                        </button>
                        {!self && (
                          <>
                            <button
                              type="button"
                              disabled={busyId === u.id}
                              onClick={() => toggle(u)}
                              className="focus-ring grid size-10 place-items-center rounded-full text-muted hover:bg-amber-soft hover:text-amber-ink disabled:opacity-50"
                              aria-label={`${on ? "Deactivate" : "Activate"} ${u.name}`}
                              title={on ? "Deactivate" : "Activate"}
                            >
                              <Power aria-hidden className="size-4" />
                            </button>
                            <button
                              type="button"
                              disabled={busyId === u.id}
                              onClick={() => remove(u)}
                              className="focus-ring grid size-10 place-items-center rounded-full text-muted hover:bg-down-soft hover:text-down disabled:opacity-50"
                              aria-label={`Delete ${u.name}`}
                            >
                              <Trash2 aria-hidden className="size-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
      <UserSheet
        key={editing === null ? "closed" : editing === "new" ? "new" : editing.id}
        target={editing}
        self={editing !== null && editing !== "new" && editing.id === me?.id}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          list.reload();
        }}
      />
    </>
  );
}

function UserSheet({ target, self, onClose, onSaved }: { target: UserRow | "new" | null; self: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const u = target && target !== "new" ? target : null;
  const [name, setName] = useState(u?.name ?? "");
  const [email, setEmail] = useState(u?.email ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<string>(u && (ROLES as readonly string[]).includes(u.role) ? u.role : u ? "" : "Buyer");
  const [isActive, setIsActive] = useState(u ? active(u) : true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = "Name is required";
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) e.email = "Please provide a valid email address";
    if (!u && password.length < 10) e.password = "Password must be at least 10 characters long";
    if (u && password && password.length < 10) e.password = "Password must be at least 10 characters long";
    if (!role) e.role = "Choose a role";
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      if (u) {
        const body: Record<string, unknown> = { name: name.trim(), email: email.trim(), role, is_active: isActive };
        if (password.trim()) body.password = password;
        await api(`/api/users/${u.id}`, { method: "PUT", body });
        toast("User account updated");
      } else {
        await api("/api/users", { method: "POST", body: { name: name.trim(), email: email.trim(), password, role, is_active: isActive } });
        toast("User account created");
      }
      onSaved();
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={target !== null}
      onClose={onClose}
      eyebrow={u ? "Edit user" : "New user"}
      title={u ? u.name : "Add user"}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Spinner />}
            {u ? "Save changes" : "Create account"}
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
        {u && !(ROLES as readonly string[]).includes(u.role) && (
          <p className="rounded-2xl bg-down-soft p-3 text-sm text-down">
            This account has the retired role “{u.role}” and can’t sign in. Choose a current role, or deactivate it.
          </p>
        )}
        <Field label="Full name" error={errors.name}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />}
        </Field>
        <Field label="Email" error={errors.email}>
          {(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />}
        </Field>
        <Field label={u ? "New password (optional)" : "Password"} error={errors.password} hint={u ? "Leave empty to keep the current password. At least 10 characters." : "At least 10 characters."}>
          {(p) => <Input {...p} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Role" error={errors.role} hint={self ? "You can’t remove your own Admin access." : undefined}>
            {(p) => (
              <Select {...p} value={role} onChange={(e) => setRole(e.target.value)} disabled={self}>
                {!role && <option value="">— Choose —</option>}
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Status" hint={self ? "You can’t deactivate your own account." : undefined}>
            {(p) => (
              <Select {...p} value={isActive ? "1" : "0"} onChange={(e) => setIsActive(e.target.value === "1")} disabled={self}>
                <option value="1">Active</option>
                <option value="0">Deactivated</option>
              </Select>
            )}
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
