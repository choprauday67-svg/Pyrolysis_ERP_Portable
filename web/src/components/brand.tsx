import { motion, type HTMLMotionProps } from "motion/react";
import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  return (
    <img
      src="/assets/logo-mark.png"
      alt=""
      width={256}
      height={256}
      className={cn("size-10 shrink-0 rounded-full bg-white object-contain", className)}
    />
  );
}

export function Wordmark({ light = false, className }: { light?: boolean; className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <LogoMark />
      <span className="leading-tight">
        <span className={cn("block text-[15px] font-extrabold tracking-tight", light ? "text-white" : "text-navy")}>
          Harit Mangal
        </span>
        <span className={cn("block text-[11px] font-semibold uppercase tracking-[0.14em]", light ? "text-white/70" : "text-faint")}>
          Industries
        </span>
      </span>
    </span>
  );
}

/** Fades and lifts content in once it scrolls into view (skipped with reduced motion). */
export function Reveal({ delay = 0, className, ...props }: HTMLMotionProps<"div"> & { delay?: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-60px" }}
      transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1], delay }}
      className={className}
      {...props}
    />
  );
}

export function Eyebrow({ children, light = false }: { children: React.ReactNode; light?: boolean }) {
  return (
    <p
      className={cn(
        "inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em]",
        light ? "text-brand-soft" : "text-brand-ink",
      )}
    >
      <span aria-hidden className={cn("h-px w-6", light ? "bg-brand-soft/70" : "bg-brand-ink/60")} />
      {children}
    </p>
  );
}
