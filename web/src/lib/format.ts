/** Number formats used across the app (Indian grouping, as in the old frontend). */

const toNum = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : 0;
};

/** "₹ 1,23,456.00" — the old frontend's formatCurrency. */
export function inr(v: unknown): string {
  return `₹ ${toNum(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });

/** "₹ 12.4L" style for tiles; the full amount goes in a title/tooltip. */
export function inrCompact(v: unknown): string {
  const n = toNum(v);
  return Math.abs(n) < 100000 ? `₹ ${Math.round(n).toLocaleString("en-IN")}` : `₹ ${compact.format(n)}`;
}

export function qty(v: unknown, unit = "", digits = 0): string {
  const s = toNum(v).toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });
  return unit ? `${s} ${unit}` : s;
}

export function pct(v: unknown, digits = 1): string {
  return `${toNum(v).toFixed(digits)}%`;
}

export function dateShort(v: unknown): string {
  if (!v) return "—";
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

export { toNum };
