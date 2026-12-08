/**
 * Shared building blocks for the management screens (invoices, customers,
 * users, reports): side sheet, confirm dialog, toasts, form fields, file
 * downloads. All overlays are portalled to <body> so animated cards can't trap
 * them under the sticky header.
 */
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, CheckCircle2, Loader2, Search, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { ApiError, clearSession, getToken } from "@/lib/api";
import { cn } from "@/lib/utils";

/* ── Toasts ────────────────────────────────────────────────────────────────── */

type Tone = "ok" | "error" | "warn";
interface ToastItem {
  id: number;
  tone: Tone;
  text: string;
}
const ToastCtx = createContext<(text: string, tone?: Tone) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((text: string, tone: Tone = "ok") => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs.slice(-2), { id, tone, text }]);
    window.setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), tone === "ok" ? 3500 : 6000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      {createPortal(
        <div aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-24 z-[70] flex flex-col items-center gap-2 md:bottom-6">
          <AnimatePresence>
            {items.map((t) => (
              <motion.p
                key={t.id}
                role={t.tone === "error" ? "alert" : "status"}
                initial={{ opacity: 0, y: 16, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, transition: { duration: 0.15 } }}
                className={cn(
                  "pointer-events-auto flex max-w-md items-start gap-2 rounded-2xl px-4 py-3 text-sm font-semibold shadow-pop",
                  t.tone === "ok" && "bg-navy text-white",
                  t.tone === "error" && "bg-down text-white",
                  t.tone === "warn" && "bg-amber text-navy-deep",
                )}
              >
                {t.tone === "ok" ? <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0" /> : <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />}
                {t.text}
              </motion.p>
            ))}
          </AnimatePresence>
        </div>,
        document.body,
      )}
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
export const errText = (err: unknown, fallback = "Something went wrong. Please try again.") =>
  err instanceof ApiError || err instanceof Error ? err.message : fallback;

/* ── Overlays ──────────────────────────────────────────────────────────────── */

function useDialogFocus(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);
  return ref;
}

/** Right-hand panel for forms and details. */
export function Sheet({
  open,
  onClose,
  eyebrow,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  eyebrow?: string;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const id = useId();
  const closeRef = useDialogFocus(open, onClose);
  return createPortal(
    <AnimatePresence>
      {open && (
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
            aria-labelledby={id}
            className={cn(
              "fixed inset-y-2 right-2 z-50 flex flex-col overflow-hidden rounded-[1.6rem] bg-surface shadow-pop",
              wide ? "w-[min(46rem,calc(100vw-1rem))]" : "w-[min(30rem,calc(100vw-1rem))]",
            )}
            initial={{ x: "105%" }}
            animate={{ x: 0 }}
            exit={{ x: "105%", transition: { duration: 0.2, ease: [0.65, 0, 0.35, 1] } }}
            transition={{ type: "spring", bounce: 0.12, duration: 0.5 }}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line p-5">
              <div className="min-w-0">
                {eyebrow && <p className="text-xs font-semibold uppercase tracking-wider text-faint">{eyebrow}</p>}
                <h2 id={id} className="truncate text-xl font-extrabold tracking-tight text-ink">{title}</h2>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={onClose}
                className="focus-ring grid size-11 shrink-0 place-items-center rounded-full text-faint hover:bg-navy/[0.06] hover:text-ink"
                aria-label="Close"
              >
                <X aria-hidden />
              </button>
            </div>
            {/* overflow-x-hidden: Table bleeds into the padding by sm:-mx-6 (24px) and scrolls itself when too wide. */}
            <div className="flex-1 overflow-y-auto overflow-x-hidden p-5">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line p-4 max-sm:[&>*]:grow max-sm:[&>*]:px-3">{footer}</div>}
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** Ask for a reason; the dialog won't confirm without one. */
  reasonLabel?: string;
}

/** `const confirm = useConfirm(); const r = await confirm({...})` → false, or true / the reason. */
const ConfirmCtx = createContext<(o: ConfirmOptions) => Promise<false | true | string>>(async () => false);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: false | true | string) => void }) | null>(null);
  const [reason, setReason] = useState("");
  const id = useId();
  const ask = useCallback(
    (o: ConfirmOptions) =>
      new Promise<false | true | string>((resolve) => {
        setReason("");
        setState({ ...o, resolve });
      }),
    [],
  );
  const close = useCallback(
    (v: false | true | string) => {
      state?.resolve(v);
      setState(null);
    },
    [state],
  );
  const cancel = useCallback(() => close(false), [close]);
  const cancelRef = useDialogFocus(state !== null, cancel);
  const needsReason = Boolean(state?.reasonLabel);
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      {createPortal(
        <AnimatePresence>
          {state && (
            <motion.div key="confirm" className="fixed inset-0 z-[60] grid place-items-center bg-navy-deep/45 p-4 backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.12 } }}>
              <motion.form
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={`${id}-t`}
                initial={{ y: 12, scale: 0.98 }}
                animate={{ y: 0, scale: 1 }}
                transition={{ type: "spring", bounce: 0.15, duration: 0.35 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (needsReason) {
                    if (reason.trim()) close(reason.trim());
                  } else close(true);
                }}
                className="w-full max-w-md rounded-[1.6rem] bg-surface p-6 shadow-pop"
              >
                <h2 id={`${id}-t`} className="text-lg font-extrabold tracking-tight text-ink">{state.title}</h2>
                {state.body && <div className="mt-2 text-sm text-muted">{state.body}</div>}
                {needsReason && (
                  <Field label={state.reasonLabel!} className="mt-4">
                    {(p) => <Textarea {...p} required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}
                  </Field>
                )}
                <div className="mt-6 flex flex-wrap justify-end gap-2">
                  <Button ref={cancelRef} variant="outline" onClick={cancel}>
                    Keep it
                  </Button>
                  <Button type="submit" variant={state.danger ? "primary" : "dark"} className={cn(state.danger && "bg-down hover:bg-down/90")} disabled={needsReason && !reason.trim()}>
                    {state.confirmLabel}
                  </Button>
                </div>
              </motion.form>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </ConfirmCtx.Provider>
  );
}

export const useConfirm = () => useContext(ConfirmCtx);

/* ── Form fields ───────────────────────────────────────────────────────────── */

const control =
  "w-full rounded-2xl border border-line-2 bg-white px-3.5 text-base text-ink sm:text-[15px] placeholder:text-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25 disabled:bg-navy/[0.04] disabled:text-muted aria-[invalid=true]:border-down";

interface FieldProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

/** Visible label + optional hint/error, wired to the control via ids. */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  className?: string;
  children: (p: FieldProps) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint ? `${id}-h` : "", error ? `${id}-e` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {hint && !error && (
        <p id={`${id}-h`} className="text-xs text-faint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-e`} className="text-xs font-semibold text-down">
          {error}
        </p>
      )}
    </div>
  );
}

export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(control, "h-11", className)} {...p} />;
}
export function Select({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(control, "h-11 pr-8", className)} {...p} />;
}
export function Textarea({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(control, "py-2.5", className)} {...p} />;
}

export function SearchBox({ value, onChange, label, className }: { value: string; onChange: (v: string) => void; label: string; className?: string }) {
  return (
    <div className={cn("relative", className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        aria-label={label}
        className="h-11 w-full rounded-full border border-line-2 bg-white/80 pl-10 pr-4 text-base text-ink sm:text-sm placeholder:text-faint focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25"
      />
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 aria-hidden className={cn("size-4 animate-spin", className)} />;
}

/** Table shell with the portal's look; wrap rows in <tbody>.
 *  `stickyActions`: below md the last column (row actions) stays pinned to the
 *  right edge while the rest of a wide table scrolls, so Edit/Delete stay
 *  reachable on phones. */
export function Table({
  head,
  children,
  minWidth = "44rem",
  stickyActions = false,
}: {
  head: ReactNode[];
  children: ReactNode;
  minWidth?: string;
  stickyActions?: boolean;
}) {
  return (
    <div className="-mx-5 overflow-x-auto px-5 sm:-mx-6 sm:px-6">
      <table
        className={cn(
          "w-full text-left text-sm",
          stickyActions &&
            "max-md:[&_tr>*:last-child]:sticky max-md:[&_tr>*:last-child]:-right-5 max-md:[&_tr>*:last-child]:bg-white/85 max-md:[&_tr>*:last-child]:pl-2 max-md:[&_tr>*:last-child]:pr-5 max-md:[&_tr>*:last-child]:backdrop-blur-md max-md:[&_tr>*:last-child]:shadow-[-10px_0_10px_-10px_rgb(15_23_42/0.3)]",
        )}
        style={{ minWidth }}
      >
        <thead>
          <tr className="border-b border-line text-xs font-semibold uppercase tracking-wider text-faint">
            {head.map((h, k) => (
              <th key={k} scope="col" className={cn("px-3 py-2.5 font-semibold first:pl-0 last:pr-0", typeof h === "string" && /^(Amount|Total|Taxable|GST|Qty|Rate|Revenue|Cost|Profit|From|To)/.test(h) && "text-right")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}
export const td = "px-3 py-3 align-middle first:pl-0 last:pr-0";

/* ── Downloads (PDF, CSV, Excel) ───────────────────────────────────────────── */

/** Same as the old frontend's downloadAuthenticatedFile: bearer token, server file name. */
export async function downloadFile(url: string, fallbackName: string) {
  const token = getToken();
  const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    if (res.status === 401 && token) {
      clearSession();
      window.location.assign("/login");
    }
    let msg = `Download failed (${res.status})`;
    try {
      msg = ((await res.json()) as { message?: string }).message || msg;
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  const m = res.headers.get("Content-Disposition")?.match(/filename="?([^"]+)"?/);
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = m?.[1] ?? fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** Button that runs an async download and reports failures as a toast. */
export function DownloadButton({ url, name, children, variant = "outline", size = "sm" }: { url: string; name: string; children: ReactNode; variant?: "outline" | "dark" | "glass"; size?: "sm" | "md" }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant={variant}
      size={size}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await downloadFile(url, name);
        } catch (err) {
          toast(errText(err), "error");
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy && <Spinner />}
      {children}
    </Button>
  );
}

/* ── Dates ─────────────────────────────────────────────────────────────────── */

/** Today in the business time zone (Asia/Kolkata), as YYYY-MM-DD. */
export function todayIST(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}
