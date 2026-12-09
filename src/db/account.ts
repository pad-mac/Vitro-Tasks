// Accounts on a sync server (server/src/accounts.ts): signing in, and what a
// signed-in device sees and changes. The spaces become entries in the app's
// server list (store: applyAccount); this file only talks to the server.
import { isMobile, isTauri } from "../lib/platform";
import { cleanUrl } from "./sync";

export type Role = "owner" | "member";

export interface AccountMe {
  user: { id: string; username: string; admin: boolean };
  spaces: { id: string; name: string; role: Role; members: { id: string; username: string; role: Role }[] }[];
  devices: { id: string; name: string; created_at: number; last_seen: number; current: boolean }[];
  invites?: { id: string; created_at: number; expires_at: number }[];
}

/** What a server can do (null: not reachable, or not a Vitro server). */
export async function serverInfo(url: string): Promise<{ accounts: boolean; version?: string } | null> {
  try {
    const res = await fetch(`${cleanUrl(url)}/v1/health`, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: boolean; accounts?: boolean; version?: string };
    return body.ok ? { accounts: !!body.accounts, version: body.version } : null;
  } catch {
    return null;
  }
}

export class AccountError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** One call to the server; its own error message when it refuses. */
export async function call<T>(url: string, path: string, opts: { token?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${cleanUrl(url)}${path}`, {
      method: opts.body === undefined ? "GET" : "POST",
      cache: "no-store",
      headers: { "content-type": "application/json", ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new AccountError(0, "The server cannot be reached.");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = (data as { error?: string } | null)?.error;
    if (res.status === 404 && !msg) throw new AccountError(404, "This server has no accounts yet (it updates itself within a quarter of an hour of a release).");
    throw new AccountError(res.status, msg ?? `The server answered ${res.status}.`);
  }
  return data as T;
}

/** The name this device gets in the account's device list. */
export function deviceName(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (isTauri()) return isMobile ? "iPhone app" : "Windows app";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const standalone = typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone);
  return `Web${standalone ? " app" : ""}${os ? ` · ${os}` : ""}`;
}

export type SignIn =
  | { mode: "login"; url: string; username: string; password: string }
  | { mode: "register"; url: string; username: string; password: string; code: string }
  | { mode: "setup"; url: string; username: string; password: string; token: string; spaceName?: string };

export async function signIn(s: SignIn): Promise<{ token: string; me: AccountMe }> {
  const device = deviceName();
  if (s.mode === "setup") return call(s.url, "/v1/setup", { token: s.token, body: { username: s.username, password: s.password, device, space_name: s.spaceName } });
  if (s.mode === "register") return call(s.url, "/v1/register", { body: { code: s.code, username: s.username, password: s.password, device } });
  return call(s.url, "/v1/login", { body: { username: s.username, password: s.password, device } });
}

/** What the server's own token may do: set up the first account (`setup`), or nothing more. */
export async function legacyState(url: string, token: string): Promise<{ setup: boolean } | null> {
  try {
    const r = await call<{ legacy?: boolean; setup?: boolean }>(url, "/v1/me", { token });
    return r.legacy ? { setup: !!r.setup } : null;
  } catch {
    return null;
  }
}
