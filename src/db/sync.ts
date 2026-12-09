import type { Db } from "./driver";
import { applyRemote, assignOrigin, collectDirty, getMeta, markClean, markOriginDirty, sendAgain, setMeta, valuesIn } from "./repo";
import { colNames, ENTITY_NAMES, ENTITY_SINCE, SYNC_PROTOCOL, type EntityName, type SyncRequest, type SyncResponse } from "../shared/schema";

/** Where to sync. `id` names the server in the app's list (rows carry it as their `origin`). */
export interface SyncConfig {
  url: string;
  token: string;
  id?: string;
  /** A space on a server with accounts (the token is then a signed-in device's). */
  space?: string;
}

/**
 * A sync server as set up in the app: its own name, on or off (off: its lists
 * are hidden and it is not synced). With accounts, each space a user is a
 * member of is an entry of its own (`space`, signed in as `account`), all
 * with the same device token.
 */
export interface SyncServer {
  id: string;
  name: string;
  url: string;
  token: string;
  enabled: boolean;
  space?: string;
  /** The username it is signed in as. */
  account?: string;
  /** The user is no longer a member of the space: it is not synced, its lists stay until removed. */
  gone?: boolean;
}

/** The address a sync goes to: a space's own, or (the server's token) the one from before accounts. */
export function syncUrl(cfg: { url: string; space?: string }): string {
  return cfg.space ? `${cleanUrl(cfg.url)}/v1/spaces/${encodeURIComponent(cfg.space)}/sync` : `${cleanUrl(cfg.url)}/v1/sync`;
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  cursor: number;
  /**
   * The server is older than this app (it speaks an older sync protocol):
   * what is new in the app (repeat rules) may not reach other devices until
   * it updates (servers set up from the published image update themselves).
   */
  outdated?: boolean;
  /** The server's version, when it says (from 0.14.1). */
  serverVersion?: string;
}

/** A server too old to sync with this app at all (before 0.11). */
export class OutdatedServerError extends Error {
  readonly outdated = true;
  constructor() {
    super("This server is too old for this app: update it (Settings → Sync servers shows how).");
  }
}

/**
 * Task fields added after the first server versions. From protocol 2 on the
 * server keeps every field; on the first sync with such a server these are
 * sent again, once (an older server may have dropped them).
 */
const NEWER_TASK_FIELDS = ["repeat"];

export const cleanUrl = (url: string) => url.trim().replace(/\/+$/, "");
const cursorKey = (id?: string) => (id ? `sync_cursor:${id}` : "sync_cursor");
const protocolKey = (id?: string) => (id ? `sync_protocol:${id}` : "sync_protocol");

/** What this server is known to keep: entities newer than its protocol stay here (unsent) until it updates. */
async function notKept(db: Db, id?: string): Promise<EntityName[]> {
  const known = Number(await getMeta(db, protocolKey(id))) || 0;
  return ENTITY_NAMES.filter((n) => (ENTITY_SINCE[n] ?? 0) > known);
}

/** A short name from the address, for a server nobody named. */
export function hostName(url: string): string {
  try {
    return new URL(cleanUrl(url)).hostname || url;
  } catch {
    return cleanUrl(url).replace(/^\w+:\/\//, "").split(/[/:]/)[0] || "Server";
  }
}

/**
 * The servers set up on this device. The first time, a server set up by an
 * older version (one address and token) becomes the first entry: everything
 * on the device lives on it, and its sync position is kept.
 */
export async function getServers(db: Db): Promise<SyncServer[]> {
  const raw = await getMeta(db, "sync_servers");
  if (raw !== null) {
    try {
      const list = JSON.parse(raw) as SyncServer[];
      return Array.isArray(list) ? list.filter((s) => s && typeof s.id === "string" && typeof s.url === "string") : [];
    } catch {
      return [];
    }
  }
  const url = (await getMeta(db, "sync_url")) ?? "";
  const token = (await getMeta(db, "sync_token")) ?? "";
  const servers: SyncServer[] = [];
  if (url) {
    // A fixed id: every window of the app may do this at the same first start, and all must agree.
    const server: SyncServer = { id: "first", name: hostName(url), url: cleanUrl(url), token, enabled: true };
    servers.push(server);
    await setMeta(db, cursorKey(server.id), (await getMeta(db, "sync_cursor")) ?? "0");
    await assignOrigin(db, "", server.id);
    await setMeta(db, "sync_default", server.id);
  }
  await setMeta(db, "sync_servers", JSON.stringify(servers));
  return servers;
}

export async function setServers(db: Db, servers: SyncServer[]): Promise<void> {
  await setMeta(db, "sync_servers", JSON.stringify(servers.map((s) => ({ ...s, url: cleanUrl(s.url), token: s.token.trim(), name: s.name.trim() }))));
}

/** The server new lists (and Inbox tasks) go to. */
export async function getDefaultServer(db: Db): Promise<string> {
  return (await getMeta(db, "sync_default")) ?? "";
}

export async function setDefaultServer(db: Db, id: string): Promise<void> {
  await setMeta(db, "sync_default", id);
}

/** A server that has not seen this device's rows of it (new, or a new address): start over and send them all. */
export async function resetServer(db: Db, id: string): Promise<void> {
  await setMeta(db, cursorKey(id), "0");
  await markOriginDirty(db, id);
}

/** One push+pull round trip with one server. Safe to repeat: every step is idempotent. */
export async function syncOnce(db: Db, cfg: SyncConfig, fetchImpl: typeof fetch = fetch): Promise<SyncResult> {
  const origin = cfg.id ?? "";
  const cursor = Number((await getMeta(db, cursorKey(cfg.id))) ?? "0") || 0;
  // Pulled before with an app that knew less: from the start once (a first pull is from the start anyway).
  const known = await unknownTo(db, cfg.id);
  const stale = cursor > 0 ? known.stale : [];
  const since = stale.length ? 0 : cursor;
  const changes = await collectDirty(db, origin, await notKept(db, cfg.id));
  const post = (body: SyncRequest) =>
    fetchImpl(syncUrl(cfg), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify(body),
    });
  const res = await post({ since, changes });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    // A server from before 0.11 refuses rows with fields it does not know.
    if (res.status === 400 && /invalid tasks row/.test(text)) throw new OutdatedServerError();
    throw new Error(`Sync server answered ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
  }
  const data = (await res.json()) as SyncResponse;
  await markClean(db, changes);
  const pushed = Object.values(changes).reduce((n, rows) => n + (rows?.length ?? 0), 0);
  const protocol = Number(data.server?.protocol) || 1;
  const before = Number(await getMeta(db, protocolKey(cfg.id))) || 0;
  if (protocol !== before) await setMeta(db, protocolKey(cfg.id), String(protocol));
  // A server that keeps every field (protocol 2), for the first time: what this device
  // set in newer fields goes up again, newer than any version of its row (a
  // server that dropped them still has the same version without them).
  const resent = protocol >= 2 && (await getMeta(db, resentKey(cfg.id))) !== "1";
  const kept = resent ? await valuesIn(db, origin, NEWER_TASK_FIELDS) : [];
  const pulled = await applyRemote(db, data.changes, origin, stale);
  await setMeta(db, cursorKey(cfg.id), String(data.cursor));
  const now = JSON.stringify(schemaNow());
  if (known.stored !== now) await setMeta(db, knownKey(cfg.id), now);
  if (resent) {
    await sendAgain(db, kept);
    await setMeta(db, resentKey(cfg.id), "1");
    if (kept.length) {
      const next = await syncOnce(db, cfg, fetchImpl);
      return { ...next, pushed: pushed + next.pushed, pulled: pulled + next.pulled };
    }
  }
  // Kept back until now (the server was older): they go up at once.
  const nowKept = ENTITY_NAMES.filter((n) => (ENTITY_SINCE[n] ?? 0) > before && (ENTITY_SINCE[n] ?? 0) <= protocol);
  if (nowKept.length) {
    const held = await collectDirty(db, origin, ENTITY_NAMES.filter((n) => !nowKept.includes(n)));
    if (Object.keys(held).length) {
      const next = await syncOnce(db, cfg, fetchImpl);
      return { ...next, pushed: pushed + next.pushed, pulled: pulled + next.pulled };
    }
  }
  return { pushed, pulled, cursor: data.cursor, outdated: protocol < SYNC_PROTOCOL, serverVersion: data.server?.version };
}

const resentKey = (id?: string) => (id ? `sync_resent:${id}` : "sync_resent");
const knownKey = (id?: string) => (id ? `sync_known:${id}` : "sync_known");

/** What this app syncs: each entity with its fields. */
const schemaNow = (): Record<string, string[]> => Object.fromEntries(ENTITY_NAMES.map((n) => [n, colNames(n)]));

/** What a device synced with before it kept track (up to 0.23.0): everything but what 0.24.0 added. */
function knownBefore(): Record<string, string[]> {
  const k = schemaNow();
  delete k.duties;
  k.sections = k.sections.filter((c) => c !== "kind" && c !== "config");
  return k;
}

/**
 * Entities this device pulled from a server with an app that did not know them,
 * or not all their fields: that app skipped them (or what it did not know), and
 * its cursor went past them. Pulled again from the start, once.
 */
export async function unknownTo(db: Db, id?: string): Promise<{ stale: EntityName[]; stored: string | null }> {
  const stored = await getMeta(db, knownKey(id));
  let known: Record<string, string[]>;
  try {
    known = stored ? (JSON.parse(stored) as Record<string, string[]>) : knownBefore();
  } catch {
    known = knownBefore();
  }
  const stale = ENTITY_NAMES.filter((n) => !Array.isArray(known[n]) || colNames(n).some((c) => !known[n].includes(c)));
  return { stale, stored };
}
