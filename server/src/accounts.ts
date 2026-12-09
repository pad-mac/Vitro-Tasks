// Accounts and spaces.
//
// A user signs in with a name and a password; each device gets a token of its
// own (stored here only as a hash, revocable one by one). A space is one set
// of lists, tasks and settings with its own tables (a Postgres schema of its
// own): every user has a private space, and a space can have more members,
// each an owner or a member. Accounts are by invitation: the server's admin
// (the first user) makes one-time codes.
//
// The tables the server had before accounts (in the public schema) are the
// space "main", untouched: the first user, set up with the server's
// VITRO_TOKEN, owns it, and VITRO_TOKEN keeps syncing it (apps and widgets
// that are not signed in yet go on working).
import crypto from "node:crypto";
import type pg from "pg";
import { postgresDdl } from "../../src/shared/schema";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The space whose tables are the ones from before accounts. */
export const MAIN_SPACE = "main";

export type Role = "owner" | "member";

export interface Me {
  user: { id: string; username: string; admin: boolean };
  spaces: { id: string; name: string; role: Role; members: { id: string; username: string; role: Role }[] }[];
  devices: { id: string; name: string; created_at: number; last_seen: number; current: boolean }[];
  /** Open invitations (the admin only). */
  invites?: { id: string; created_at: number; expires_at: number }[];
}

/** Who a request comes from: a signed-in device, or the server's own token (the main space only). */
export type Principal = { kind: "legacy" } | { kind: "device"; userId: string; deviceId: string };

const now = () => Date.now();
const newId = (bytes = 9) => crypto.randomBytes(bytes).toString("hex");
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const INVITE_DAYS = 7;

/** Tables of the accounts themselves (in the public schema, next to the main space's). */
const AUTH_DDL = [
  `CREATE TABLE IF NOT EXISTS vitro_users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, pass TEXT NOT NULL, admin BOOLEAN NOT NULL DEFAULT false, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS vitro_spaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, schema_name TEXT NOT NULL UNIQUE, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS vitro_members (space_id TEXT NOT NULL REFERENCES vitro_spaces(id), user_id TEXT NOT NULL REFERENCES vitro_users(id), role TEXT NOT NULL, added_at BIGINT NOT NULL, PRIMARY KEY (space_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS vitro_devices (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES vitro_users(id), token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL, last_seen BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS vitro_invites (id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, used_by TEXT, used_at BIGINT)`,
];

const schemaOk = (s: string) => s === "public" || /^space_[0-9a-f]{18}$/.test(s);

/** Creates or upgrades every table: the accounts', the main space's (as before) and each space's. */
export async function migrateAll(pool: pg.Pool): Promise<void> {
  for (const stmt of postgresDdl()) await pool.query(stmt);
  for (const stmt of AUTH_DDL) await pool.query(stmt);
  await pool.query(`INSERT INTO vitro_spaces (id, name, schema_name, created_at) VALUES ($1, 'Private', 'public', $2) ON CONFLICT (id) DO NOTHING`, [MAIN_SPACE, now()]);
  const spaces = await pool.query<{ schema_name: string }>(`SELECT schema_name FROM vitro_spaces WHERE schema_name <> 'public'`);
  for (const { schema_name } of spaces.rows) if (schemaOk(schema_name)) for (const stmt of postgresDdl(schema_name)) await pool.query(stmt);
}

// ---------- Passwords and tokens ----------

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

function scrypt(password: string, salt: Buffer, o = SCRYPT): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password.normalize("NFC"), salt, o.keylen, { N: o.N, r: o.r, p: o.p, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? reject(e) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, N, r, p, salt, key] = stored.split("$");
  if (kind !== "scrypt" || !salt || !key) return false;
  const want = Buffer.from(key, "base64");
  const got = await scrypt(password, Buffer.from(salt, "base64"), { N: Number(N), r: Number(r), p: Number(p), keylen: want.length });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** A password's hash to compare against when the name is unknown (the answer takes as long either way). */
let dummyHash: Promise<string> | null = null;

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(sha256(a));
  const y = Buffer.from(sha256(b));
  return crypto.timingSafeEqual(x, y);
}

// ---------- Input ----------

const str = (v: unknown, field: string, max = 200): string => {
  if (typeof v !== "string") throw new HttpError(400, `${field} missing`);
  if (v.length > max) throw new HttpError(400, `${field} too long`);
  return v;
};

export function cleanUsername(v: unknown): string {
  const name = str(v, "username", 64).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(name)) throw new HttpError(400, "A username has 2 to 32 letters, digits, dots, dashes or underscores (lowercase).");
  return name;
}

function cleanPassword(v: unknown): string {
  const p = str(v, "password", 200);
  if (p.length < 8) throw new HttpError(400, "A password has at least 8 characters.");
  return p;
}

const cleanName = (v: unknown, field: string) => {
  const n = str(v, field, 80).trim();
  if (!n) throw new HttpError(400, `${field} is empty`);
  return n;
};

/** An invitation code as typed: any case, with or without its dashes and spaces. */
const normalCode = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");

// ---------- Failed sign-ins ----------

/** Failed sign-ins per username: after 10 within 15 minutes, that name waits out the rest of them. */
const fails = new Map<string, { count: number; first: number }>();
const FAIL_WINDOW = 15 * 60 * 1000;
const FAIL_MAX = 10;

function checkThrottle(key: string) {
  const f = fails.get(key);
  if (f && now() - f.first > FAIL_WINDOW) fails.delete(key);
  else if (f && f.count >= FAIL_MAX) throw new HttpError(429, "Too many failed attempts: try again in a few minutes.");
}

function noteFail(key: string) {
  // Old entries go once there are many (names that are tried once and never again).
  if (fails.size > 5000) for (const [k, v] of fails) if (now() - v.first > FAIL_WINDOW) fails.delete(k);
  const f = fails.get(key);
  if (!f || now() - f.first > FAIL_WINDOW) fails.set(key, { count: 1, first: now() });
  else f.count++;
}

// ---------- Principals ----------

export async function principal(pool: pg.Pool, header: string | undefined, legacyToken: string): Promise<Principal> {
  const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new HttpError(401, "bad or missing token");
  if (sameSecret(token, legacyToken)) return { kind: "legacy" };
  const r = await pool.query<{ id: string; user_id: string; last_seen: string | number }>(`SELECT id, user_id, last_seen FROM vitro_devices WHERE token_hash = $1`, [sha256(token)]);
  const d = r.rows[0];
  if (!d) throw new HttpError(401, "bad or missing token");
  // Seen: at most every ten minutes, not with every sync.
  if (now() - Number(d.last_seen) > 10 * 60 * 1000) await pool.query(`UPDATE vitro_devices SET last_seen = $1 WHERE id = $2`, [now(), d.id]);
  return { kind: "device", userId: d.user_id, deviceId: d.id };
}

function device(p: Principal): { userId: string; deviceId: string } {
  if (p.kind !== "device") throw new HttpError(403, "Sign in for this (the server's token only syncs its first space).");
  return p;
}

/** The schema of a space this principal may sync. */
export async function spaceSchema(pool: pg.Pool, p: Principal, spaceId: string): Promise<string> {
  if (p.kind === "legacy") {
    if (spaceId !== MAIN_SPACE) throw new HttpError(403, "not a member of this space");
    return "public";
  }
  const r = await pool.query<{ schema_name: string }>(
    `SELECT s.schema_name FROM vitro_spaces s JOIN vitro_members m ON m.space_id = s.id WHERE s.id = $1 AND m.user_id = $2`,
    [spaceId, p.userId],
  );
  const schema = r.rows[0]?.schema_name;
  if (!schema || !schemaOk(schema)) throw new HttpError(403, "not a member of this space");
  return schema;
}

async function role(pool: pg.Pool | pg.PoolClient, spaceId: string, userId: string): Promise<Role | null> {
  const r = await pool.query<{ role: Role }>(`SELECT role FROM vitro_members WHERE space_id = $1 AND user_id = $2`, [spaceId, userId]);
  return r.rows[0]?.role ?? null;
}

async function mustOwn(pool: pg.Pool, spaceId: string, userId: string) {
  if ((await role(pool, spaceId, userId)) !== "owner") throw new HttpError(403, "Only an owner of the space can do this.");
}

async function isAdmin(pool: pg.Pool, userId: string): Promise<boolean> {
  return (await pool.query(`SELECT 1 FROM vitro_users WHERE id = $1 AND admin`, [userId])).rowCount === 1;
}

// ---------- What a signed-in device sees ----------

export async function me(pool: pg.Pool, p: Principal): Promise<Me | { legacy: true; setup: boolean }> {
  if (p.kind === "legacy") {
    const users = await pool.query(`SELECT 1 FROM vitro_users LIMIT 1`);
    return { legacy: true, setup: users.rowCount === 0 };
  }
  const u = (await pool.query<{ id: string; username: string; admin: boolean }>(`SELECT id, username, admin FROM vitro_users WHERE id = $1`, [p.userId])).rows[0];
  const spaces = await pool.query<{ id: string; name: string; role: Role }>(
    `SELECT s.id, s.name, m.role FROM vitro_spaces s JOIN vitro_members m ON m.space_id = s.id WHERE m.user_id = $1 ORDER BY s.created_at, s.id`,
    [p.userId],
  );
  const members = await pool.query<{ space_id: string; id: string; username: string; role: Role }>(
    `SELECT m.space_id, u.id, u.username, m.role FROM vitro_members m JOIN vitro_users u ON u.id = m.user_id WHERE m.space_id = ANY($1) ORDER BY m.added_at, u.username`,
    [spaces.rows.map((s) => s.id)],
  );
  const devices = await pool.query<{ id: string; name: string; created_at: string; last_seen: string }>(
    `SELECT id, name, created_at, last_seen FROM vitro_devices WHERE user_id = $1 ORDER BY created_at`,
    [p.userId],
  );
  const out: Me = {
    user: u,
    spaces: spaces.rows.map((s) => ({ ...s, members: members.rows.filter((m) => m.space_id === s.id).map(({ id, username, role }) => ({ id, username, role })) })),
    devices: devices.rows.map((d) => ({ id: d.id, name: d.name, created_at: Number(d.created_at), last_seen: Number(d.last_seen), current: d.id === p.deviceId })),
  };
  if (u.admin) {
    const inv = await pool.query<{ id: string; created_at: string; expires_at: string }>(
      `SELECT id, created_at, expires_at FROM vitro_invites WHERE used_by IS NULL AND expires_at > $1 ORDER BY created_at`,
      [now()],
    );
    out.invites = inv.rows.map((i) => ({ id: i.id, created_at: Number(i.created_at), expires_at: Number(i.expires_at) }));
  }
  return out;
}

// ---------- Signing in ----------

async function newDevice(c: pg.Pool | pg.PoolClient, userId: string, name: unknown): Promise<{ token: string; deviceId: string }> {
  const token = `vt_${crypto.randomBytes(32).toString("base64url")}`;
  const id = newId();
  const label = typeof name === "string" ? name.trim().slice(0, 80) : "";
  await c.query(`INSERT INTO vitro_devices (id, user_id, token_hash, name, created_at, last_seen) VALUES ($1, $2, $3, $4, $5, $5)`, [id, userId, sha256(token), label, now()]);
  return { token, deviceId: id };
}

async function inTransaction<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // Accounts change one at a time (and never in the middle of a sync's lock order).
    await c.query("SELECT pg_advisory_xact_lock(727275)");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

async function nameFree(c: pg.PoolClient, username: string) {
  if ((await c.query(`SELECT 1 FROM vitro_users WHERE username = $1`, [username])).rowCount) throw new HttpError(409, "This username is taken.");
}

/** The first account, with the server's own token: it becomes the admin and owns the main space (the data from before). */
export async function setup(pool: pg.Pool, p: Principal, body: Record<string, unknown>) {
  if (p.kind !== "legacy") throw new HttpError(403, "Set up with the server's token.");
  const username = cleanUsername(body.username);
  const pass = await hashPassword(cleanPassword(body.password));
  return inTransaction(pool, async (c) => {
    if ((await c.query(`SELECT 1 FROM vitro_users LIMIT 1`)).rowCount) throw new HttpError(409, "This server has accounts already: sign in.");
    const userId = newId();
    await c.query(`INSERT INTO vitro_users (id, username, pass, admin, created_at) VALUES ($1, $2, $3, true, $4)`, [userId, username, pass, now()]);
    await c.query(`INSERT INTO vitro_members (space_id, user_id, role, added_at) VALUES ($1, $2, 'owner', $3)`, [MAIN_SPACE, userId, now()]);
    // The name the app had for this server (say "Home") names the space.
    if (typeof body.space_name === "string" && body.space_name.trim()) await c.query(`UPDATE vitro_spaces SET name = $1 WHERE id = $2`, [body.space_name.trim().slice(0, 80), MAIN_SPACE]);
    const d = await newDevice(c, userId, body.device);
    return { token: d.token, principal: { kind: "device", userId, deviceId: d.deviceId } as Principal };
  });
}

export async function login(pool: pg.Pool, body: Record<string, unknown>) {
  const username = cleanUsername(body.username);
  const password = str(body.password, "password");
  checkThrottle(username);
  const u = (await pool.query<{ id: string; pass: string }>(`SELECT id, pass FROM vitro_users WHERE username = $1`, [username])).rows[0];
  dummyHash ??= hashPassword(crypto.randomBytes(12).toString("hex"));
  const ok = await checkPassword(password, u?.pass ?? (await dummyHash));
  if (!u || !ok) {
    noteFail(username);
    throw new HttpError(401, "Wrong username or password.");
  }
  fails.delete(username);
  const d = await newDevice(pool, u.id, body.device);
  return { token: d.token, principal: { kind: "device", userId: u.id, deviceId: d.deviceId } as Principal };
}

/** A new account with an invitation code: it gets a private space of its own. */
export async function register(pool: pg.Pool, body: Record<string, unknown>) {
  const code = normalCode(str(body.code, "code", 100));
  const username = cleanUsername(body.username);
  const pass = await hashPassword(cleanPassword(body.password));
  checkThrottle(`code:${code.slice(0, 6)}`);
  const spaceId = newId();
  const schema = `space_${spaceId}`;
  const result = await inTransaction(pool, async (c) => {
    const inv = (await c.query<{ id: string }>(`SELECT id FROM vitro_invites WHERE code_hash = $1 AND used_by IS NULL AND expires_at > $2`, [sha256(code), now()])).rows[0];
    if (!inv) {
      noteFail(`code:${code.slice(0, 6)}`);
      throw new HttpError(403, "This invitation code is not valid (used, expired or mistyped).");
    }
    await nameFree(c, username);
    const userId = newId();
    await c.query(`INSERT INTO vitro_users (id, username, pass, admin, created_at) VALUES ($1, $2, $3, false, $4)`, [userId, username, pass, now()]);
    await c.query(`UPDATE vitro_invites SET used_by = $1, used_at = $2 WHERE id = $3`, [userId, now(), inv.id]);
    await createSpace(c, spaceId, schema, "Private", userId);
    const d = await newDevice(c, userId, body.device);
    return { token: d.token, principal: { kind: "device", userId, deviceId: d.deviceId } as Principal };
  });
  return result;
}

async function createSpace(c: pg.PoolClient, id: string, schema: string, name: string, owner: string) {
  if (!schemaOk(schema)) throw new HttpError(500, "bad space");
  for (const stmt of postgresDdl(schema)) await c.query(stmt);
  await c.query(`INSERT INTO vitro_spaces (id, name, schema_name, created_at) VALUES ($1, $2, $3, $4)`, [id, name, schema, now()]);
  await c.query(`INSERT INTO vitro_members (space_id, user_id, role, added_at) VALUES ($1, $2, 'owner', $3)`, [id, owner, now()]);
}

// ---------- Changes to an account ----------

export async function logout(pool: pg.Pool, p: Principal) {
  const d = device(p);
  await pool.query(`DELETE FROM vitro_devices WHERE id = $1 AND user_id = $2`, [d.deviceId, d.userId]);
}

export async function removeDevice(pool: pg.Pool, p: Principal, body: Record<string, unknown>) {
  const d = device(p);
  await pool.query(`DELETE FROM vitro_devices WHERE id = $1 AND user_id = $2`, [str(body.id, "id"), d.userId]);
}

export async function changePassword(pool: pg.Pool, p: Principal, body: Record<string, unknown>) {
  const d = device(p);
  const u = (await pool.query<{ pass: string; username: string }>(`SELECT pass, username FROM vitro_users WHERE id = $1`, [d.userId])).rows[0];
  checkThrottle(u.username);
  if (!(await checkPassword(str(body.old, "old password"), u.pass))) {
    noteFail(u.username);
    throw new HttpError(403, "The current password is wrong.");
  }
  await pool.query(`UPDATE vitro_users SET pass = $1 WHERE id = $2`, [await hashPassword(cleanPassword(body.new)), d.userId]);
}

export async function newSpace(pool: pg.Pool, p: Principal, body: Record<string, unknown>): Promise<string> {
  const d = device(p);
  const name = cleanName(body.name, "name");
  const id = newId();
  await inTransaction(pool, (c) => createSpace(c, id, `space_${id}`, name, d.userId));
  return id;
}

export async function renameSpace(pool: pg.Pool, p: Principal, spaceId: string, body: Record<string, unknown>) {
  const d = device(p);
  await mustOwn(pool, spaceId, d.userId);
  await pool.query(`UPDATE vitro_spaces SET name = $1 WHERE id = $2`, [cleanName(body.name, "name"), spaceId]);
}

export async function addMember(pool: pg.Pool, p: Principal, spaceId: string, body: Record<string, unknown>) {
  const d = device(p);
  await mustOwn(pool, spaceId, d.userId);
  const username = cleanUsername(body.username);
  const u = (await pool.query<{ id: string }>(`SELECT id FROM vitro_users WHERE username = $1`, [username])).rows[0];
  if (!u) throw new HttpError(404, "There is no user with this name on this server.");
  await pool.query(`INSERT INTO vitro_members (space_id, user_id, role, added_at) VALUES ($1, $2, 'member', $3) ON CONFLICT DO NOTHING`, [spaceId, u.id, now()]);
}

/** An owner sets a member's role; a space keeps at least one owner. */
export async function setRole(pool: pg.Pool, p: Principal, spaceId: string, body: Record<string, unknown>) {
  const d = device(p);
  const userId = str(body.user, "user");
  const next = body.role === "owner" ? "owner" : body.role === "member" ? "member" : null;
  if (!next) throw new HttpError(400, "role is owner or member");
  await inTransaction(pool, async (c) => {
    if ((await role(c, spaceId, d.userId)) !== "owner") throw new HttpError(403, "Only an owner of the space can do this.");
    if ((await role(c, spaceId, userId)) === null) throw new HttpError(404, "not a member");
    if (next === "member") {
      const owners = await c.query(`SELECT 1 FROM vitro_members WHERE space_id = $1 AND role = 'owner' AND user_id <> $2`, [spaceId, userId]);
      if (!owners.rowCount) throw new HttpError(409, "A space needs an owner.");
    }
    await c.query(`UPDATE vitro_members SET role = $1 WHERE space_id = $2 AND user_id = $3`, [next, spaceId, userId]);
  });
}

/** An owner takes a member out, or a member leaves. The space and its data stay. */
export async function removeMember(pool: pg.Pool, p: Principal, spaceId: string, body: Record<string, unknown>) {
  const d = device(p);
  const userId = str(body.user, "user");
  await inTransaction(pool, async (c) => {
    const mine = await role(c, spaceId, d.userId);
    if (userId !== d.userId && mine !== "owner") throw new HttpError(403, "Only an owner of the space can do this.");
    if ((await role(c, spaceId, userId)) === "owner") {
      const others = await c.query(`SELECT 1 FROM vitro_members WHERE space_id = $1 AND role = 'owner' AND user_id <> $2`, [spaceId, userId]);
      if (!others.rowCount) throw new HttpError(409, "A space needs an owner: make someone else owner first.");
    }
    await c.query(`DELETE FROM vitro_members WHERE space_id = $1 AND user_id = $2`, [spaceId, userId]);
  });
}

export async function newInvite(pool: pg.Pool, p: Principal): Promise<{ id: string; code: string; expires_at: number }> {
  const d = device(p);
  if (!(await isAdmin(pool, d.userId))) throw new HttpError(403, "Only the server's admin invites.");
  // Easy to read out or type: four groups of four, without 0/O or 1/I (80 bits).
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const raw = [...crypto.randomBytes(16)].map((b) => ALPHABET[b & 31]).join("");
  const code = raw.match(/.{4}/g)!.join("-");
  const id = newId();
  const expires_at = now() + INVITE_DAYS * 24 * 60 * 60 * 1000;
  await pool.query(`INSERT INTO vitro_invites (id, code_hash, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)`, [id, sha256(normalCode(code)), d.userId, now(), expires_at]);
  return { id, code, expires_at };
}

export async function removeInvite(pool: pg.Pool, p: Principal, body: Record<string, unknown>) {
  const d = device(p);
  if (!(await isAdmin(pool, d.userId))) throw new HttpError(403, "Only the server's admin invites.");
  await pool.query(`DELETE FROM vitro_invites WHERE id = $1 AND used_by IS NULL`, [str(body.id, "id")]);
}
