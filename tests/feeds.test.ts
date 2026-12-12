// Calendars linked to lists on the sync server (server/src/feeds.ts), against
// Postgres, a calendar address served here, and a stand-in for Google's
// Calendar API (its token, calendar list and events endpoints). Skipped without
// TEST_DATABASE_URL.
import http from "node:http";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, todayKey } from "../src/lib/dates";
import { createServer, migrate } from "../server/src/index";
import { googleConfig, type GoogleConfig } from "../server/src/feeds";

const env = process.env;
const TOKEN = "legacy-token-feeds-0123456789";
const DB = "vitro_feeds_test";
const TZ = "Europe/Berlin";

type Ev = Record<string, any> & { id: string; seq: number };

/** Google, as far as the server uses it. */
function fakeGoogle() {
  let seq = 0;
  /** The account took the access back: tokens and refreshes are refused. */
  const state = { revoked: false };
  const events = new Map<string, Ev[]>(); // calendar -> events
  const calls: { method: string; path: string; body?: any }[] = [];
  const stamp = () => new Date(Date.now() + seq * 1000).toISOString();
  const put = (cal: string, e: Record<string, any>) => {
    const list = events.get(cal) ?? [];
    const i = list.findIndex((x) => x.id === e.id);
    const next = { ...(i >= 0 ? list[i] : {}), ...e, seq: ++seq, updated: stamp() } as Ev;
    if (i >= 0) list[i] = next;
    else list.push(next);
    events.set(cal, list);
    return next;
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const u = new URL(req.url!, "http://x");
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (u.pathname === "/token") {
      const f = new URLSearchParams(raw);
      if (f.get("grant_type") === "authorization_code") {
        if (f.get("code") !== "good-code") return json(400, { error: "invalid_grant" });
        const idToken = ["e30", Buffer.from(JSON.stringify({ email: "me@example.com" })).toString("base64url"), "sig"].join(".");
        return json(200, { access_token: "a1", refresh_token: "r1", expires_in: 3600, id_token: idToken });
      }
      return f.get("refresh_token") === "r1" && !state.revoked ? json(200, { access_token: "a2", expires_in: 3600 }) : json(400, { error: "invalid_grant" });
    }
    if (u.pathname === "/revoke") return json(200, {});
    if (state.revoked || req.headers.authorization?.startsWith("Bearer a") !== true) return json(401, { error: { message: "no token" } });
    const body = raw ? JSON.parse(raw) : undefined;
    calls.push({ method: req.method!, path: u.pathname + u.search, body });
    const cals = [
      { id: "work", summary: "Work", accessRole: "owner", backgroundColor: "#ff0000", primary: true },
      { id: "holidays", summary: "Holidays", accessRole: "reader" },
    ];
    if (u.pathname === "/cal/users/me/calendarList") return json(200, { items: cals });
    let m = /^\/cal\/users\/me\/calendarList\/([^/]+)$/.exec(u.pathname);
    if (m) return json(200, cals.find((c) => c.id === decodeURIComponent(m![1])) ?? {});
    m = /^\/cal\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(u.pathname);
    if (!m) return json(404, { error: { message: "not found" } });
    const cal = decodeURIComponent(m[1]);
    const id = m[2] && decodeURIComponent(m[2]);
    if (req.method === "GET") {
      const since = Number(u.searchParams.get("syncToken") ?? 0);
      const list = (events.get(cal) ?? []).filter((e) => e.seq > since);
      return json(200, { items: list.map(({ seq: _s, ...e }) => e), nextSyncToken: String(seq) });
    }
    if (req.method === "POST") return json(200, (({ seq: _s, ...e }) => e)(put(cal, { ...body, id: `ev${seq + 1}`, status: "confirmed" })));
    if (req.method === "PATCH") return json(200, (({ seq: _s, ...e }) => e)(put(cal, { ...body, id })));
    if (req.method === "DELETE") {
      put(cal, { id, status: "cancelled" });
      res.writeHead(204);
      return void res.end();
    }
    json(400, {});
  });
  return { server, put, events, calls, state };
}

describe.skipIf(!env.TEST_DATABASE_URL)("calendars linked to lists", () => {
  let pool: pg.Pool;
  let server: http.Server;
  let icsServer: http.Server;
  const google = fakeGoogle();
  let base = "";
  let icsUrl = "";
  let ics = "";
  let cursor = 0;
  const today = todayKey();
  const d = (n: number) => addDays(today, n);
  const compact = (k: string) => k.replace(/-/g, "");

  const call = async (path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  /** Everything changed since the last look (as a device would get it). */
  const pull = async (changes: Record<string, unknown[]> = {}) => {
    const r = await call("/v1/sync", { since: cursor, changes });
    cursor = r.body.cursor;
    return (r.body.changes.tasks ?? []) as Record<string, any>[];
  };
  const all = async () => (await pool.query(`SELECT * FROM tasks ORDER BY title`)).rows as Record<string, any>[];

  beforeAll(async () => {
    env.VITRO_FEEDS_ALLOW_LOCAL = "1";
    const admin = new pg.Client({ connectionString: env.TEST_DATABASE_URL });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${DB}`);
    await admin.end();
    const u = new URL(env.TEST_DATABASE_URL!);
    u.pathname = `/${DB}`;
    pool = new pg.Pool({ connectionString: u.toString() });
    await migrate(pool);

    icsServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/calendar" });
      res.end(ics);
    });
    await new Promise<void>((r) => icsServer.listen(0, "127.0.0.1", r));
    icsUrl = `webcal://127.0.0.1:${(icsServer.address() as { port: number }).port}/cal.ics`.replace("webcal://", "http://");
    await new Promise<void>((r) => google.server.listen(0, "127.0.0.1", r));
    const g = `http://127.0.0.1:${(google.server.address() as { port: number }).port}`;

    server = createServer(pool, TOKEN, { google: null });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const cfg = googleConfig({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "secret", PUBLIC_URL: base, GOOGLE_AUTH_URL: `${g}/auth`, GOOGLE_TOKEN_URL: `${g}/token`, GOOGLE_REVOKE_URL: `${g}/revoke`, GOOGLE_API_URL: `${g}/cal` }) as GoogleConfig;
    // The same server, now with Google set up.
    await new Promise((r) => server.close(r));
    server = createServer(pool, TOKEN, { google: cfg });
    await new Promise<void>((r) => server.listen(Number(new URL(base).port), "127.0.0.1", r));

    await pull({
      lists: [
        { id: "subs", name: "Subscribed", updated_at: 1 },
        { id: "work", name: "Work", updated_at: 1 },
      ],
    });
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => icsServer.close(r));
    await new Promise((r) => google.server.close(r));
    await pool.end();
  });

  const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
  const vcal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR"].join("\r\n");

  it("says what it can do", async () => {
    const h = await call("/v1/health");
    expect(h.body).toMatchObject({ calendars: true, google: true });
  });

  it("subscribes a list to a calendar's address, one way", async () => {
    ics = vcal(
      vevent("UID:a@x", "SUMMARY:Dentist", `DTSTART;TZID=Europe/Berlin:${compact(d(3))}T090000`, `DTEND;TZID=Europe/Berlin:${compact(d(3))}T100000`, "LOCATION:Main St 1"),
      vevent("UID:b@x", "SUMMARY:Holiday", `DTSTART;VALUE=DATE:${compact(d(5))}`, `DTEND;VALUE=DATE:${compact(d(8))}`),
      vevent("UID:c@x", "SUMMARY:Choir", `DTSTART;TZID=Europe/Berlin:${compact(d(1))}T190000`, `DTEND;TZID=Europe/Berlin:${compact(d(1))}T203000`, "RRULE:FREQ=WEEKLY"),
    );
    const r = await call("/v1/spaces/main/feeds/add", { url: icsUrl, list_id: "subs", tz: TZ, name: "School" });
    expect(r.status).toBe(200);
    expect(r.body.feeds).toHaveLength(1);
    expect(r.body.feeds[0]).toMatchObject({ kind: "ics", name: "School", list_id: "subs", last_error: null });
    const t = await pull();
    const by = new Map(t.map((x) => [x.title, x]));
    expect(by.get("Dentist")).toMatchObject({ list_id: "subs", start_date: d(3), start_time: "09:00", end_time: "10:00", status: 0 });
    expect(by.get("Dentist")!.notes).toContain("Main St 1");
    expect(by.get("Holiday")).toMatchObject({ start_date: d(5), end_date: d(7), start_time: null });
    expect(by.get("Choir")).toMatchObject({ start_date: d(1), start_time: "19:00", end_time: "20:30", repeat: expect.stringContaining("FREQ=WEEKLY") });
  });

  it("brings changes field by field and removes what the calendar removed", async () => {
    const dentist = (await all()).find((t) => t.title === "Dentist")!;
    // Written on a device meanwhile: a note of its own.
    await pull({ tasks: [{ id: dentist.id, notes: "bring the card", updated_at: Date.now() }] });
    ics = vcal(
      vevent("UID:a@x", "SUMMARY:Dentist (moved)", `DTSTART;TZID=Europe/Berlin:${compact(d(4))}T090000`, `DTEND;TZID=Europe/Berlin:${compact(d(4))}T100000`, "LOCATION:Main St 1"),
      vevent("UID:c@x", "SUMMARY:Choir", `DTSTART;TZID=Europe/Berlin:${compact(d(1))}T190000`, `DTEND;TZID=Europe/Berlin:${compact(d(1))}T203000`, "RRULE:FREQ=WEEKLY"),
    );
    const feed = (await call("/v1/spaces/main/feeds", {})).body.feeds[0];
    await call("/v1/spaces/main/feeds/sync", { id: feed.id });
    const t = new Map((await all()).map((x) => [x.id, x]));
    expect(t.get(dentist.id)).toMatchObject({ title: "Dentist (moved)", start_date: d(4), notes: "bring the card", deleted: 0 });
    expect([...t.values()].find((x) => x.title === "Holiday")!.deleted).toBe(1);
    // Nothing new: nothing written.
    const before = (await pool.query(`SELECT MAX(seq) AS s FROM tasks`)).rows[0].s;
    await call("/v1/spaces/main/feeds/sync", { id: feed.id });
    expect((await pool.query(`SELECT MAX(seq) AS s FROM tasks`)).rows[0].s).toBe(before);
  });

  it("unlinking leaves the tasks, and linking again finds them instead of adding them twice", async () => {
    const feed = (await call("/v1/spaces/main/feeds", {})).body.feeds[0];
    await call("/v1/spaces/main/feeds/remove", { id: feed.id });
    expect((await call("/v1/spaces/main/feeds", {})).body.feeds).toHaveLength(0);
    const n = (await all()).filter((t) => t.deleted === 0).length;
    await call("/v1/spaces/main/feeds/add", { url: icsUrl, list_id: "subs", tz: TZ });
    expect((await all()).filter((t) => t.deleted === 0).length).toBe(n);
    const again = (await call("/v1/spaces/main/feeds", {})).body.feeds[0];
    await call("/v1/spaces/main/feeds/remove", { id: again.id });
  });

  it("refuses what is not a calendar", async () => {
    ics = "<html>nope</html>";
    const r = await call("/v1/spaces/main/feeds/add", { url: icsUrl, list_id: "subs", tz: TZ });
    expect(r.body.feeds[0].last_error).toMatch(/not give a calendar/);
    await call("/v1/spaces/main/feeds/remove", { id: r.body.feeds[0].id });
    expect((await call("/v1/spaces/main/feeds/add", { url: "ftp://x.org/a.ics", list_id: "subs" })).status).toBe(400);
  });

  it("connects a Google account", async () => {
    expect((await call("/v1/google")).body).toMatchObject({ configured: true, connected: false });
    const start = await call("/v1/google/start", {});
    const url = new URL(start.body.url);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("redirect_uri")).toBe(`${base}/v1/google/callback`);
    expect(url.searchParams.get("scope")).toContain("calendar.events");
    const state = url.searchParams.get("state")!;
    const bad = await fetch(`${base}/v1/google/callback?state=wrong&code=good-code`);
    expect(bad.status).toBe(400);
    const ok = await fetch(`${base}/v1/google/callback?state=${state}&code=good-code`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("me@example.com");
    // A state works once.
    expect((await fetch(`${base}/v1/google/callback?state=${state}&code=good-code`)).status).toBe(400);
    expect((await call("/v1/google")).body).toMatchObject({ connected: true, email: "me@example.com" });
    const cals = (await call("/v1/google/calendars")).body.calendars;
    expect(cals).toEqual([
      { id: "work", name: "Work", color: "#ff0000", writable: true, primary: true },
      { id: "holidays", name: "Holidays", color: "", writable: false, primary: false },
    ]);
  });

  let feedId = "";
  it("links a Google calendar: its events come in, the list's tasks go out", async () => {
    google.put("work", { id: "g1", status: "confirmed", summary: "Standup", start: { dateTime: `${d(2)}T09:00:00+01:00` }, end: { dateTime: `${d(2)}T09:15:00+01:00` } });
    google.put("work", {
      id: "g2",
      status: "confirmed",
      summary: "Gym",
      start: { dateTime: `${d(1)}T18:00:00`, timeZone: TZ },
      end: { dateTime: `${d(1)}T19:00:00`, timeZone: TZ },
      recurrence: ["RRULE:FREQ=WEEKLY"],
    });
    // One occurrence deleted at Google.
    google.put("work", { id: `g2_${compact(d(8))}T170000Z`, status: "cancelled", recurringEventId: "g2", originalStartTime: { dateTime: `${d(8)}T18:00:00+01:00` } });
    // In the list before it was linked: goes to Google.
    await pull({ tasks: [{ id: "t-old", list_id: "work", title: "Dinner with Anna", start_date: d(6), start_time: "19:30", updated_at: Date.now() }] });
    const r = await call("/v1/spaces/main/feeds/add", { kind: "google", calendar: "work", list_id: "work", tz: TZ });
    expect(r.status).toBe(200);
    const feed = r.body.feeds.find((f: any) => f.kind === "google");
    feedId = feed.id;
    expect(feed).toMatchObject({ name: "Work", account: "me@example.com", writable: true, last_error: null });
    const t = await all();
    expect(t.find((x) => x.title === "Standup")).toMatchObject({ list_id: "work", start_date: d(2), start_time: "09:00", end_time: "09:15" });
    expect(t.find((x) => x.title === "Gym")).toMatchObject({ start_date: d(1), start_time: "18:00", repeat: `FREQ=WEEKLY;INTERVAL=1;EXDATE=${compact(d(8))}` });
    const sent = google.calls.find((c) => c.method === "POST");
    expect(sent?.body).toMatchObject({ summary: "Dinner with Anna", start: { dateTime: `${d(6)}T19:30:00`, timeZone: TZ }, end: { dateTime: `${d(6)}T20:30:00`, timeZone: TZ } });
    // Nothing goes back and forth by itself.
    const n = google.calls.length;
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    expect(google.calls.filter((c) => c.method !== "GET").length).toBe(google.calls.slice(0, n).filter((c) => c.method !== "GET").length);
  });

  it("sends a task's changes and takes the calendar's", async () => {
    const standup = (await all()).find((x) => x.title === "Standup")!;
    await pull({ tasks: [{ id: standup.id, title: "Standup (team)", notes: "[Office](https://www.google.com/maps/search/?api=1&query=Office)\nagenda", updated_at: Date.now() }] });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    const patch = google.calls.filter((c) => c.method === "PATCH").pop();
    expect(patch?.path).toContain("/events/g1");
    expect(patch?.body).toMatchObject({ summary: "Standup (team)", description: "agenda", location: "Office" });
    // Changed at Google: comes in, the task's own other fields stay.
    google.put("work", { id: "g1", summary: "Standup (all)" });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    expect((await all()).find((x) => x.id === standup.id)).toMatchObject({ title: "Standup (all)", notes: "[Office](https://www.google.com/maps/search/?api=1&query=Office)\nagenda" });
    // A new task in the list goes out once.
    await pull({ tasks: [{ id: "t-new", list_id: "work", title: "Review", start_date: d(3), updated_at: Date.now() }] });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    const posts = google.calls.filter((c) => c.method === "POST" && c.body.summary === "Review");
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ start: { date: d(3) }, end: { date: d(4) } });
  });

  it("deletes on both sides", async () => {
    await pull({ tasks: [{ id: "t-new", deleted: 1, updated_at: Date.now() }] });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    expect(google.calls.some((c) => c.method === "DELETE")).toBe(true);
    const standup = (await all()).find((x) => x.title === "Standup (all)")!;
    google.put("work", { id: "g1", status: "cancelled" });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    expect((await all()).find((x) => x.id === standup.id)!.deleted).toBe(1);
  });

  it("a series done here keeps its first date at Google; an occurrence deleted here is left out there", async () => {
    const gym = (await all()).find((x) => x.title === "Gym")!;
    const before = google.calls.filter((c) => c.method === "PATCH").length;
    // Done once: the task moves on to the next week.
    await pull({ tasks: [{ id: gym.id, start_date: d(15), updated_at: Date.now() }] });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    expect(google.calls.filter((c) => c.method === "PATCH").length).toBe(before);
    // One occurrence deleted here.
    await pull({ tasks: [{ id: gym.id, repeat: `FREQ=WEEKLY;INTERVAL=1;EXDATE=${compact(d(22))}`, updated_at: Date.now() }] });
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    const patch = google.calls.filter((c) => c.method === "PATCH").pop()!;
    expect(patch.path).toContain("/events/g2");
    expect(patch.body.start).toEqual({ dateTime: `${d(1)}T18:00:00`, timeZone: TZ });
    expect(patch.body.recurrence[0]).toBe("RRULE:FREQ=WEEKLY;INTERVAL=1");
    expect(patch.body.recurrence[1]).toContain(`${compact(d(22))}T180000`);
  });

  it("asks to connect again once Google takes the access back, and keeps the links when it is", async () => {
    const feed = async () => (await call("/v1/spaces/main/feeds", {})).body.feeds.find((f: { id: string }) => f.id === feedId);
    google.state.revoked = true;
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    expect((await feed()).last_error).toContain("Connect Google Calendar again");
    expect((await call("/v1/google")).body).toMatchObject({ connected: true, broken: true });
    google.state.revoked = false;
    const state = new URL((await call("/v1/google/start", {})).body.url).searchParams.get("state");
    expect((await fetch(`${base}/v1/google/callback?state=${state}&code=good-code`)).status).toBe(200);
    expect((await call("/v1/google")).body).toMatchObject({ connected: true, broken: false });
    // Same account: still linked, and due at once.
    expect((await feed()).last_sync).toBeNull();
    await call("/v1/spaces/main/feeds/sync", { id: feedId });
    expect((await feed()).last_error).toBeNull();
  });

  it("disconnecting Google unlinks its calendars and leaves the tasks", async () => {
    const n = (await all()).filter((t) => t.deleted === 0).length;
    const r = await call("/v1/google/disconnect", {});
    expect(r.body).toMatchObject({ connected: false });
    expect((await call("/v1/spaces/main/feeds", {})).body.feeds).toHaveLength(0);
    expect((await all()).filter((t) => t.deleted === 0).length).toBe(n);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM vitro_feed_items`)).rows[0].n).toBe(0);
  });
});
