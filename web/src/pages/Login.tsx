import { motion } from "motion/react";
import { AlertCircle, ArrowLeft, Eye, EyeOff, Loader2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { LogoMark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { COMPANY } from "@/lib/company";
import { MEDIA } from "@/lib/media";
import { cn } from "@/lib/utils";

type Mode = "signin" | "register";
const MIN_PASSWORD = 10;

function Field({
  label,
  hint,
  error,
  type = "text",
  value,
  onChange,
  autoComplete,
  required = true,
}: {
  label: string;
  hint?: string;
  error?: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  required?: boolean;
}) {
  const id = useId();
  const [show, setShow] = useState(false);
  const isPassword = type === "password";
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold text-ink">
        {label}
      </label>
      <div className="relative mt-1.5">
        <input
          id={id}
          type={isPassword && show ? "text" : type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            "h-12 w-full rounded-2xl border bg-white/80 px-4 text-base text-ink shadow-[inset_0_1px_2px_rgb(19_32_43/0.06)] transition-colors placeholder:text-faint focus:border-brand focus:outline-none focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-brand/40",
            isPassword && "pr-12",
            error ? "border-down" : "border-line-2",
          )}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? "Hide password" : "Show password"}
            aria-pressed={show}
            className="focus-ring absolute right-1 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-xl text-faint hover:text-ink"
          >
            {show ? <EyeOff aria-hidden className="size-5" /> : <Eye aria-hidden className="size-5" />}
          </button>
        )}
      </div>
      {hint && !error && (
        <p id={`${id}-hint`} className="mt-1.5 text-sm text-faint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1.5 text-sm font-medium text-down">
          {error}
        </p>
      )}
    </div>
  );
}

export default function Login() {
  const { user, expired, signIn, register } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const mode: Mode = params.get("mode") === "register" ? "register" : "signin";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  if (user) return <Navigate to="/dashboard" replace />;

  const passwordError =
    mode === "register" && touched && password.length > 0 && password.length < MIN_PASSWORD
      ? `Use at least ${MIN_PASSWORD} characters.`
      : undefined;

  const switchMode = (m: Mode) => {
    setError(null);
    setTouched(false);
    setParams(m === "register" ? { mode: "register" } : {}, { replace: true });
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (mode === "register" && password.length < MIN_PASSWORD) return;
    setBusy(true);
    try {
      if (mode === "signin") await signIn(email.trim(), password);
      else await register(name.trim(), email.trim(), password);
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mesh grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <aside className="relative isolate hidden overflow-hidden bg-navy-deep text-white lg:block">
        <img src={MEDIA.heroTyres.src(1400)} alt="" className="absolute inset-0 -z-20 size-full object-cover opacity-40" />
        <div aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-br from-navy-deep via-navy-deep/80 to-brand-strong/40" />
        <div className="flex h-full flex-col justify-between p-12">
          <Link to="/" className="focus-ring inline-flex w-fit items-center gap-2 rounded-full text-sm font-semibold text-white/80 hover:text-white">
            <ArrowLeft aria-hidden className="size-4" />
            Back to website
          </Link>
          <div>
            <LogoMark className="size-20 ring-4 ring-white/15" />
            <p className="mt-8 max-w-md text-4xl font-extrabold leading-tight tracking-tight">
              The Harit Mangal portal for orders, invoices and production.
            </p>
            <p className="mt-4 max-w-md text-lg text-white/75">{COMPANY.cta.text}</p>
          </div>
          <p className="text-sm text-white/60">{COMPANY.copyright}</p>
        </div>
      </aside>

      <main className="flex items-center justify-center px-5 py-12">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
          className="glass w-full max-w-md rounded-[2rem] p-7 sm:p-9"
        >
          <Link to="/" className="focus-ring mb-6 inline-flex min-h-10 items-center gap-2 rounded-full text-sm font-semibold text-muted hover:text-ink lg:hidden">
            <ArrowLeft aria-hidden className="size-4" />
            Back to website
          </Link>
          <div className="flex items-center gap-3">
            <LogoMark className="size-12" />
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-navy">HARIT MANGAL INDUSTRIES</h1>
              <p className="text-sm text-faint">{mode === "signin" ? "Sign in to the portal" : "Create a buyer account"}</p>
            </div>
          </div>

          <div role="tablist" aria-label="Sign in or register" className="mt-7 grid grid-cols-2 rounded-full bg-navy/[0.06] p-1">
            {(
              [
                ["signin", "Sign In"],
                ["register", "Register as Buyer"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => switchMode(m)}
                className={cn(
                  "focus-ring relative h-11 rounded-full text-sm font-semibold transition-colors",
                  mode === m ? "text-white" : "text-muted hover:text-ink",
                )}
              >
                {mode === m && (
                  <motion.span layoutId="auth-tab" className="absolute inset-0 rounded-full bg-navy shadow-lift" transition={{ type: "spring", bounce: 0.18, duration: 0.45 }} />
                )}
                <span className="relative">{label}</span>
              </button>
            ))}
          </div>

          {expired && mode === "signin" && !error && (
            <p role="status" className="mt-5 flex items-start gap-2 rounded-2xl bg-warn-soft px-4 py-3 text-sm font-medium text-warn">
              <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
              Your session has ended. Please sign in again.
            </p>
          )}

          <form onSubmit={onSubmit} noValidate={false} className="mt-6 space-y-4">
            {mode === "register" && (
              <Field label="Full name / organization" value={name} onChange={setName} autoComplete="organization" />
            )}
            <Field label="Email address" type="email" value={email} onChange={setEmail} autoComplete="email" />
            <Field
              label={mode === "register" ? "Password (min 10 characters)" : "Password"}
              type="password"
              value={password}
              onChange={setPassword}
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              hint={mode === "register" ? "A longer passphrase is easier to remember and harder to guess." : undefined}
              error={passwordError}
            />

            {error && (
              <p role="alert" className="flex items-start gap-2 rounded-2xl bg-down-soft px-4 py-3 text-sm font-medium text-down">
                <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
                {error}
              </p>
            )}

            <Button type="submit" variant="dark" size="lg" className="w-full" disabled={busy} aria-busy={busy}>
              {busy && <Loader2 aria-hidden className="animate-spin" />}
              {mode === "signin" ? (busy ? "Signing in…" : "Sign in") : busy ? "Creating account…" : "Create buyer account"}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-faint">
            {mode === "signin" ? "New buyer? " : "Already have an account? "}
            <button
              type="button"
              onClick={() => switchMode(mode === "signin" ? "register" : "signin")}
              className="focus-ring inline-flex min-h-10 items-center rounded px-1 font-semibold text-brand-ink underline-offset-4 hover:underline"
            >
              {mode === "signin" ? "Register as a buyer" : "Sign in"}
            </button>
          </p>
        </motion.div>
      </main>
    </div>
  );
}
