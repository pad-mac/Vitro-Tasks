// What a device sends to a server that is older than the app: entities that
// server does not keep yet (the duties of rotation modules, protocol 3) wait
// on the device, unsent, and go up once it says it keeps them.
import { describe, expect, it } from "vitest";
import { applyRemote, getMeta, loadAll, put, setMeta } from "../src/db/repo";
import { syncOnce, syncUrl } from "../src/db/sync";
import type { Duty, Section, SyncRequest } from "../src/shared/schema";
import { memoryDb } from "./helpers";

function fakeServer(protocol: number) {
  const seen: SyncRequest[] = [];
  let cursor = 0;
  const impl = (async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as SyncRequest;
    seen.push(body);
    cursor++;
    return new Response(JSON.stringify({ cursor, changes: {}, server: { protocol, version: "x" } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { seen, impl, setProtocol: (p: number) => (protocol = p) };
}

describe("sending only what a server keeps", () => {
  it("holds duties back from an older server and sends them once it is updated", async () => {
    const db = await memoryDb();
    await put(db, "tasks", { id: "t1", title: "Task", origin: "s" } as never, 1000);
    await put(db, "duties", { id: "d1", module_id: "m", title: "Bathroom", origin: "s" } as never, 1000);
    const srv = fakeServer(2);
    const cfg = { id: "s", url: "https://x", token: "t" };
    // Not known yet: sent without duties; the answer says 2.
    const r1 = await syncOnce(db, cfg, srv.impl);
    expect(Object.keys(srv.seen[0].changes)).toEqual(["tasks"]);
    expect(r1.outdated).toBe(true);
    expect(await getMeta(db, "sync_protocol:s")).toBe("2");
    // Still 2: still held back (and still waiting, not marked as sent); pulled from where it was.
    await syncOnce(db, cfg, srv.impl);
    expect(srv.seen[1].changes).toEqual({});
    expect(srv.seen[1].since).toBe(1);
    // The server updated: the duty goes up in the same sync, right after the answer says 3.
    srv.setProtocol(3);
    const r3 = await syncOnce(db, cfg, srv.impl);
    expect(srv.seen.slice(2).map((b) => Object.keys(b.changes).join(","))).toEqual(["", "duties"]);
    expect(r3.pushed).toBe(1);
    expect(r3.outdated).toBe(false);
    // Sent: nothing more.
    await syncOnce(db, cfg, srv.impl);
    expect(srv.seen.at(-1)!.changes).toEqual({});
  });

  it("a device that synced with an older app gets what that app skipped, once", async () => {
    const db = await memoryDb();
    // Pulled with 0.23.0: the module came as a plain section (its kind dropped), its jobs not at all, and the cursor went past both.
    const mod = { id: "m", list_id: "l", name: "Cleaning", position: 1, updated_at: 1000, deleted: 0 };
    await applyRemote(db, { sections: [mod] }, "s");
    await setMeta(db, "sync_cursor:s", "7");
    const seen: SyncRequest[] = [];
    const impl = (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as SyncRequest;
      seen.push(body);
      const all = {
        sections: [{ ...mod, kind: "rotation", config: '{"members":["Anna","Ben"]}' }],
        duties: [{ id: "d", module_id: "m", title: "Bathroom", position: 1, every: 7, unit: "day", turn: "Anna", due: "2026-12-09", updated_at: 1000, deleted: 0 }],
      };
      return new Response(JSON.stringify({ cursor: 9, changes: body.since === 0 ? all : {}, server: { protocol: 3, version: "x" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const cfg = { id: "s", url: "https://x", token: "t" };
    await syncOnce(db, cfg, impl);
    expect(seen[0].since).toBe(0);
    const secs = await loadAll<Section>(db, "sections");
    expect(secs.map((x) => [x.id, x.kind, x.config])).toEqual([["m", "rotation", '{"members":["Anna","Ben"]}']]);
    expect((await loadAll<Duty>(db, "duties")).map((d) => [d.title, d.turn, d.origin])).toEqual([["Bathroom", "Anna", "s"]]);
    // Once: from then on from its cursor.
    await syncOnce(db, cfg, impl);
    expect(seen[1].since).toBe(9);
  });

  it("goes to a space's own address when it has one", () => {
    expect(syncUrl({ url: "https://x/" })).toBe("https://x/v1/sync");
    expect(syncUrl({ url: "https://x", space: "main" })).toBe("https://x/v1/spaces/main/sync");
  });
});
