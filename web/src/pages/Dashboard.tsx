import { AnimatePresence, motion } from "motion/react";
import { BarChart3, ChevronDown, Factory, FileText, HardHat, Home, IndianRupee, LayoutDashboard, LogOut, Package, PieChart, Settings, ShoppingCart, Users, UsersRound, Wallet } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Wordmark } from "@/components/brand";
import { AnalyticsView } from "@/components/dashboard/analytics";
import { CustomersView } from "@/components/dashboard/customers";
import { InvoicesView } from "@/components/dashboard/invoices";
import { ConfirmProvider, ToastProvider } from "@/components/dashboard/kit";
import { PayrollBanner, PayrollBell, PayrollNoticesProvider, PayrollView } from "@/components/dashboard/payroll";
import { PlaceOrderView } from "@/components/dashboard/place-order";
import { RatesView } from "@/components/dashboard/rates";
import { SettingsView } from "@/components/dashboard/settings";
import { PlantLog, ReportsView } from "@/components/dashboard/reports";
import { UsersView } from "@/components/dashboard/users";
import { WorkersView } from "@/components/dashboard/workers";
import { BuyerHome, OrdersView, OverviewView, ProductionView } from "@/components/dashboard/views";
import type { Role } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";

interface NavItem {
  to: string;
  label: string;
  icon: typeof Home;
  element: ReactNode;
  /** Shown in the user menu ("More") instead of the main bar. */
  more?: boolean;
}

/**
 * What each role sees. The server enforces access (Phase 6 matrix in
 * docs/KNOWN_ISSUES.md); this only shapes the menu. The Accountant sees orders
 * and production read-only; order actions, plant work and rate changes are Admin's.
 */
function navFor(role: Role): NavItem[] {
  switch (role) {
    case "Admin":
    case "Accountant":
      return [
        { to: "/dashboard", label: "Overview", icon: LayoutDashboard, element: <OverviewView /> },
        { to: "/dashboard/orders", label: "Orders", icon: Package, element: <OrdersView mine={false} /> },
        { to: "/dashboard/invoices", label: "Invoices", icon: FileText, element: <InvoicesView /> },
        {
          to: "/dashboard/production",
          label: "Production",
          icon: Factory,
          element: (
            <>
              <ProductionView />
              {role === "Admin" && <PlantLog />}
            </>
          ),
        },
        { to: "/dashboard/reports", label: "Reports", icon: BarChart3, element: <ReportsView /> },
        { to: "/dashboard/analytics", label: "Analytics", icon: PieChart, element: <AnalyticsView />, more: true },
        { to: "/dashboard/customers", label: "Customers", icon: UsersRound, element: <CustomersView />, more: true },
        { to: "/dashboard/payroll", label: "Payroll", icon: Wallet, element: <PayrollView />, more: true },
        { to: "/dashboard/workers", label: "Workers", icon: HardHat, element: <WorkersView />, more: true },
        { to: "/dashboard/rates", label: "Rates", icon: IndianRupee, element: <RatesView />, more: true },
        ...(role === "Admin"
          ? [
              { to: "/dashboard/users", label: "Users", icon: Users, element: <UsersView />, more: true },
              { to: "/dashboard/settings", label: "Settings", icon: Settings, element: <SettingsView />, more: true },
            ]
          : []),
      ];
    default:
      return [
        { to: "/dashboard", label: "Home", icon: Home, element: <BuyerHome /> },
        { to: "/dashboard/new-order", label: "Place order", icon: ShoppingCart, element: <PlaceOrderView /> },
        { to: "/dashboard/orders", label: "My orders", icon: Package, element: <OrdersView mine /> },
        { to: "/dashboard/rates", label: "Rates", icon: IndianRupee, element: <RatesView /> },
      ];
  }
}

function UserMenu({ more }: { more: NavItem[] }) {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Account menu for ${user.name}`}
        className="focus-ring flex h-11 items-center gap-2 rounded-full bg-white/70 py-1 pl-1 pr-3 shadow-lift hover:bg-white"
      >
        <span className="grid size-9 place-items-center rounded-full bg-brand-strong text-sm font-bold text-white">{initials(user.name)}</span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block max-w-[10rem] truncate text-sm font-semibold text-ink">{user.name}</span>
          <span className="block text-xs text-faint">{user.role}</span>
        </span>
        <ChevronDown aria-hidden className={cn("size-4 text-faint transition-transform", open && "rotate-180")} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-64 origin-top-right rounded-3xl bg-surface p-2 shadow-pop"
          >
            <div className="px-3 py-2">
              <p className="truncate text-sm font-semibold text-ink">{user.name}</p>
              <p className="truncate text-xs text-faint">{user.email}</p>
            </div>
            {more.length > 0 && (
              <>
                <p className="mt-1 px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-faint">More</p>
                {more.map((m) => (
                  <NavLink
                    key={m.to}
                    role="menuitem"
                    to={m.to}
                    onClick={() => setOpen(false)}
                    className={({ isActive }) =>
                      cn(
                        "focus-ring flex min-h-11 items-center gap-2 rounded-2xl px-3 text-sm font-medium hover:bg-navy/[0.05]",
                        isActive ? "bg-brand-soft text-brand-ink" : "text-ink",
                      )
                    }
                  >
                    <m.icon aria-hidden className="size-4 text-faint" />
                    {m.label}
                  </NavLink>
                ))}
              </>
            )}
            <div className="my-1 h-px bg-line" />
            <button
              type="button"
              role="menuitem"
              onClick={() => navigate("/")}
              className="focus-ring flex min-h-11 w-full items-center gap-2 rounded-2xl px-3 text-sm font-medium text-ink hover:bg-navy/[0.05]"
            >
              <Home aria-hidden className="size-4 text-faint" />
              Company website
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                signOut();
                navigate("/login", { replace: true });
              }}
              className="focus-ring flex min-h-11 w-full items-center gap-2 rounded-2xl px-3 text-sm font-semibold text-down hover:bg-down-soft"
            >
              <LogOut aria-hidden className="size-4" />
              Sign out
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  const all = navFor(user.role);
  const nav = all.filter((n) => !n.more);
  const more = all.filter((n) => n.more);

  return (
    <ToastProvider>
    <ConfirmProvider>
    <PayrollNoticesProvider enabled={user.role === "Admin"}>
    <div className="mesh min-h-dvh pb-28 lg:pb-10">
      <a
        href="#main"
        className="sr-only z-50 rounded-full bg-white px-4 py-2 font-semibold text-ink focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-40 px-3 pt-3 sm:px-5">
        <div className="glass mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 rounded-full px-2 pl-4">
          <NavLink to="/dashboard" className="focus-ring rounded-full" aria-label="Harit Mangal portal home">
            <Wordmark />
          </NavLink>
          <nav aria-label="Portal" className="hidden rounded-full bg-navy p-1 shadow-lift lg:flex">
            {nav.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end
                className={({ isActive }) =>
                  cn(
                    "focus-ring relative inline-flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors",
                    isActive ? "text-navy" : "text-white/75 hover:text-white",
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <motion.span layoutId="portal-nav" className="absolute inset-0 rounded-full bg-white" transition={{ type: "spring", bounce: 0.18, duration: 0.45 }} />
                    )}
                    <n.icon aria-hidden className="relative size-4" />
                    <span className="relative">{n.label}</span>
                  </>
                )}
              </NavLink>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            {user.role === "Admin" && <PayrollBell />}
            <UserMenu more={more} />
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto max-w-7xl px-3 pt-8 sm:px-5">
        {user.role === "Admin" && location.pathname !== "/dashboard/payroll" && <PayrollBanner />}
        <Routes>
          {all.map((n) =>
            n.to === "/dashboard" ? (
              <Route key={n.to} index element={n.element} />
            ) : (
              <Route key={n.to} path={n.to.slice("/dashboard/".length)} element={n.element} />
            ),
          )}
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </main>

      {/* Phone and tablet bottom navigation (≤ 4 items) */}
      <nav aria-label="Portal" className="fixed inset-x-3 bottom-3 z-40 lg:hidden">
        <div className="mx-auto flex max-w-md justify-around rounded-full bg-navy p-1.5 shadow-pop">
          {nav.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end
              className={({ isActive }) =>
                cn(
                  "focus-ring flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[11px] font-semibold",
                  isActive ? "bg-white text-navy" : "text-white/75",
                )
              }
            >
              <n.icon aria-hidden className="size-5" />
              {n.label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
    </PayrollNoticesProvider>
    </ConfirmProvider>
    </ToastProvider>
  );
}
