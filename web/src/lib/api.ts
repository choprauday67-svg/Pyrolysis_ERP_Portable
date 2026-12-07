/**
 * Client for the FastAPI backend. Same session storage as the old frontend
 * (frontend/biz-modules.js), so both UIs can run side by side:
 *   localStorage.token (and authToken) — JWT bearer token
 *   localStorage.user                   — {id, name, email, role}
 * A 401 on an authenticated request ends the session.
 */

/** "Production Employee" is retired (Phase 6): the server refuses those accounts. */
export type Role = "Admin" | "Accountant" | "Buyer";

export interface SessionUser {
  id: number;
  name: string;
  email: string;
  role: Role;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function getToken(): string | null {
  return localStorage.getItem("token") ?? localStorage.getItem("authToken");
}

export function getStoredUser(): SessionUser | null {
  try {
    const raw = localStorage.getItem("user");
    return raw ? (JSON.parse(raw) as SessionUser) : null;
  } catch {
    return null;
  }
}

export function saveSession(token: string, user: SessionUser) {
  localStorage.setItem("token", token);
  localStorage.setItem("authToken", token);
  localStorage.setItem("user", JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem("token");
  localStorage.removeItem("authToken");
  localStorage.removeItem("user");
}

let expiredHandler: (() => void) | null = null;
/** Registered by the auth provider: called once a request comes back 401. */
export function onSessionExpired(handler: (() => void) | null) {
  expiredHandler = handler;
}

function messageOf(data: unknown): string | null {
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    for (const key of ["message", "error"]) {
      if (typeof d[key] === "string" && d[key]) return d[key] as string;
    }
  }
  return null;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  /** false for sign-in/registration: a 401 there is a wrong password, not an expired session. */
  auth?: boolean;
  signal?: AbortSignal;
}

export async function api<T>(path: string, { method = "GET", body, auth = true, signal }: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = getToken();
  if (auth && token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "Cannot reach the server. Check your connection and try again.");
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (res.status === 401 && auth && token) {
    clearSession();
    expiredHandler?.();
  }
  if (!res.ok) {
    throw new ApiError(res.status, messageOf(data) ?? `Request failed (${res.status})`);
  }
  return data as T;
}

/** The role the old frontend read from the JWT payload; the server always re-checks it. */
export function roleFromToken(token: string | null): Role | null {
  if (!token) return null;
  try {
    const part = token.split(".")[1];
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const role = (JSON.parse(json) as { role?: string }).role;
    return (role as Role) ?? null;
  } catch {
    return null;
  }
}
