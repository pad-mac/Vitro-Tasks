// Vitro Tasks sync server: Postgres, accounts with spaces (accounts.ts), and
// one sync endpoint per space.
// Config via environment: DATABASE_URL, VITRO_TOKEN, PORT (default 8787); for
// Google Calendar also GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and PUBLIC_URL
// (feeds.ts: calendars linked to lists).
import http from "node:http";
import pg from "pg";
import * as acc from "./accounts";
import { HttpError, MAIN_SPACE } from "./accounts";
import * as feeds from "./feeds";
import {
  ENTITY_NAMES,
  LOCAL_COLS,
  SYNC_PROTOCOL,
  colNames,
  intCols,
  withDefaults,
  type ChangeSet,
  type EntityName,
  type Row,
  type SyncRequest,
  type SyncResponse,
} from "../../src/shared/schema";

pg.types.setTypeParser(20, (v) => Number(v)); // BIGINT -> number

/** The release this server was built from (set in the published image). */
const VERSION = process.env.VITRO_VERSION || "dev";

/** Creates or upgrades every table (accounts, the main space as before, every other space). */
export async function migrate(pool: pg.Pool): Promise<void> {
  await acc.migrateAll(pool);
  await feeds.migrateFeeds(pool);
}

/** Rows written by the server itself (a linked calendar's entries), as a sync would write them. */
export function writeRows(pool: pg.Pool): feeds.WriteRows {
  return async (schema, rows) => {
    await sync(pool, { since: Number.MAX_SAFE_INTEGER, changes: { tasks: rows } }, schema);
  };
}

function validRow(row: Row): boolean {
  return !!row && typeof row.id === "string" && row.id.length > 0 && row.id.length <= 200 && Number.isFinite(Number(row.updated_at));
}

/** Never stored as a row's own fields. */
const NOT_FIELDS = new Set(["seq", "extra", ...LOCAL_COLS.map((c) => c.name)]);
/** Most a row may carry in fields this server has no column for. */
const EXTRA_LIMIT = 32 * 1024;

/**
 * One row's write: a new row takes defaults for what it leaves out; a known
 * row keeps every field the incoming one leaves out (an older app does not
 * clear what a newer one set). Fields without a column go into `extra`.
 */
function rowWrite(name: EntityName, row: Row, schema = "public"): { sql: string; params: unknown[] } {
  const cols = colNames(name);
  const known = new Set(cols);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!known.has(k) && !NOT_FIELDS.has(k) && v !== undefined) extra[k] = v;
  const extraJson = JSON.stringify(extra);
  if (extraJson.length > EXTRA_LIMIT) throw new HttpError(400, `too much in a ${name} row`);
  const present = cols.filter((c) => c !== "id" && c in row);
  const full = withDefaults(name, row);
  // Whole numbers only (BIGINT): fractions are rounded, anything else is the client's error.
  for (const c of intCols(name)) {
    const v = full[c];
    if (v === null || v === undefined) continue;
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) throw new HttpError(400, `bad number in a ${name} row: ${c}`);
    full[c] = Math.round(n);
  }
  const set = [...present.map((c) => `${c} = EXCLUDED.${c}`), `extra = cur.extra || EXCLUDED.extra`, "seq = EXCLUDED.seq"];
  return {
    sql:
      `INSERT INTO ${schema}.${name} AS cur (${cols.join(", ")}, extra, seq) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}, $${cols.length + 1}::jsonb, nextval('public.vitro_seq')) ` +
      `ON CONFLICT (id) DO UPDATE SET ${set.join(", ")} WHERE cur.updated_at < EXCLUDED.updated_at`,
    params: [...cols.map((c) => full[c] ?? null), extraJson],
  };
}

/**
 * Applies a client's changes and returns everything newer than its cursor, in
 * one space (its tables' schema; "public" is the main space, the tables from
 * before accounts). Last write wins per row by updated_at; every accepted
 * write gets the next sequence number, which is what cursors count.
 */
export async function sync(pool: pg.Pool, req: SyncRequest, schema = "public"): Promise<SyncResponse> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // One sync at a time, so sequence order equals commit order.
    await client.query("SELECT pg_advisory_xact_lock(727274)");
    for (const name of ENTITY_NAMES) {
      for (const row of req.changes?.[name] ?? []) {
        if (!validRow(row)) throw new HttpError(400, `invalid ${name} row`);
        const { sql, params } = rowWrite(name, row, schema);
        await client.query(sql, params);
      }
    }
    const since = Number(req.since) || 0;
    const changes: ChangeSet = {};
    let cursor = since;
    for (const name of ENTITY_NAMES) {
      const cols = colNames(name);
      const r = await client.query(`SELECT ${cols.join(", ")}, extra, seq FROM ${schema}.${name} WHERE seq > $1 ORDER BY seq`, [since]);
      if (r.rows.length) {
        changes[name] = r.rows.map(({ seq, extra, ...row }) => {
          cursor = Math.max(cursor, seq);
          // Its own columns win over anything kept in extra under the same name.
          return { ...(extra ?? {}), ...row } as Row;
        });
      }
    }
    await client.query("COMMIT");
    return { cursor, changes, server: { protocol: SYNC_PROTOCOL, version: VERSION, accounts: true } };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

function readBody(req: http.IncomingMessage, limit = 20 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, "body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function json(req: http.IncomingMessage, limit?: number): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse((await readBody(req, limit)) || "{}");
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "body is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "body is not a JSON object");
  return parsed as Record<string, unknown>;
}

const SPACE_PATH = /^\/v1\/spaces\/([A-Za-z0-9_-]{1,64})\/(sync|rename|members|members\/remove|members\/role|feeds|feeds\/add|feeds\/remove|feeds\/sync)$/;

export interface ServerOptions {
  /** Google Calendar (null: not set up). */
  google?: feeds.GoogleConfig | null;
  /** The calendars' rounds (a space's tasks changed: its Google calendars soon get them). */
  calendars?: { nudge(spaceId: string): void };
}

export function createServer(pool: pg.Pool, token: string, opts: ServerOptions = {}): http.Server {
  const google = opts.google ?? null;
  return http.createServer(async (req, res) => {
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    };
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...cors });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors);
        return void res.end();
      }
      const [path, query = ""] = (req.url ?? "/").split("?");
      if (req.method === "GET" && path === "/v1/health") return send(200, { ok: true, version: VERSION, protocol: SYNC_PROTOCOL, accounts: true, calendars: true, google: !!google });
      // Google's redirect back after connecting (a browser tab: no token).
      if (req.method === "GET" && path === "/v1/google/callback") {
        const r = await feeds.googleCallback(pool, google, new URLSearchParams(query));
        res.writeHead(r.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return void res.end(r.html);
      }
      const post = req.method === "POST";
      const small = 64 * 1024;
      // Signing in needs no token.
      if (post && path === "/v1/login") {
        const r = await acc.login(pool, await json(req, small));
        return send(200, { token: r.token, me: await acc.me(pool, r.principal) });
      }
      if (post && path === "/v1/register") {
        const r = await acc.register(pool, await json(req, small));
        return send(200, { token: r.token, me: await acc.me(pool, r.principal) });
      }
      const who = await acc.principal(pool, req.headers.authorization, token);
      // The server's own token syncs the main space, as before accounts.
      if (post && path === "/v1/sync") {
        if (who.kind !== "legacy") throw new HttpError(400, "Name the space: POST /v1/spaces/<id>/sync");
        const body = (await json(req)) as unknown as SyncRequest;
        const out = await sync(pool, body);
        if (body.changes?.tasks?.length) opts.calendars?.nudge(MAIN_SPACE);
        return send(200, out);
      }
      const spacePath = SPACE_PATH.exec(path);
      if (post && spacePath) {
        const [, space, what] = spacePath;
        if (what === "sync") {
          const schema = await acc.spaceSchema(pool, who, space);
          const body = (await json(req)) as unknown as SyncRequest;
          const out = await sync(pool, body, schema);
          if (body.changes?.tasks?.length) opts.calendars?.nudge(space);
          return send(200, out);
        }
        if (what.startsWith("feeds")) {
          // Any member of the space sees and changes its linked calendars.
          await acc.spaceSchema(pool, who, space);
          const body = await json(req, small);
          if (what === "feeds/add") {
            const id = await feeds.addFeed(pool, google, who, space, body);
            const row = (await pool.query<feeds.FeedRow>(`SELECT * FROM vitro_feeds WHERE id = $1`, [id])).rows[0];
            if (row) await feeds.runOne(pool, google, writeRows(pool), row);
          } else if (what === "feeds/remove") await feeds.removeFeed(pool, space, body);
          else if (what === "feeds/sync") {
            const rows = (await pool.query<feeds.FeedRow>(`SELECT * FROM vitro_feeds WHERE space_id = $1 AND ($2 = '' OR id = $2)`, [space, String(body.id ?? "")])).rows;
            for (const row of rows) await feeds.runOne(pool, google, writeRows(pool), row);
          }
          return send(200, { feeds: await feeds.listFeeds(pool, space) });
        }
        const body = await json(req, small);
        if (what === "rename") await acc.renameSpace(pool, who, space, body);
        else if (what === "members") await acc.addMember(pool, who, space, body);
        else if (what === "members/remove") await acc.removeMember(pool, who, space, body);
        else await acc.setRole(pool, who, space, body);
        return send(200, { me: await acc.me(pool, who) });
      }
      if (req.method === "GET" && path === "/v1/me") return send(200, await acc.me(pool, who));
      // The Google account calendars are linked through (a signed-in user's own; the server's token has one of its own).
      if (req.method === "GET" && path === "/v1/google") return send(200, await feeds.googleStatus(pool, google, who));
      if (req.method === "GET" && path === "/v1/google/calendars") return send(200, { calendars: await feeds.googleCalendars(pool, google, who) });
      if (post && path === "/v1/google/start") return send(200, { url: await feeds.googleStart(pool, google, who) });
      if (post && path === "/v1/google/disconnect") {
        await feeds.googleDisconnect(pool, google, who);
        return send(200, await feeds.googleStatus(pool, google, who));
      }
      if (post) {
        if (path === "/v1/setup") {
          const r = await acc.setup(pool, who, await json(req, small));
          return send(200, { token: r.token, me: await acc.me(pool, r.principal), space: MAIN_SPACE });
        }
        if (path === "/v1/logout") {
          await acc.logout(pool, who);
          return send(200, { ok: true });
        }
        const body = await json(req, small);
        if (path === "/v1/password") await acc.changePassword(pool, who, body);
        else if (path === "/v1/devices/remove") await acc.removeDevice(pool, who, body);
        else if (path === "/v1/spaces") {
          const id = await acc.newSpace(pool, who, body);
          return send(200, { id, me: await acc.me(pool, who) });
        } else if (path === "/v1/invites") {
          const invite = await acc.newInvite(pool, who);
          return send(200, { invite, me: await acc.me(pool, who) });
        } else if (path === "/v1/invites/remove") await acc.removeInvite(pool, who, body);
        else throw new HttpError(404, "not found");
        return send(200, { me: await acc.me(pool, who) });
      }
      throw new HttpError(404, "not found");
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      console.error(e);
      send(500, { error: "internal error" });
    }
  });
}

async function main() {
  const token = process.env.VITRO_TOKEN;
  const url = process.env.DATABASE_URL;
  if (!token || token.length < 16) throw new Error("Set VITRO_TOKEN to a secret of at least 16 characters.");
  if (!url) throw new Error("Set DATABASE_URL to a Postgres connection string.");
  const pool = new pg.Pool({ connectionString: url });
  await migrate(pool);
  const port = Number(process.env.PORT ?? 8787);
  const google = feeds.googleConfig();
  const calendars = feeds.startFeeds(pool, google, writeRows(pool));
  createServer(pool, token, { google, calendars }).listen(port, () =>
    console.log(`vitro sync server listening on :${port}${google ? " (Google Calendar set up)" : ""}`),
  );
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop()!)) {
  main().catch((e) => {
    console.error(e.message ?? e);
    process.exit(1);
  });
}
