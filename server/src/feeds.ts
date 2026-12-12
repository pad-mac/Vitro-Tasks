// Calendars linked to lists, kept up to date by the server (every device then
// gets the tasks through its ordinary sync):
//   - a calendar's address (.ics, webcal://, Google's "secret address in
//     iCal format"): read every half hour, one way;
//   - a Google Calendar, through the account connected with Google: both ways.
//     Its events become tasks, and a linked list's tasks go back as events
//     (title, description and place, dates and times, repeat). Deleting on
//     one side deletes on the other; a task moved to another list stays linked.
// Unlinking a calendar, or disconnecting Google, leaves the tasks as they are.
//
// What an entry last said (`src`) and what its task last held (`mine`) are
// kept per entry, so only what changed on one side goes to the other, field by
// field; where both changed the same field, the newer one wins.
//
// Google needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and PUBLIC_URL (the
// address this server is reached at, for Google's redirect back to it).
import crypto from "node:crypto";
import dns from "node:dns";
import net from "node:net";
import type pg from "pg";
import { HttpError, type Principal } from "./accounts";
import { addDays } from "../../src/lib/dates";
import { icsTasks, localOf, parseIcs, readRecurrence, wallClock, zoneName, type IcsTask } from "../../src/lib/ics";
import {
  FEED_FIELDS,
  PUSHED_FIELDS,
  eventBody,
  feedValues,
  googleEvents,
  occurrenceOf,
  ruleCore,
  sameValue,
  type FeedValues,
  type GEvent,
} from "../../src/lib/gcal";
import { formatRule, parseRule } from "../../src/lib/repeat";
import type { Row } from "../../src/shared/schema";

/** Writes task rows into a space's tables as a sync would (last write wins, sequence numbers). */
export type WriteRows = (schema: string, rows: Row[]) => Promise<void>;

const DDL = [
  `CREATE TABLE IF NOT EXISTS vitro_google (owner TEXT PRIMARY KEY, email TEXT NOT NULL DEFAULT '', refresh_token TEXT NOT NULL, created_at BIGINT NOT NULL)`,
  // Google turned the refresh token down (revoked, or 7 days in testing mode): the apps offer to connect again.
  `ALTER TABLE vitro_google ADD COLUMN IF NOT EXISTS broken BOOLEAN NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS vitro_oauth_states (state TEXT PRIMARY KEY, owner TEXT NOT NULL, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS vitro_feeds (id TEXT PRIMARY KEY, owner TEXT NOT NULL, space_id TEXT NOT NULL, list_id TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', tz TEXT NOT NULL DEFAULT '', writable BOOLEAN NOT NULL DEFAULT false, sync_token TEXT, pushed_seq BIGINT NOT NULL DEFAULT 0, last_sync BIGINT, last_error TEXT, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS vitro_feed_items (feed_id TEXT NOT NULL, key TEXT NOT NULL, task_id TEXT NOT NULL, src TEXT NOT NULL, mine TEXT NOT NULL, last_day TEXT NOT NULL DEFAULT '', PRIMARY KEY (feed_id, key))`,
  `CREATE INDEX IF NOT EXISTS vitro_feed_items_task ON vitro_feed_items (task_id)`,
  `CREATE TABLE IF NOT EXISTS vitro_feed_events (feed_id TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL, PRIMARY KEY (feed_id, id))`,
];

export async function migrateFeeds(pool: pg.Pool): Promise<void> {
  for (const stmt of DDL) await pool.query(stmt);
}

// ---------- Configuration ----------

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Where Google sends the browser back to (this server's /v1/google/callback). */
  redirect: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  apiUrl: string;
}

export function googleConfig(env: NodeJS.ProcessEnv = process.env): GoogleConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const publicUrl = env.PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (!clientId || !clientSecret || !publicUrl) return null;
  return {
    clientId,
    clientSecret,
    redirect: `${publicUrl}/v1/google/callback`,
    // Replaceable for tests only.
    authUrl: env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token",
    revokeUrl: env.GOOGLE_REVOKE_URL || "https://oauth2.googleapis.com/revoke",
    apiUrl: (env.GOOGLE_API_URL || "https://www.googleapis.com/calendar/v3").replace(/\/+$/, ""),
  };
}

/** Events on every calendar (to read and write them) and the list of calendars; the email shows which account it is. */
const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];

const ICS_EVERY = 30 * 60 * 1000;
const GOOGLE_EVERY = 5 * 60 * 1000;
const RETRY_AFTER = 15 * 60 * 1000;

const now = () => Date.now();
const newId = () => crypto.randomBytes(9).toString("hex");

/** Whose Google account a request uses: a signed-in user's, or (the server's token) the server's own. */
export function ownerOf(p: Principal): string {
  return p.kind === "legacy" ? "legacy" : `user:${p.userId}`;
}

// ---------- Fetching a calendar's address ----------

function privateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return privateAddress(v6.slice(7));
  return v6 === "::1" || v6 === "::" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

/** Calendars are read from the internet only: not from this server's own network. */
async function checkHost(host: string) {
  if (process.env.VITRO_FEEDS_ALLOW_LOCAL === "1") return;
  const h = host.replace(/^\[|\]$/g, "");
  if (!h.includes(".") && !net.isIP(h)) throw new Error("This address is not on the internet.");
  if (/(^|\.)(localhost|local|internal)$/i.test(h)) throw new Error("This address is not on the internet.");
  const ips = net.isIP(h) ? [h] : (await dns.promises.lookup(h, { all: true }).catch(() => [])).map((a) => a.address);
  if (!ips.length) throw new Error(`${h} cannot be found.`);
  if (ips.some(privateAddress)) throw new Error("This address is not on the internet.");
}

export function cleanFeedUrl(raw: unknown): string {
  const text = String(raw ?? "").trim().replace(/^webcals?:\/\//i, "https://");
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new HttpError(400, "This is not a web address.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new HttpError(400, "The address must start with https://, http:// or webcal://.");
  return u.toString();
}

const MAX_ICS = 20 * 1024 * 1024;

async function fetchIcs(url: string): Promise<string> {
  let target = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(target);
    await checkHost(u.hostname);
    const res = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(30000), headers: { accept: "text/calendar, text/plain, */*", "user-agent": "VitroTasks-Sync" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      target = new URL(res.headers.get("location")!, u).toString();
      continue;
    }
    if (!res.ok) throw new Error(`The calendar's server answered ${res.status}.`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_ICS) throw new Error("This calendar is too big.");
    const reader = res.body?.getReader();
    if (!reader) return "";
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_ICS) {
        await reader.cancel();
        throw new Error("This calendar is too big.");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  throw new Error("The calendar's address sends the request round in circles.");
}

// ---------- Talking to Google ----------

class GoogleError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const tokens = new Map<string, { token: string; until: number }>();

async function form(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(30000) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new GoogleError(res.status, String(data.error_description ?? data.error ?? `Google answered ${res.status}`));
  return data;
}

async function accessToken(pool: pg.Pool, cfg: GoogleConfig, owner: string): Promise<string> {
  const hit = tokens.get(owner);
  if (hit && hit.until > now() + 60000) return hit.token;
  const row = (await pool.query<{ refresh_token: string }>(`SELECT refresh_token FROM vitro_google WHERE owner = $1`, [owner])).rows[0];
  if (!row) throw new Error("Google Calendar is not connected any more. Connect it again in Settings → Calendars.");
  try {
    const data = await form(cfg.tokenUrl, { client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: row.refresh_token, grant_type: "refresh_token" });
    tokens.set(owner, { token: String(data.access_token), until: now() + Number(data.expires_in ?? 3600) * 1000 });
    return String(data.access_token);
  } catch (e) {
    if (e instanceof GoogleError && e.status === 400) {
      await pool.query(`UPDATE vitro_google SET broken = true WHERE owner = $1`, [owner]).catch(() => {});
      throw new Error("Google no longer accepts the connection (it was removed, or it expired: an app in testing mode gets one for 7 days). Connect Google Calendar again.");
    }
    throw e;
  }
}

async function gapi<T>(cfg: GoogleConfig, token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(cfg.apiUrl + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  // Turned down (access removed): the next round asks Google again instead of using it on.
  if (res.status === 401) for (const [owner, hit] of tokens) if (hit.token === token) tokens.delete(owner);
  if (!res.ok) throw new GoogleError(res.status, data.error?.message ?? `Google answered ${res.status}`);
  return data as T;
}

const enc = encodeURIComponent;

// ---------- Linking ----------

export interface FeedRow {
  id: string;
  owner: string;
  space_id: string;
  list_id: string;
  kind: "ics" | "google";
  source: string;
  name: string;
  tz: string;
  writable: boolean;
  sync_token: string | null;
  pushed_seq: number;
  last_sync: number | null;
  last_error: string | null;
  created_at: number;
}

/** What a device sees of a space's linked calendars (an address only by its host: it may hold a private key). */
export async function listFeeds(pool: pg.Pool, spaceId: string) {
  const feeds = (await pool.query<FeedRow>(`SELECT * FROM vitro_feeds WHERE space_id = $1 ORDER BY created_at`, [spaceId])).rows;
  const emails = new Map((await pool.query<{ owner: string; email: string }>(`SELECT owner, email FROM vitro_google`)).rows.map((r) => [r.owner, r.email]));
  return feeds.map((f) => ({
    id: f.id,
    kind: f.kind,
    name: f.name,
    list_id: f.list_id,
    host: f.kind === "ics" ? new URL(f.source).host : null,
    calendar: f.kind === "google" ? f.source : null,
    account: f.kind === "google" ? (emails.get(f.owner) ?? null) : null,
    writable: f.kind === "google" && f.writable,
    last_sync: f.last_sync,
    last_error: f.last_error,
  }));
}

export async function addFeed(pool: pg.Pool, cfg: GoogleConfig | null, who: Principal, spaceId: string, body: Record<string, unknown>): Promise<string> {
  const listId = String(body.list_id ?? "").trim();
  if (!listId) throw new HttpError(400, "Pick a list.");
  const tz = zoneName(String(body.tz ?? "")) ?? "UTC";
  const owner = ownerOf(who);
  const id = newId();
  if (body.kind === "google") {
    if (!cfg) throw new HttpError(400, "This server is not set up for Google Calendar.");
    const calendar = String(body.calendar ?? "").trim();
    if (!calendar) throw new HttpError(400, "Pick a calendar.");
    const token = await accessToken(pool, cfg, owner).catch((e: Error) => {
      throw new HttpError(400, e.message);
    });
    const cal = await gapi<{ summary?: string; summaryOverride?: string; accessRole?: string }>(cfg, token, "GET", `/users/me/calendarList/${enc(calendar)}`).catch((e: Error) => {
      throw new HttpError(400, `Google: ${e.message}`);
    });
    const taken = await pool.query(`SELECT 1 FROM vitro_feeds WHERE kind = 'google' AND source = $1 AND space_id = $2`, [calendar, spaceId]);
    if (taken.rowCount) throw new HttpError(400, "This calendar is linked to a list already.");
    const writable = cal.accessRole === "owner" || cal.accessRole === "writer";
    await pool.query(`INSERT INTO vitro_feeds (id, owner, space_id, list_id, kind, source, name, tz, writable, created_at) VALUES ($1, $2, $3, $4, 'google', $5, $6, $7, $8, $9)`, [
      id,
      owner,
      spaceId,
      listId,
      calendar,
      cal.summaryOverride || cal.summary || "Google Calendar",
      tz,
      writable,
      now(),
    ]);
    return id;
  }
  const url = cleanFeedUrl(body.url);
  const name = String(body.name ?? "").trim().slice(0, 120) || new URL(url).host;
  await pool.query(`INSERT INTO vitro_feeds (id, owner, space_id, list_id, kind, source, name, tz, created_at) VALUES ($1, $2, $3, $4, 'ics', $5, $6, $7, $8)`, [id, owner, spaceId, listId, url, name, tz, now()]);
  return id;
}

/** Unlinks a calendar: its tasks stay, as ordinary tasks. */
export async function removeFeed(pool: pg.Pool, spaceId: string, body: Record<string, unknown>) {
  const id = String(body.id ?? "");
  const r = await pool.query(`DELETE FROM vitro_feeds WHERE id = $1 AND space_id = $2`, [id, spaceId]);
  if (!r.rowCount) throw new HttpError(404, "This calendar is not linked (any more).");
  await pool.query(`DELETE FROM vitro_feed_items WHERE feed_id = $1`, [id]);
  await pool.query(`DELETE FROM vitro_feed_events WHERE feed_id = $1`, [id]);
}

// ---------- Google account ----------

export async function googleStatus(pool: pg.Pool, cfg: GoogleConfig | null, who: Principal) {
  if (!cfg) return { configured: false, connected: false, email: null };
  const row = (await pool.query<{ email: string; broken: boolean }>(`SELECT email, broken FROM vitro_google WHERE owner = $1`, [ownerOf(who)])).rows[0];
  return { configured: true, connected: !!row, email: row?.email || null, broken: !!row?.broken };
}

export async function googleStart(pool: pg.Pool, cfg: GoogleConfig | null, who: Principal): Promise<string> {
  if (!cfg) throw new HttpError(400, "This server is not set up for Google Calendar (see the README: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, PUBLIC_URL).");
  const state = crypto.randomBytes(24).toString("hex");
  await pool.query(`DELETE FROM vitro_oauth_states WHERE created_at < $1`, [now() - 15 * 60 * 1000]);
  await pool.query(`INSERT INTO vitro_oauth_states (state, owner, created_at) VALUES ($1, $2, $3)`, [state, ownerOf(who), now()]);
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirect,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    // Always asks, so Google always sends a refresh token (it sends one only with a consent).
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${cfg.authUrl}?${q}`;
}

function page(title: string, text: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vitro Tasks</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 Inter,system-ui,sans-serif;background:#f4f4f5;color:#27272a}
@media(prefers-color-scheme:dark){body{background:#18181b;color:#e4e4e7}main{background:#232326!important;border-color:#333!important}}
main{max-width:380px;margin:24px;padding:24px 26px;border-radius:16px;background:#fff;border:1px solid #e4e4e7;text-align:center}
b{display:block;font-size:17px;margin-bottom:6px}p{margin:0;opacity:.75}</style></head>
<body><main><b>${esc(title)}</b><p>${esc(text)}</p></main></body></html>`;
}

/** Google's redirect back: the code becomes the account's refresh token. Returns the page to show. */
export async function googleCallback(pool: pg.Pool, cfg: GoogleConfig | null, query: URLSearchParams): Promise<{ status: number; html: string }> {
  if (!cfg) return { status: 400, html: page("Not set up", "This server is not set up for Google Calendar.") };
  const state = query.get("state") ?? "";
  const row = (await pool.query<{ owner: string; created_at: number }>(`DELETE FROM vitro_oauth_states WHERE state = $1 RETURNING owner, created_at`, [state])).rows[0];
  if (!row || now() - Number(row.created_at) > 15 * 60 * 1000) return { status: 400, html: page("Link expired", "Start connecting Google Calendar again from Vitro Tasks.") };
  if (query.get("error")) return { status: 400, html: page("Not connected", `Google says: ${query.get("error")}. Nothing was changed.`) };
  try {
    const data = await form(cfg.tokenUrl, {
      code: query.get("code") ?? "",
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirect,
      grant_type: "authorization_code",
    });
    if (!data.refresh_token) return { status: 400, html: page("Not connected", "Google sent no lasting access. Remove Vitro Tasks in your Google account's third-party access, then connect again.") };
    // The id token comes straight from Google over TLS: its claims are read, not checked again.
    let email = "";
    try {
      const claims = JSON.parse(Buffer.from(String(data.id_token ?? "").split(".")[1] ?? "", "base64url").toString("utf8")) as { email?: string };
      email = claims.email ?? "";
    } catch {
      email = "";
    }
    // Connected again: with the same account the links stay (and run at once); another account's calendars are not this one's.
    const before = (await pool.query<{ email: string }>(`SELECT email FROM vitro_google WHERE owner = $1`, [row.owner])).rows[0];
    if (before && before.email !== email) await dropGoogleFeeds(pool, row.owner);
    await pool.query(
      `INSERT INTO vitro_google (owner, email, refresh_token, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (owner) DO UPDATE SET email = EXCLUDED.email, refresh_token = EXCLUDED.refresh_token, broken = false`,
      [row.owner, email, String(data.refresh_token), now()],
    );
    await pool.query(`UPDATE vitro_feeds SET last_sync = NULL WHERE owner = $1 AND kind = 'google'`, [row.owner]);
    tokens.set(row.owner, { token: String(data.access_token), until: now() + Number(data.expires_in ?? 3600) * 1000 });
    return { status: 200, html: page("Google Calendar is connected", `${email ? `${email} is` : "Your account is"} connected. You can close this tab and link calendars to lists in Vitro Tasks.`) };
  } catch (e) {
    return { status: 400, html: page("Not connected", e instanceof Error ? e.message : String(e)) };
  }
}

export async function googleCalendars(pool: pg.Pool, cfg: GoogleConfig | null, who: Principal) {
  if (!cfg) throw new HttpError(400, "This server is not set up for Google Calendar.");
  const token = await accessToken(pool, cfg, ownerOf(who)).catch((e: Error) => {
    throw new HttpError(400, e.message);
  });
  const out: { id: string; name: string; color: string; writable: boolean; primary: boolean }[] = [];
  let page: string | undefined;
  do {
    const r = await gapi<{ items?: { id: string; summary?: string; summaryOverride?: string; backgroundColor?: string; accessRole?: string; primary?: boolean }[]; nextPageToken?: string }>(
      cfg,
      token,
      "GET",
      `/users/me/calendarList?maxResults=250${page ? `&pageToken=${enc(page)}` : ""}`,
    ).catch((e: Error) => {
      throw new HttpError(400, `Google: ${e.message}`);
    });
    for (const c of r.items ?? [])
      out.push({ id: c.id, name: c.summaryOverride || c.summary || c.id, color: c.backgroundColor ?? "", writable: c.accessRole === "owner" || c.accessRole === "writer", primary: !!c.primary });
    page = r.nextPageToken;
  } while (page);
  return out;
}

/** Disconnects Google: its calendars are unlinked (their tasks stay), and Google is told to forget the access. */
export async function googleDisconnect(pool: pg.Pool, cfg: GoogleConfig | null, who: Principal) {
  const owner = ownerOf(who);
  const row = (await pool.query<{ refresh_token: string }>(`DELETE FROM vitro_google WHERE owner = $1 RETURNING refresh_token`, [owner])).rows[0];
  tokens.delete(owner);
  await dropGoogleFeeds(pool, owner);
  if (row && cfg) await form(cfg.revokeUrl, { token: row.refresh_token }).catch(() => {});
}

/** Unlinks an owner's Google calendars; their tasks stay. */
async function dropGoogleFeeds(pool: pg.Pool, owner: string) {
  const feeds = (await pool.query<{ id: string }>(`DELETE FROM vitro_feeds WHERE owner = $1 AND kind = 'google' RETURNING id`, [owner])).rows.map((r) => r.id);
  if (feeds.length) {
    await pool.query(`DELETE FROM vitro_feed_items WHERE feed_id = ANY($1)`, [feeds]);
    await pool.query(`DELETE FROM vitro_feed_events WHERE feed_id = ANY($1)`, [feeds]);
  }
}

// ---------- Keeping a calendar and its list in step ----------

interface Item {
  key: string;
  task_id: string;
  src: FeedValues;
  mine: FeedValues;
  last_day: string;
}

type TaskRow = Record<string, string | number | null> & { id: string; list_id: string | null; parent_id: string | null; deleted: number; status: number; updated_at: number; seq: number };

const TASK_READ = ["id", "list_id", "parent_id", "deleted", "updated_at", "seq", ...FEED_FIELDS];

/** The last day an entry stands for (a series: none), to tell an entry that was removed from one that is merely long past. */
const lastDay = (t: IcsTask) => (t.repeat ? "9999-12-31" : (t.end_date ?? t.start_date ?? "9999-12-31"));

/** Reads a Google calendar's changes since the last time into the stored events (all of them the first time, or when Google asks). */
async function pullGoogle(pool: pg.Pool, cfg: GoogleConfig, token: string, feed: FeedRow) {
  let sync = feed.sync_token;
  for (let attempt = 0; attempt < 2; attempt++) {
    const items: GEvent[] = [];
    let page: string | undefined;
    let next: string | null = null;
    try {
      do {
        const q = new URLSearchParams({ maxResults: "2500", showDeleted: "true" });
        if (sync) q.set("syncToken", sync);
        if (page) q.set("pageToken", page);
        const r = await gapi<{ items?: GEvent[]; nextPageToken?: string; nextSyncToken?: string }>(cfg, token, "GET", `/calendars/${enc(feed.source)}/events?${q}`);
        items.push(...(r.items ?? []));
        page = r.nextPageToken;
        next = r.nextSyncToken ?? null;
      } while (page);
    } catch (e) {
      // The sync token is no longer good: everything again.
      if (e instanceof GoogleError && e.status === 410 && sync) {
        sync = null;
        continue;
      }
      throw e;
    }
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      if (!sync) await c.query(`DELETE FROM vitro_feed_events WHERE feed_id = $1`, [feed.id]);
      for (const e of items) {
        const occ = e.status === "cancelled" ? occurrenceOf(e) : null;
        if (e.status === "cancelled" && !(occ && occ.series !== e.id)) {
          // Deleted: the event, and with a series its changed occurrences.
          await c.query(`DELETE FROM vitro_feed_events WHERE feed_id = $1 AND (id = $2 OR data->>'recurringEventId' = $2 OR id LIKE $3)`, [feed.id, e.id, `${e.id.replace(/[\\%_]/g, "\\$&")}\\_%`]);
          continue;
        }
        await c.query(`INSERT INTO vitro_feed_events (feed_id, id, data) VALUES ($1, $2, $3) ON CONFLICT (feed_id, id) DO UPDATE SET data = EXCLUDED.data`, [feed.id, e.id, JSON.stringify(e)]);
      }
      await c.query(`UPDATE vitro_feeds SET sync_token = $2 WHERE id = $1`, [feed.id, next]);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    feed.sync_token = next;
    return;
  }
}

async function saveItem(pool: pg.Pool, feedId: string, it: Item) {
  await pool.query(
    `INSERT INTO vitro_feed_items (feed_id, key, task_id, src, mine, last_day) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (feed_id, key) DO UPDATE SET task_id = EXCLUDED.task_id, src = EXCLUDED.src, mine = EXCLUDED.mine, last_day = EXCLUDED.last_day`,
    [feedId, it.key, it.task_id, JSON.stringify(it.src), JSON.stringify(it.mine), it.last_day],
  );
}

const pick = (t: Record<string, unknown>) => feedValues(t as Partial<Record<(typeof FEED_FIELDS)[number], unknown>>);
/** A task and an entry are the same one: same title, day and time. */
function matchKey(t: Record<string, unknown> | IcsTask): string {
  const r = t as Record<string, unknown>;
  return `${r.title ?? ""}\u0000${r.start_date ?? ""}\u0000${r.start_time ?? ""}`;
}

/** One round for one calendar: what it says into the tasks, then (Google, writable) the tasks' changes back. */
export async function runFeed(pool: pg.Pool, cfg: GoogleConfig | null, write: WriteRows, feed: FeedRow): Promise<void> {
  const space = (await pool.query<{ schema_name: string }>(`SELECT schema_name FROM vitro_spaces WHERE id = $1`, [feed.space_id])).rows[0];
  if (!space || !/^(public|space_[0-9a-f]{18})$/.test(space.schema_name)) throw new Error("The space of this list is gone.");
  const schema = space.schema_name;
  const tz = zoneName(feed.tz) ?? "UTC";
  const at = now();
  const today = wallClock(at, tz).date;
  const o = { tz, today, now: at };

  // What the calendar says.
  let found: IcsTask[];
  let all: Set<string>;
  let google: { token: string; events: Map<string, GEvent> } | null = null;
  if (feed.kind === "ics") {
    const text = await fetchIcs(feed.source);
    if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error("This address does not give a calendar (.ics).");
    const events = parseIcs(text);
    found = icsTasks(events, o);
    all = new Set(icsTasks(events, { ...o, keepPast: true }).map((t) => t.key));
  } else {
    if (!cfg) throw new Error("This server is not set up for Google Calendar any more.");
    const token = await accessToken(pool, cfg, feed.owner);
    await pullGoogle(pool, cfg, token, feed);
    const rows = (await pool.query<{ data: GEvent }>(`SELECT data FROM vitro_feed_events WHERE feed_id = $1`, [feed.id])).rows.map((r) => r.data);
    google = { token, events: new Map(rows.map((e) => [e.id, e])) };
    const events = googleEvents(rows);
    found = icsTasks(events, o);
    all = new Set(icsTasks(events, { ...o, keepPast: true }).map((t) => t.key));
  }

  // What the list has.
  const items = new Map<string, Item>();
  for (const r of (await pool.query<{ key: string; task_id: string; src: string; mine: string; last_day: string }>(`SELECT key, task_id, src, mine, last_day FROM vitro_feed_items WHERE feed_id = $1`, [feed.id])).rows)
    items.set(r.key, { key: r.key, task_id: r.task_id, src: JSON.parse(r.src), mine: JSON.parse(r.mine), last_day: r.last_day });
  const taskIds = [...items.values()].map((i) => i.task_id);
  const tasks = new Map(
    (await pool.query<TaskRow>(`SELECT ${TASK_READ.join(", ")} FROM ${schema}.tasks WHERE list_id = $1 OR id = ANY($2)`, [feed.list_id, taskIds])).rows.map((t) => [t.id, t]),
  );
  const linked = new Set(taskIds);
  // Tasks linked to another calendar are left to that one.
  const elsewhere = new Set((await pool.query<{ task_id: string }>(`SELECT task_id FROM vitro_feed_items WHERE feed_id <> $1 AND task_id = ANY($2)`, [feed.id, [...tasks.keys()]])).rows.map((r) => r.task_id));
  const unlinked = new Map<string, TaskRow>();
  for (const t of tasks.values()) if (!linked.has(t.id) && !elsewhere.has(t.id) && !t.parent_id && t.list_id === feed.list_id && t.deleted === 0) unlinked.set(matchKey(t), t);

  const rows: Row[] = [];
  const touched: Item[] = [];
  const dropped: string[] = [];
  let position = Number((await pool.query<{ p: number | null }>(`SELECT MAX(position) AS p FROM ${schema}.tasks`)).rows[0]?.p ?? 0);
  const updatedAt = (key: string) => {
    const u = google?.events.get(key)?.updated;
    return u ? Date.parse(u) : 0;
  };

  const seen = new Set<string>();
  for (const f of found) {
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    const src = pick(f as unknown as Record<string, unknown>);
    const item = items.get(f.key);
    if (!item) {
      // The same task already in the list (linked again, or imported from a file before): linked to it.
      const match = unlinked.get(matchKey(f));
      if (match) {
        unlinked.delete(matchKey(f));
        touched.push({ key: f.key, task_id: match.id, src, mine: pick(match), last_day: lastDay(f) });
        continue;
      }
      const id = crypto.randomUUID();
      rows.push({ id, list_id: feed.list_id, ...src, position: ++position, created_at: at, updated_at: at, deleted: 0 } as Row);
      touched.push({ key: f.key, task_id: id, src, mine: src, last_day: lastDay(f) });
      continue;
    }
    const task = tasks.get(item.task_id);
    if (!task) {
      // Its task never arrived (or is gone for good): it comes again.
      items.delete(f.key);
      dropped.push(f.key);
      continue;
    }
    const changed = FEED_FIELDS.filter((k) => !sameValue(src[k], item.src[k]));
    if (!changed.length && item.last_day === lastDay(f)) continue;
    const patch: Partial<FeedValues> = {};
    for (const k of changed) {
      const mineChanged = !sameValue(task[k], item.mine[k]);
      // Changed here too, and later: the task's own goes to Google instead.
      if (mineChanged && google && feed.writable && PUSHED_FIELDS.includes(k) && Number(task.updated_at) > updatedAt(f.key)) continue;
      patch[k] = src[k];
    }
    if (Object.keys(patch).length) {
      rows.push({ id: task.id, updated_at: at, ...patch } as Row);
      Object.assign(task, patch);
    }
    touched.push({ ...item, src, mine: { ...item.mine, ...patch }, last_day: lastDay(f) });
  }
  // Entries no longer there: removed at the calendar (their tasks go to the trash), or merely long past (they stay).
  for (const [key, item] of items) {
    if (seen.has(key)) continue;
    dropped.push(key);
    const task = tasks.get(item.task_id);
    if (!all.has(key) && task && task.deleted === 0 && item.last_day >= addDays(today, -30)) rows.push({ id: item.task_id, updated_at: at, deleted: 1 } as Row);
  }
  if (rows.length) await write(schema, rows);
  for (const it of touched) await saveItem(pool, feed.id, it);
  if (dropped.length) await pool.query(`DELETE FROM vitro_feed_items WHERE feed_id = $1 AND key = ANY($2)`, [feed.id, dropped]);
  for (const it of touched) items.set(it.key, it);
  for (const k of dropped) items.delete(k);

  if (google && feed.writable && cfg) await pushGoogle(pool, cfg, google, feed, schema, tz, items);
}

/** A linked list's changed tasks go to Google: new ones as events, changes field by field, deleted ones deleted. */
async function pushGoogle(pool: pg.Pool, cfg: GoogleConfig, google: { token: string; events: Map<string, GEvent> }, feed: FeedRow, schema: string, tz: string, items: Map<string, Item>) {
  const byTask = new Map([...items.values()].map((i) => [i.task_id, i]));
  const changed = (
    await pool.query<TaskRow>(`SELECT ${TASK_READ.join(", ")} FROM ${schema}.tasks WHERE seq > $1 AND (list_id = $2 OR id = ANY($3)) ORDER BY seq`, [
      feed.pushed_seq,
      feed.list_id,
      [...byTask.keys()],
    ])
  ).rows;
  if (!changed.length) return;
  const elsewhere = new Set((await pool.query<{ task_id: string }>(`SELECT task_id FROM vitro_feed_items WHERE feed_id <> $1 AND task_id = ANY($2)`, [feed.id, changed.map((t) => t.id)])).rows.map((r) => r.task_id));
  const at = now();
  const today = wallClock(at, tz).date;
  const path = `/calendars/${enc(feed.source)}/events`;
  const errors: string[] = [];
  let upTo = feed.pushed_seq;
  let failedAt: number | null = null;
  let denied: GoogleError | null = null;
  for (const t of changed) {
    const item = byTask.get(t.id);
    try {
      if (!item) {
        if (elsewhere.has(t.id) || t.list_id !== feed.list_id || t.parent_id || t.deleted !== 0 || Number(t.status) !== 0 || !t.start_date) {
          upTo = Math.max(upTo, Number(t.seq));
          continue;
        }
        const body = eventBody(pick(t), tz);
        if (!body) continue;
        const ev = await gapi<GEvent>(cfg, google.token, "POST", path, body);
        await keepEvent(pool, feed.id, google, ev);
        const src = pick((googleTasksOne(google, ev, tz, today, at) ?? pick(t)) as unknown as Record<string, unknown>);
        const it: Item = { key: ev.id, task_id: t.id, src, mine: pick(t), last_day: String(t.end_date ?? t.start_date ?? "") };
        await saveItem(pool, feed.id, it);
        byTask.set(t.id, it);
      } else if (t.deleted !== 0) {
        await gapi(cfg, google.token, "DELETE", `${path}/${enc(item.key)}`).catch((e) => {
          if (!(e instanceof GoogleError && (e.status === 404 || e.status === 410))) throw e;
        });
        await pool.query(`DELETE FROM vitro_feed_events WHERE feed_id = $1 AND id = $2`, [feed.id, item.key]);
        await pool.query(`DELETE FROM vitro_feed_items WHERE feed_id = $1 AND key = $2`, [feed.id, item.key]);
        google.events.delete(item.key);
        byTask.delete(t.id);
      } else {
        const mine = pick(t);
        const diff = PUSHED_FIELDS.filter((k) => !sameValue(mine[k], item.mine[k]));
        if (diff.length) {
          const stored = google.events.get(item.key);
          const instance = !!stored?.recurringEventId;
          const storedRule = stored?.recurrence?.length ? readRecurrence(stored.recurrence) : null;
          let repeat = mine.repeat as string | null;
          let seriesStart: string | null = null;
          // A series that goes on: Google keeps its first date and the dates it left out.
          if (stored && storedRule?.rrule && ruleCore(repeat) && ruleCore(repeat) === ruleCore(googleRule(google, stored, tz))) {
            seriesStart = stored.start?.date ?? (stored.start?.dateTime ? localOf(gstamp(stored.start.dateTime, stored.start.timeZone), tz).date : null);
            const r = parseRule(repeat)!;
            const kept = storedRule.exdates.map((x) => localOf(x, tz).date);
            repeat = formatRule({ ...r, except: [...new Set([...r.except, ...kept])].sort() });
          }
          // Only moved on along its series (done, or this occurrence deleted): nothing for Google.
          const onlyMoved = seriesStart && diff.every((k) => k === "start_date" || k === "end_date" || k === "repeat") && ruleCore(mine.repeat as string) === ruleCore(item.mine.repeat as string) && sameRepeat(repeat, googleRule(google, stored!, tz));
          if (!onlyMoved) {
            const body = eventBody({ ...mine, repeat }, tz, seriesStart);
            if (body) {
              if (instance) delete body.recurrence;
              const ev = await gapi<GEvent>(cfg, google.token, "PATCH", `${path}/${enc(item.key)}`, body);
              await keepEvent(pool, feed.id, google, ev);
              const f = googleTasksOne(google, ev, tz, today, at);
              if (f) item.src = pick(f as unknown as Record<string, unknown>);
            }
          }
          item.mine = mine;
          await saveItem(pool, feed.id, item);
        }
      }
      upTo = Math.max(upTo, Number(t.seq));
    } catch (e) {
      // Tried again next round; the others go on (unless Google refuses them all).
      errors.push(`“${String(t.title ?? "")}”: ${e instanceof Error ? e.message : String(e)}`);
      failedAt ??= Number(t.seq);
      if (e instanceof GoogleError && e.status === 401) {
        denied = e;
        break;
      }
    }
  }
  // Up to the first task that failed: it comes again (the ones after it that went through have nothing left to send).
  const mark = failedAt !== null ? Math.min(upTo, failedAt - 1) : upTo;
  await pool.query(`UPDATE vitro_feeds SET pushed_seq = GREATEST(pushed_seq, $2) WHERE id = $1`, [feed.id, mark]);
  feed.pushed_seq = Math.max(feed.pushed_seq, mark);
  if (denied) throw denied;
  if (errors.length) throw new Error(`Could not send ${errors.slice(0, 3).join("; ")}`);
}

function gstamp(dateTime: string, timeZone?: string) {
  if (!/(Z|[+-]\d\d:?\d\d)$/.test(dateTime)) return { date: dateTime.slice(0, 10), time: `${dateTime.slice(11, 16)}:00`, utc: false, tz: timeZone ?? null };
  const d = new Date(dateTime);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`, utc: true, tz: null };
}

/** An event with its series' other stored entries (its changed and cancelled occurrences leave their dates out). */
function related(google: { events: Map<string, GEvent> }, ev: GEvent): GEvent[] {
  return [ev, ...[...google.events.values()].filter((e) => e.id !== ev.id && (e.recurringEventId === ev.id || occurrenceOf(e)?.series === ev.id))];
}

/** A stored series' whole rule (from its first date, every date it leaves out) as the app writes it. */
function googleRule(google: { events: Map<string, GEvent> }, stored: GEvent, tz: string): string | null {
  const t = icsTasks(googleEvents(related(google, stored)), { tz, today: "0000-01-01", now: 0, keepPast: true }).find((x) => x.key === stored.id);
  return t?.repeat ?? null;
}

function sameRepeat(a: string | null, b: string | null): boolean {
  const ra = parseRule(a);
  const rb = parseRule(b);
  return !!ra && !!rb && formatRule({ ...ra, fromDone: false }) === formatRule({ ...rb, fromDone: false });
}

function googleTasksOne(google: { events: Map<string, GEvent> }, ev: GEvent, tz: string, today: string, at: number): IcsTask | undefined {
  return icsTasks(googleEvents(related(google, ev)), { tz, today, now: at }).find((t) => t.key === ev.id);
}

async function keepEvent(pool: pg.Pool, feedId: string, google: { events: Map<string, GEvent> }, ev: GEvent) {
  google.events.set(ev.id, ev);
  await pool.query(`INSERT INTO vitro_feed_events (feed_id, id, data) VALUES ($1, $2, $3) ON CONFLICT (feed_id, id) DO UPDATE SET data = EXCLUDED.data`, [feedId, ev.id, JSON.stringify(ev)]);
}

// ---------- The rounds ----------

/** Runs calendars whose turn it is, one after the other; `nudge` (a space's tasks changed) brings its Google calendars forward. */
export function startFeeds(pool: pg.Pool, cfg: GoogleConfig | null, write: WriteRows) {
  let busy = false;
  let again = false;
  const nudged = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const round = async (onlyNudged: boolean) => {
    if (busy) {
      if (onlyNudged) again = true;
      return;
    }
    busy = true;
    const spaces = new Set(nudged);
    if (onlyNudged) nudged.clear();
    try {
      const feeds = (await pool.query<FeedRow>(`SELECT * FROM vitro_feeds ORDER BY created_at`)).rows;
      for (const f of feeds) {
        const every = f.kind === "google" ? GOOGLE_EVERY : ICS_EVERY;
        const wait = f.last_error ? Math.min(every, RETRY_AFTER) : every;
        const due = onlyNudged ? f.kind === "google" && f.writable && spaces.has(f.space_id) : !f.last_sync || now() - Number(f.last_sync) >= wait - 5000;
        if (due) await runOne(pool, cfg, write, f);
      }
    } catch (e) {
      console.error("calendars:", e instanceof Error ? e.message : e);
    } finally {
      busy = false;
      if (again) {
        again = false;
        void round(true);
      }
    }
  };
  const tick = setInterval(() => void round(false), 60 * 1000);
  const first = setTimeout(() => void round(false), 5000);
  return {
    /** A space's tasks changed: its Google calendars get them within seconds. */
    nudge(spaceId: string) {
      nudged.add(spaceId);
      clearTimeout(timer);
      timer = setTimeout(() => void round(true), 4000);
    },
    stop() {
      clearInterval(tick);
      clearTimeout(first);
      clearTimeout(timer);
    },
  };
}

/** One calendar's round, its outcome kept on it (the apps show it). */
export async function runOne(pool: pg.Pool, cfg: GoogleConfig | null, write: WriteRows, f: FeedRow) {
  try {
    try {
      await runFeed(pool, cfg, write, f);
    } catch (e) {
      // Google turned the access token down: once more, with a fresh one (or the reason there is none).
      if (!(e instanceof GoogleError && e.status === 401)) throw e;
      await runFeed(pool, cfg, write, f);
    }
    await pool.query(`UPDATE vitro_feeds SET last_sync = $2, last_error = NULL WHERE id = $1`, [f.id, now()]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await pool.query(`UPDATE vitro_feeds SET last_sync = $2, last_error = $3 WHERE id = $1`, [f.id, now(), msg.slice(0, 500)]).catch(() => {});
  }
}
