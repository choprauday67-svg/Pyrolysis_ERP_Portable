import { MotionConfig } from "motion/react";
import { lazy, Suspense } from "react";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { buttonVariants } from "@/components/ui/button";
import { AuthProvider } from "@/lib/auth";
import Dashboard from "@/pages/Dashboard";
import Landing from "@/pages/Landing";
import Login from "@/pages/Login";

// The 21st.dev Corbel component, kept as-is for reference (large, so loaded on demand).
const CorbelDemo = lazy(() => import("@/components/ui/demo"));

function NotFound() {
  return (
    <main className="mesh grid min-h-dvh place-items-center px-5 text-center">
      <div>
        <p className="text-sm font-bold uppercase tracking-[0.16em] text-brand-ink">404</p>
        <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-navy">This page does not exist</h1>
        <Link to="/" className={buttonVariants({ variant: "dark", size: "lg", className: "mt-8" })}>
          Back to the website
        </Link>
      </div>
    </main>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/dashboard/*" element={<Dashboard />} />
            <Route
              path="/demo/corbel"
              element={
                <Suspense fallback={<div className="mesh min-h-dvh" />}>
                  <CorbelDemo />
                </Suspense>
              }
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </MotionConfig>
  );
}
