// Accounts and spaces on the sync server, against Postgres (a database of its own,
// made next to TEST_DATABASE_URL and started fresh). Skipped without it.
import http from "node:http";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadAll, put } from "../src/db/repo";
import { syncOnce, type SyncConfig } from "../src/db/sync";
import { postgresDdl, type Duty, type Task } from "../src/shared/schema";
import { createServer, migrate } from "../server/src/index";
import { memoryDb } from "./helpers";

const env = process.env;
const TOKEN = "legacy-token-0123456789";
const DB = "vitro_accounts_test";

describe.skipIf(!env.TEST_DATABASE_URL)("accounts and spaces", () => {
  let pool: pg.Pool;
  let server: http.Server;
  let base = "";

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: env.TEST_DATABASE_URL });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${DB}`);
    await admin.end();
    const u = new URL(env.TEST_DATABASE_URL!);
    u.pathname = `/${DB}`;
    pool = new pg.Pool({ connectionString: u.toString() });
    // A server from before accounts: only its tables, as the old migrate made them.
    for (const stmt of postgresDdl().filter((s) => !/duties/.test(s))) await pool.query(stmt.replace("public.vitro_seq", "vitro_seq"));
    server = createServer(pool, TOKEN);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  const call = async (path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const legacy: SyncConfig = { url: "", token: TOKEN };
  const titles = async (db: Awaited<ReturnType<typeof memoryDb>>) => (await loadAll<Task>(db, "tasks")).map((t) => t.title).sort().join(",");

  let patrick = "";
  let anna = "";
  let shared = "";
  let annaPrivate = "";

  it("upgrades a server from before accounts without touching its data", async () => {
    // Data as an old server stored it (a field from a newer app kept in extra).
    await pool.query(`INSERT INTO lists (id, name, updated_at, seq) VALUES ('home', 'Home', 1000, nextval('vitro_seq'))`);
    await pool.query(
      `INSERT INTO tasks (id, title, list_id, repeat, updated_at, extra, seq) VALUES ('t1', 'Old task', 'home', 'FREQ=WEEKLY;INTERVAL=1', 1000, '{"later":"kept"}', nextval('vitro_seq'))`,
    );
    const before = (await pool.query("SELECT id, title, repeat, updated_at, seq, extra FROM tasks ORDER BY id")).rows;
    expect(before).toHaveLength(1);

    await migrate(pool);
    await migrate(pool); // repeatable
    const after = (await pool.query("SELECT id, title, repeat, updated_at, seq, extra FROM tasks ORDER BY id")).rows;
    expect(after).toEqual(before);
    // The old token still syncs it, and a device that had it gets nothing again.
    const b = await memoryDb();
    const first = await syncOnce(b, { ...legacy, url: base });
    expect(first.pulled).toBe(2);
    expect(await titles(b)).toBe("Old task");
    expect(await syncOnce(b, { ...legacy, url: base })).toMatchObject({ pushed: 0, pulled: 0 });
    // The health check says what the server can do.
    expect((await call("/v1/health")).body).toMatchObject({ ok: true, accounts: true, protocol: 3 });
  });

  it("sets up the first account with the server's token: it owns the data from before", async () => {
    expect((await call("/v1/me", undefined, TOKEN)).body).toEqual({ legacy: true, setup: true });
    expect((await call("/v1/setup", { username: "Patrick", password: "short" }, TOKEN)).status).toBe(400);
    const r = await call("/v1/setup", { username: "Patrick", password: "correct horse", device: "Windows app" }, TOKEN);
    expect(r.status).toBe(200);
    patrick = r.body.token;
    expect(r.body.me.user).toMatchObject({ username: "patrick", admin: true });
    expect(r.body.me.spaces).toEqual([{ id: "main", name: "Private", role: "owner", members: [expect.objectContaining({ username: "patrick", role: "owner" })] }]);
    // Once only.
    expect((await call("/v1/setup", { username: "other", password: "correct horse" }, TOKEN)).status).toBe(409);
    expect((await call("/v1/me", undefined, TOKEN)).body).toEqual({ legacy: true, setup: false });
    // Signed in, the same data, in its space; the old address wants a space now.
    const c = await memoryDb();
    await syncOnce(c, { url: base, token: patrick, space: "main" });
    expect(await titles(c)).toBe("Old task");
    await expect(syncOnce(c, { url: base, token: patrick })).rejects.toThrow(/400/);
    // The server's token keeps working for the main space only.
    const d = await memoryDb();
    await syncOnce(d, { ...legacy, url: base, space: "main" });
    expect(await titles(d)).toBe("Old task");
  });

  it("signs in by name and password, and stops guessing after ten failures", async () => {
    expect((await call("/v1/login", { username: "patrick", password: "wrong one" })).status).toBe(401);
    expect((await call("/v1/login", { username: "nobody", password: "wrong one" })).status).toBe(401);
    const r = await call("/v1/login", { username: "Patrick", password: "correct horse", device: "iPhone" });
    expect(r.status).toBe(200);
    expect(r.body.me.devices.map((x: { name: string; current: boolean }) => `${x.name}${x.current ? "*" : ""}`)).toEqual(["Windows app", "iPhone*"]);
    for (let i = 0; i < 10; i++) await call("/v1/login", { username: "nobody", password: "wrong one" });
    expect((await call("/v1/login", { username: "nobody", password: "wrong one" })).status).toBe(429);
    // Another name is not held up by it.
    expect((await call("/v1/login", { username: "patrick", password: "correct horse" })).status).toBe(200);
  });

  it("lets only the admin invite; a code makes one account with a private space", async () => {
    const inv = await call("/v1/invites", {}, patrick);
    expect(inv.status).toBe(200);
    const code = inv.body.invite.code as string;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
    expect(inv.body.me.invites).toHaveLength(1);
    expect((await call("/v1/register", { code: "NOPE-NOPE-NOPE-NOPE", username: "anna", password: "anna's secret" })).status).toBe(403);
    expect((await call("/v1/register", { code, username: "patrick", password: "anna's secret" })).status).toBe(409);
    const r = await call("/v1/register", { code: ` ${code.toLowerCase().replace(/-/g, " ")} `, username: "Anna", password: "anna's secret", device: "Web" });
    expect(r.status).toBe(200);
    anna = r.body.token;
    expect(r.body.me.user).toMatchObject({ username: "anna", admin: false });
    expect(r.body.me.spaces).toHaveLength(1);
    expect(r.body.me.spaces[0]).toMatchObject({ name: "Private", role: "owner" });
    annaPrivate = r.body.me.spaces[0].id;
    // The code is used up; Anna cannot invite.
    expect((await call("/v1/register", { code, username: "anna2", password: "anna's secret" })).status).toBe(403);
    expect((await call("/v1/invites", {}, anna)).status).toBe(403);
    expect((await call("/v1/me", undefined, patrick)).body.invites).toEqual([]);
  });

  it("keeps spaces apart: a private space is its owner's only", async () => {
    const a = await memoryDb();
    await put(a, "tasks", { id: "anna1", title: "Anna's own" }, 2000);
    await syncOnce(a, { url: base, token: anna, space: annaPrivate });
    // Patrick (and the server's token) cannot reach it; Anna cannot reach his.
    await expect(syncOnce(await memoryDb(), { url: base, token: patrick, space: annaPrivate })).rejects.toThrow(/403/);
    await expect(syncOnce(await memoryDb(), { url: base, token: TOKEN, space: annaPrivate })).rejects.toThrow(/403/);
    await expect(syncOnce(await memoryDb(), { url: base, token: anna, space: "main" })).rejects.toThrow(/403/);
    await expect(syncOnce(await memoryDb(), { url: base, token: anna })).rejects.toThrow(/400/);
    // Nothing of hers in the main space's tables.
    expect((await pool.query("SELECT id FROM tasks WHERE id = 'anna1'")).rowCount).toBe(0);
  });

  it("shares a space: the owner adds members, both sync it, members cannot manage it", async () => {
    const made = await call("/v1/spaces", { name: "Shared" }, patrick);
    expect(made.status).toBe(200);
    shared = made.body.id;
    expect((await call(`/v1/spaces/${shared}/members`, { username: "ghost" }, patrick)).status).toBe(404);
    const added = await call(`/v1/spaces/${shared}/members`, { username: "anna" }, patrick);
    expect(added.body.me.spaces.find((s: { id: string }) => s.id === shared).members.map((m: { username: string; role: string }) => `${m.username}:${m.role}`)).toEqual(["patrick:owner", "anna:member"]);
    const annaMe = await call("/v1/me", undefined, anna);
    expect(annaMe.body.spaces.map((s: { name: string; role: string }) => `${s.name}:${s.role}`)).toEqual(["Private:owner", "Shared:member"]);

    const p = await memoryDb();
    const a = await memoryDb();
    await put(p, "tasks", { id: "s1", title: "Shared by Patrick" }, 3000);
    await put(p, "duties", { id: "d1", module_id: "m1", title: "Bathroom", every: 7, turn: "Patrick", due: "2026-12-10" }, 3000);
    await syncOnce(p, { url: base, token: patrick, space: shared });
    await syncOnce(a, { url: base, token: anna, space: shared });
    expect(await titles(a)).toBe("Shared by Patrick");
    expect((await loadAll<Duty>(a, "duties"))[0]).toMatchObject({ id: "d1", title: "Bathroom", every: 7, turn: "Patrick", due: "2026-12-10" });

    // Members do not rename, add or remove others.
    expect((await call(`/v1/spaces/${shared}/rename`, { name: "Mine" }, anna)).status).toBe(403);
    expect((await call(`/v1/spaces/${shared}/members`, { username: "patrick" }, anna)).status).toBe(403);
    const patrickId = (await call("/v1/me", undefined, patrick)).body.user.id;
    expect((await call(`/v1/spaces/${shared}/members/remove`, { user: patrickId }, anna)).status).toBe(403);
    expect((await call(`/v1/spaces/${shared}/rename`, { name: "Household" }, patrick)).body.me.spaces.find((s: { id: string }) => s.id === shared).name).toBe("Household");
    // The last owner cannot leave or step down; with a second owner they can.
    expect((await call(`/v1/spaces/${shared}/members/remove`, { user: patrickId }, patrick)).status).toBe(409);
    expect((await call(`/v1/spaces/${shared}/members/role`, { user: patrickId, role: "member" }, patrick)).status).toBe(409);
    const annaId = annaMe.body.user.id;
    expect((await call(`/v1/spaces/${shared}/members/role`, { user: annaId, role: "owner" }, patrick)).status).toBe(200);
    expect((await call(`/v1/spaces/${shared}/rename`, { name: "Household" }, anna)).status).toBe(200);
    // A member who leaves loses access; the space and its data stay.
    expect((await call(`/v1/spaces/${shared}/members/remove`, { user: annaId }, anna)).status).toBe(200);
    await expect(syncOnce(await memoryDb(), { url: base, token: anna, space: shared })).rejects.toThrow(/403/);
    const again = await memoryDb();
    await syncOnce(again, { url: base, token: patrick, space: shared });
    expect(await titles(again)).toBe("Shared by Patrick");
  });

  it("signs a device out, alone; changes a password", async () => {
    const r = await call("/v1/login", { username: "anna", password: "anna's secret", device: "Phone" });
    const second = r.body.token as string;
    const list = (await call("/v1/me", undefined, anna)).body.devices as { id: string; name: string }[];
    const phone = list.find((d) => d.name === "Phone")!;
    await call("/v1/devices/remove", { id: phone.id }, anna);
    expect((await call("/v1/me", undefined, second)).status).toBe(401);
    expect((await call("/v1/me", undefined, anna)).status).toBe(200);
    expect((await call("/v1/password", { old: "wrong", new: "new secret 123" }, anna)).status).toBe(403);
    expect((await call("/v1/password", { old: "anna's secret", new: "new secret 123" }, anna)).status).toBe(200);
    expect((await call("/v1/login", { username: "anna", password: "new secret 123" })).status).toBe(200);
    await call("/v1/logout", {}, anna);
    expect((await call("/v1/me", undefined, anna)).status).toBe(401);
  });

  it("brings every space's tables up to date on start (new columns reach them too)", async () => {
    const schema = (await pool.query("SELECT schema_name FROM vitro_spaces WHERE id = $1", [shared])).rows[0].schema_name;
    await pool.query(`ALTER TABLE ${schema}.tasks DROP COLUMN horizon`);
    await migrate(pool);
    const cols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'tasks'", [schema])).rows.map((r) => r.column_name);
    expect(cols).toContain("horizon");
    // And its rows are as they were.
    expect((await pool.query(`SELECT title FROM ${schema}.tasks`)).rows).toEqual([{ title: "Shared by Patrick" }]);
  });
});
