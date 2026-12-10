import { describe, expect, it } from "vitest";
import { addInterval, descriptionConfig, descriptionText, doneBy, doneToday, dueState, dutiesOf, intervalText, MODULE_KINDS, nextMember, rotationConfig, switchUnit, turnOf, undoDone } from "../src/lib/modules";
import { groupTasks, tasksForView, type Data } from "../src/lib/views";
import type { Duty, List, Section, Task } from "../src/shared/schema";

const duty = (p: Partial<Duty>): Duty => ({
  id: "d1", module_id: "m1", title: "Bathroom", position: 1, every: 7, unit: "day", turn: "Anna",
  due: "2026-12-09", last_done: null, last_by: null, undo: null, updated_at: 0, deleted: 0, ...p,
});

describe("rotation", () => {
  it("reads its members (trimmed, no blanks or doubles) and survives a broken config", () => {
    expect(rotationConfig({ config: JSON.stringify({ members: [" Anna ", "", "Ben", "Anna", 3] }) }).members).toEqual(["Anna", "Ben"]);
    expect(rotationConfig({ config: "{oops" }).members).toEqual([]);
    expect(rotationConfig({}).members).toEqual([]);
  });

  it("takes turns in order, round again after the last", () => {
    const m = ["Anna", "Ben", "Cleo"];
    expect(nextMember(m, "Anna")).toBe("Ben");
    expect(nextMember(m, "cleo")).toBe("Anna");
    expect(nextMember(m, "Someone")).toBe("Anna");
    expect(nextMember([], "Anna")).toBe("");
    expect(turnOf({ turn: "ben" }, m)).toBe("Ben");
    expect(turnOf({ turn: "Gone" }, m)).toBe("Anna");
  });

  it("counts intervals in days, weeks and months (month ends kept in range)", () => {
    expect(addInterval("2026-12-09", 3, "day")).toBe("2026-12-12");
    expect(addInterval("2026-12-28", 2, "week")).toBe("2027-01-11");
    expect(addInterval("2027-01-31", 1, "month")).toBe("2027-02-28");
    expect(addInterval("2026-11-15", 2, "month")).toBe("2027-01-15");
    expect(intervalText(1, "week")).toBe("Every week");
    expect(intervalText(10, "day")).toBe("Every 10 days");
  });

  it("done: due a full interval from the day it was done, and the turn moves past whoever did it", () => {
    const m = ["Anna", "Ben"];
    // Overdue, done late by the one whose turn it was: due a week from today.
    const d = duty({ due: "2026-12-01", turn: "Anna" });
    const p = doneBy(d, "Anna", m, "2026-12-09");
    expect(p).toMatchObject({ last_done: "2026-12-09", last_by: "Anna", due: "2026-12-16", turn: "Ben" });
    // Ben jumps in on Anna's turn: the next turn is Anna's again.
    expect(doneBy(d, "Ben", m, "2026-12-09").turn).toBe("Anna");
    // Three members: after Cleo, Anna.
    expect(doneBy(d, "Cleo", ["Anna", "Ben", "Cleo"], "2026-12-09").turn).toBe("Anna");
  });

  it("undo puts back exactly what was there", () => {
    const d = duty({ due: "2026-12-01", turn: "Anna", last_done: "2026-11-24", last_by: "Ben" });
    const after = { ...d, ...doneBy(d, "Anna", ["Anna", "Ben"], "2026-12-09") };
    expect(doneToday(after, "2026-12-09")).toBe(true);
    expect(doneToday(after, "2026-12-10")).toBe(false);
    const back = { ...after, ...undoDone(after) };
    expect(back).toMatchObject({ due: "2026-12-01", turn: "Anna", last_done: "2026-11-24", last_by: "Ben", undo: null });
    expect(undoDone(back)).toBeNull();
  });

  it("says how a job stands", () => {
    expect(dueState({ due: "2026-12-07" }, "2026-12-09")).toMatchObject({ kind: "overdue", text: "2 days overdue" });
    expect(dueState({ due: "2026-12-09" }, "2026-12-09")).toMatchObject({ kind: "today", text: "Due today" });
    expect(dueState({ due: "2026-12-10" }, "2026-12-09")).toMatchObject({ kind: "soon", text: "Tomorrow" });
    expect(dueState({ due: "2026-12-20" }, "2026-12-09")).toMatchObject({ kind: "later", text: "In 11 days" });
    expect(dueState({ due: null }, "2026-12-09").kind).toBe("none");
  });

  it("starts weeks and months at one, and goes back to the days it had", () => {
    const w = switchUnit({ every: 7, unit: "day" }, "week");
    expect(w).toMatchObject({ every: 1, unit: "week", prevDays: 7 });
    expect(switchUnit(w, "month")).toMatchObject({ every: 1, unit: "month", prevDays: 7 });
    expect(switchUnit(w, "day")).toEqual({ every: 7, unit: "day", prevDays: undefined });
    // Changed in between: as many days as it is now.
    expect(switchUnit({ ...w, every: 2 }, "day")).toMatchObject({ every: 14, unit: "day" });
    expect(switchUnit({ every: 2, unit: "month" }, "day")).toMatchObject({ every: 60, unit: "day" });
    const same = { every: 3, unit: "day" as const };
    expect(switchUnit(same, "day")).toBe(same);
  });

  it("lists a module's jobs in order, without deleted ones", () => {
    const all = [duty({ id: "b", position: 2 }), duty({ id: "a", position: 1 }), duty({ id: "x", deleted: 1 }), duty({ id: "o", module_id: "m2" })];
    expect(dutiesOf(all, "m1").map((d) => d.id)).toEqual(["a", "b"]);
  });
});

describe("description module", () => {
  it("keeps its text in the config, and reads nothing from a broken or missing one", () => {
    const config = descriptionConfig("# Flat\nKeys are under the **mat**.");
    expect(descriptionText({ config })).toBe("# Flat\nKeys are under the **mat**.");
    expect(descriptionText({ config: "{oops" })).toBe("");
    expect(descriptionText({ config: JSON.stringify({ text: 3 }) })).toBe("");
    expect(descriptionText({})).toBe("");
    const kind = MODULE_KINDS.find((k) => k.kind === "description");
    expect(kind && descriptionText({ config: kind.config })).toBe("");
  });
});

describe("modules in a list's groups", () => {
  const list: List = { id: "home", name: "Home", color: "", parent_id: null, position: 0, view_mode: "list", group_by: "section", sort_by: "manual", collapsed: 0, updated_at: 0, deleted: 0 };
  const t = (id: string, section_id: string | null): Task => ({
    id, list_id: "home", section_id, parent_id: null, title: id, notes: "", priority: 0, status: 0, start_date: null, start_time: null, end_date: null, end_time: null,
    deadline_date: null, deadline_time: null, completed_at: null, position: 1, pinned: 0, created_at: 0, updated_at: 0, deleted: 0, repeat: null,
  });
  const sec = (id: string, position: number, kind?: "rotation" | "description"): Section => ({ id, list_id: "home", name: id, position, updated_at: 0, deleted: 0, ...(kind ? { kind, config: "" } : {}) });
  const view = { kind: "list" as const, id: "home" };

  it("take their place among the sections, with no tasks of their own", () => {
    const data: Data = { lists: [list], sections: [sec("s1", 1), sec("rot", 2, "rotation"), sec("s2", 3)], tasks: [t("a", "s1"), t("b", "s2"), t("c", "rot")] };
    const g = groupTasks(tasksForView(view, data, false), { group_by: "section", sort_by: "manual" }, view, data);
    expect(g.map((x) => x.key)).toEqual(["nosection", "s1", "rot", "s2"]);
    expect(g[2].module?.id).toBe("rot");
    expect(g[2].tasks).toEqual([]);
    // A task that points at a module (from elsewhere) is still shown, under No Section.
    expect(g[0].tasks.map((x) => x.id)).toEqual(["c"]);
  });

  it("a description module is placed like any module", () => {
    const data: Data = { lists: [list], sections: [sec("s1", 1), sec("txt", 2, "description")], tasks: [t("a", "s1")] };
    const g = groupTasks(tasksForView(view, data, false), { group_by: "section", sort_by: "manual" }, view, data);
    expect(g.map((x) => [x.key, x.module?.kind ?? ""])).toEqual([["s1", ""], ["txt", "description"]]);
  });

  it("beside modules alone the list's tasks are its Tasks; a board keeps that column even when empty", () => {
    const data: Data = { lists: [list], sections: [sec("rot", 1, "rotation")], tasks: [] };
    const listMode = groupTasks([], { group_by: "section", sort_by: "manual", view_mode: "list" }, view, data);
    expect(listMode.map((x) => x.key)).toEqual(["rot"]);
    const board = groupTasks([], { group_by: "section", sort_by: "manual", view_mode: "kanban" }, view, data);
    expect(board.map((x) => [x.key, x.label])).toEqual([["nosection", "Tasks"], ["rot", "rot"]]);
  });

  it("sit above the groups when the list is grouped otherwise", () => {
    const data: Data = { lists: [list], sections: [sec("rot", 1, "rotation")], tasks: [t("a", null)] };
    const g = groupTasks(tasksForView(view, data, false), { group_by: "priority", sort_by: "manual" }, view, data);
    expect(g[0].module?.id).toBe("rot");
    expect(g.slice(1).every((x) => !x.module)).toBe(true);
  });
});
