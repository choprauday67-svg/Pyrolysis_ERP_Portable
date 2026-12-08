import { animate, motion, useInView, useReducedMotion } from "motion/react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Minus, RefreshCw } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { toNum } from "@/lib/format";
import { cn } from "@/lib/utils";

/* ── Data loading ──────────────────────────────────────────────────────────── */

export interface ApiState<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  reload: () => void;
}

export function useApi<T>(path: string | null): ApiState<T> {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: path !== null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    const ctl = new AbortController();
    setState((s) => ({ ...s, loading: true, error: undefined }));
    api<T>(path, { signal: ctl.signal })
      .then((data) => setState({ data, loading: false }))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setState({ loading: false, error: err instanceof Error ? err.message : "Request failed" });
      });
    return () => ctl.abort();
  }, [path, tick]);
  return { data: state.data, error: state.error, loading: state.loading, reload: () => setTick((t) => t + 1) };
}

/* ── Layout ────────────────────────────────────────────────────────────────── */

export function Card({
  title,
  action,
  className,
  children,
  i = 0,
  labelledBy,
}: {
  title?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
  i?: number;
  labelledBy?: string;
}) {
  const id = useId();
  return (
    <motion.section
      aria-labelledby={title ? (labelledBy ?? id) : undefined}
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1], delay: 0.05 + i * 0.05 }}
      className={cn("glass flex min-w-0 flex-col rounded-[1.6rem] p-5 sm:p-6", className)}
    >
      {(title || action) && (
        <div className="mb-4 flex items-center justify-between gap-3">
          {title && (
            <h2 id={labelledBy ?? id} className="text-[15px] font-bold tracking-tight text-ink">
              {title}
            </h2>
          )}
          {action}
        </div>
      )}
      {children}
    </motion.section>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-xl bg-navy/[0.07]", className)} />;
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-2xl bg-down-soft p-4 text-sm text-down">
      <p className="flex items-start gap-2 font-medium">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        {message}
      </p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-full bg-white px-3.5 text-sm font-semibold text-ink shadow-lift"
        >
          <RefreshCw aria-hidden className="size-3.5" />
          Try again
        </button>
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl bg-navy/[0.04] px-4 py-6 text-center text-sm text-faint">{children}</p>;
}

/* ── Numbers ───────────────────────────────────────────────────────────────── */

/** Counts up to the value once visible; shows the final value at once with reduced motion. */
export function CountUp({ value, format }: { value: number; format: (n: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(reduce ? value : 0);
  useEffect(() => {
    if (!inView) return;
    if (reduce) {
      setShown(value);
      return;
    }
    const ctl = animate(0, value, { duration: 1.1, ease: [0.16, 1, 0.3, 1], onUpdate: setShown });
    return () => ctl.stop();
  }, [inView, value, reduce]);
  return (
    <span ref={ref} aria-label={format(value)}>
      <span aria-hidden>{format(shown)}</span>
    </span>
  );
}

const TONES = {
  brand: "bg-brand-soft text-brand-ink",
  amber: "bg-amber-soft text-amber-ink",
  info: "bg-info-soft text-info",
  navy: "bg-navy/[0.08] text-navy",
} as const;

export function KpiTile({
  icon,
  label,
  value,
  format,
  sub,
  tone = "brand",
  title,
  i = 0,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  format: (n: number) => string;
  sub?: ReactNode;
  tone?: keyof typeof TONES;
  title?: string;
  i?: number;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1], delay: i * 0.06 }}
      className="glass rounded-[1.6rem] p-5"
    >
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-muted">{label}</p>
        <span className={cn("grid size-9 place-items-center rounded-xl [&_svg]:size-[18px]", TONES[tone])}>{icon}</span>
      </div>
      <p className="mt-3 text-[1.75rem] font-extrabold leading-none tracking-tight text-ink" title={title}>
        <CountUp value={value} format={format} />
      </p>
      {sub && <div className="mt-2.5 text-[13px] leading-snug text-faint">{sub}</div>}
    </motion.div>
  );
}

export function Trend({ value }: { value: number }) {
  const Icon = value > 0.1 ? ArrowUpRight : value < -0.1 ? ArrowDownRight : Minus;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-bold",
        value > 0.1 ? "bg-up-soft text-up" : value < -0.1 ? "bg-down-soft text-down" : "bg-navy/[0.06] text-muted",
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">{value > 0.1 ? "up" : value < -0.1 ? "down" : "unchanged"}</span>
      {Math.abs(value).toFixed(2)}%
    </span>
  );
}

/* ── Charts ────────────────────────────────────────────────────────────────── */

export interface Point {
  label: string;
  value: number;
}

const pad = { t: 12, r: 8, b: 26, l: 8 };

/** Area chart with a hover/focus read-out. Data must be in chronological order. */
export function AreaChart({
  data,
  format,
  color = "var(--color-brand)",
  height = 220,
  label,
  baseline = "zero",
  ticks = 6,
}: {
  data: Point[];
  format: (n: number) => string;
  color?: string;
  height?: number;
  label: string;
  /** "zero" for quantities; "auto" zooms the scale to the data range (prices). */
  baseline?: "zero" | "auto";
  /** Roughly how many axis labels to show. */
  ticks?: number;
}) {
  const gid = useId().replace(/:/g, "");
  const [active, setActive] = useState<number | null>(null);
  const reduce = useReducedMotion();
  const W = 600;
  const H = height;

  const { pts, max, line, area } = useMemo(() => {
    const vals = data.map((d) => toNum(d.value));
    const hi = Math.max(...vals, baseline === "zero" ? 1 : -Infinity);
    const lo = Math.min(...vals);
    const span = Math.max(hi - lo, Math.abs(hi) * 0.01, 0.01);
    const mn = baseline === "zero" ? 0 : lo - span * 0.25;
    const mx = baseline === "zero" ? hi * 1.12 : hi + span * 0.25;
    const n = Math.max(1, data.length - 1);
    const p = vals.map((v, idx) => ({
      x: pad.l + (idx / n) * (W - pad.l - pad.r),
      y: pad.t + (1 - (v - mn) / (mx - mn)) * (H - pad.t - pad.b),
    }));
    const ln = p.map((q, idx) => `${idx ? "L" : "M"}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ");
    const ar = p.length ? `${ln} L${p[p.length - 1].x.toFixed(1)},${H - pad.b} L${p[0].x.toFixed(1)},${H - pad.b} Z` : "";
    return { pts: p, max: mx, line: ln, area: ar };
  }, [data, H, baseline]);

  if (!data.length) return <Empty>No data yet.</Empty>;

  const vals = data.map((d) => toNum(d.value));
  const latest = vals[vals.length - 1];
  const summary = `${label}: ${data.length} points from ${data[0].label} to ${data[data.length - 1].label}. Latest ${format(latest)}, highest ${format(Math.max(...vals))}, lowest ${format(Math.min(...vals))}.`;
  const a = active !== null ? pts[active] : null;
  const tickEvery = Math.max(1, Math.ceil(data.length / ticks));

  const pick = (clientX: number, rect: DOMRect) => {
    const x = ((clientX - rect.left) / rect.width) * W;
    let best = 0;
    pts.forEach((p, idx) => {
      if (Math.abs(p.x - x) < Math.abs(pts[best].x - x)) best = idx;
    });
    setActive(best);
  };

  return (
    <div className="relative">
      <p className="sr-only">{summary}</p>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-pan-y overflow-visible"
        style={{ height }}
        preserveAspectRatio="none"
        role="img"
        aria-label={summary}
        tabIndex={0}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive(data.length - 1)}
        onBlur={() => setActive(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setActive((v) => Math.max(0, (v ?? data.length - 1) - 1));
          if (e.key === "ArrowRight") setActive((v) => Math.min(data.length - 1, (v ?? 0) + 1));
        }}
      >
        <defs>
          <linearGradient id={`g${gid}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.32" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line
            key={f}
            x1={pad.l}
            x2={W - pad.r}
            y1={pad.t + f * (H - pad.t - pad.b)}
            y2={pad.t + f * (H - pad.t - pad.b)}
            stroke="var(--color-line)"
            strokeDasharray="3 5"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <motion.path
          d={area}
          fill={`url(#g${gid})`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reduce ? 0 : 0.8, delay: 0.3 }}
        />
        <motion.path
          d={line}
          fill="none"
          stroke={color}
          strokeWidth={2.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          initial={{ pathLength: reduce ? 1 : 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 1.2, ease: [0.65, 0, 0.35, 1] }}
        />
        {a && (
          <line x1={a.x} x2={a.x} y1={pad.t} y2={H - pad.b} stroke="var(--color-line-2)" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
      {/* Axis labels in HTML: SVG text would be stretched by preserveAspectRatio="none". */}
      <div aria-hidden className="relative -mt-5 h-5 text-[11px] text-faint">
        {data.map((d, idx) =>
          idx % tickEvery === 0 || idx === data.length - 1 ? (
            <span
              key={`${d.label}-${idx}`}
              className={cn(
                "absolute top-0 whitespace-nowrap",
                idx === 0 ? "" : idx === data.length - 1 ? "-translate-x-full" : "-translate-x-1/2",
                idx !== data.length - 1 && idx !== 0 && data.length - 1 - idx < tickEvery / 2 && "hidden",
              )}
              style={{ left: `${(pts[idx].x / W) * 100}%` }}
            >
              {d.label}
            </span>
          ) : null,
        )}
      </div>
      {a && active !== null && (
        <div
          aria-hidden
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-full rounded-xl bg-navy px-3 py-2 text-xs text-white shadow-pop"
          style={{ left: `${(a.x / W) * 100}%`, top: `${(a.y / H) * height - 10}px` }}
        >
          <p className="font-semibold text-white/70">{data[active].label}</p>
          <p className="mt-0.5 text-sm font-bold">{format(vals[active])}</p>
        </div>
      )}
      {a && (
        <span
          aria-hidden
          className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
          style={{ left: `${(a.x / W) * 100}%`, top: `${(a.y / H) * height}px`, background: color }}
        />
      )}
      <span className="sr-only">Maximum on scale {format(max)}</span>
    </div>
  );
}

/** Progress ring (0–100). */
export function Ring({ value, size = 132, label }: { value: number; size?: number; label: string }) {
  const r = (size - 16) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, value));
  const reduce = useReducedMotion();
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }} role="img" aria-label={`${label}: ${v.toFixed(1)}%`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-line)" strokeWidth={12} />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--color-brand)"
          strokeWidth={12}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: reduce ? c * (1 - v / 100) : c }}
          animate={{ strokeDashoffset: c * (1 - v / 100) }}
          transition={{ duration: 1.2, ease: [0.16, 1, 0.3, 1] }}
        />
      </svg>
      <div aria-hidden className="absolute text-center">
        <p className="text-2xl font-extrabold tracking-tight text-ink">{v.toFixed(1)}%</p>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-faint">{label}</p>
      </div>
    </div>
  );
}

/** Horizontal level bar: value against a low-stock threshold. */
export function LevelBar({ value, threshold, color = "var(--color-brand)" }: { value: number; threshold?: number; color?: string }) {
  const max = Math.max(value, (threshold ?? 0) * 2, 1);
  const low = threshold !== undefined && value < threshold;
  return (
    <div className="relative h-2.5 overflow-hidden rounded-full bg-navy/[0.07]">
      <motion.div
        className="h-full rounded-full"
        style={{ background: low ? "var(--color-down)" : color, originX: 0 }}
        initial={{ scaleX: 0 }}
        animate={{ scaleX: Math.min(1, value / max) }}
        transition={{ duration: 1, ease: [0.16, 1, 0.3, 1], delay: 0.2 }}
      />
      {threshold !== undefined && (
        <span aria-hidden className="absolute inset-y-0 w-0.5 bg-ink/40" style={{ left: `${(threshold / max) * 100}%` }} />
      )}
    </div>
  );
}
