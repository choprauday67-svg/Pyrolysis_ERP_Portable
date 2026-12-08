import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, clearSession, getStoredUser, getToken, onSessionExpired, saveSession, type SessionUser } from "./api";

interface AuthResponse {
  success?: boolean;
  token: string;
  user: SessionUser;
  message?: string;
}

interface AuthState {
  user: SessionUser | null;
  /** Set when the server ended the session (401); shown on the sign-in page. */
  expired: boolean;
  signIn: (email: string, password: string) => Promise<SessionUser>;
  register: (name: string, email: string, password: string) => Promise<SessionUser>;
  signOut: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(() => (getToken() ? getStoredUser() : null));
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    onSessionExpired(() => {
      setUser(null);
      setExpired(true);
    });
    return () => onSessionExpired(null);
  }, []);

  // Refresh the stored user once: the server's role is the one that counts.
  useEffect(() => {
    if (!getToken()) return;
    const ctl = new AbortController();
    api<{ user: SessionUser }>("/api/auth/me", { signal: ctl.signal })
      .then(({ user: me }) => {
        if (!me) return;
        const token = getToken();
        if (token) saveSession(token, me);
        setUser(me);
      })
      .catch(() => {
        /* a 401 already ended the session; a network error keeps the stored user */
      });
    return () => ctl.abort();
  }, []);

  const accept = useCallback((res: AuthResponse) => {
    saveSession(res.token, res.user);
    setUser(res.user);
    setExpired(false);
    return res.user;
  }, []);

  const signIn = useCallback(
    async (email: string, password: string) =>
      accept(await api<AuthResponse>("/api/auth/login", { method: "POST", body: { email, password }, auth: false })),
    [accept],
  );

  const register = useCallback(
    async (name: string, email: string, password: string) =>
      accept(await api<AuthResponse>("/api/auth/register", { method: "POST", body: { name, email, password }, auth: false })),
    [accept],
  );

  const signOut = useCallback(() => {
    clearSession();
    setUser(null);
    setExpired(false);
  }, []);

  const value = useMemo(() => ({ user, expired, signIn, register, signOut }), [user, expired, signIn, register, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
