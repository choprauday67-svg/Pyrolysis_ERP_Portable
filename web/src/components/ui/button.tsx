import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/** shadcn-style button. Every size keeps a 44px minimum touch target except "sm". */
export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold transition-[background-color,color,box-shadow,transform] duration-200 ease-out focus-ring disabled:pointer-events-none disabled:opacity-55 active:scale-[0.98] [&_svg]:size-[1.1em] [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-brand-strong text-white shadow-lift hover:bg-brand-ink",
        dark: "bg-navy text-white shadow-lift hover:bg-navy-deep",
        light: "bg-white text-navy shadow-lift hover:bg-brand-soft",
        glass: "glass text-ink hover:bg-white/80",
        outline: "border border-line-2 bg-transparent text-ink hover:bg-white/60",
        outlineLight: "border border-white/40 bg-white/5 text-white hover:bg-white/15",
        ghost: "bg-transparent text-ink hover:bg-white/60",
      },
      size: {
        sm: "h-9 px-3.5 text-sm",
        md: "h-11 px-5 text-sm",
        lg: "h-12 px-6 text-base",
        icon: "size-11",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
