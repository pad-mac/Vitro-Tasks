// Modules: elements in a list that take a section's place (a section row with
// a `kind`). The first is the rotation: jobs that come round every so often
// (every 7 days, every 2 weeks, every month) and are done by its members in
// turns. Whoever does a job, it is due again a full interval later, and the
// turn goes to the next member after the one who did it.
import { addDays, diffDays, fromKey, toKey } from "./dates";
import type { Duty, DutyUnit, Section, SectionKind } from "../shared/schema";

/** The kinds of modules there are, as offered in a list's Sections menu. */
export const MODULE_KINDS: { kind: Exclude<SectionKind, "">; name: string; hint: string; defaultName: string }[] = [
  { kind: "rotation", name: "Rotation", hint: "Recurring jobs, done in turns", defaultName: "Rotation" },
];

export const isModule = (s: Pick<Section, "kind">): boolean => !!s.kind;

export interface RotationConfig {
  /** Who takes turns, in order. */
  members: string[];
}

export function rotationConfig(section: Pick<Section, "config">): RotationConfig {
  try {
    const c = JSON.parse(section.config || "{}") as Partial<RotationConfig>;
    const members = Array.isArray(c.members) ? c.members.filter((m): m is string => typeof m === "string" && m.trim() !== "").map((m) => m.trim()) : [];
    return { members: [...new Set(members)] };
  } catch {
    return { members: [] };
  }
}

export const configText = (c: RotationConfig) => JSON.stringify({ members: c.members });

/** The member after `who` (the first again after the last); the first if `who` is not one of them. */
export function nextMember(members: string[], who: string | null | undefined): string {
  if (!members.length) return "";
  const i = members.findIndex((m) => m.toLowerCase() === (who ?? "").toLowerCase());
  return i < 0 ? members[0] : members[(i + 1) % members.length];
}

/** The member whose turn it is: the duty's own, or the first when that name is gone from the members. */
export function turnOf(duty: Pick<Duty, "turn">, members: string[]): string {
  const m = members.find((x) => x.toLowerCase() === (duty.turn ?? "").toLowerCase());
  return m ?? members[0] ?? "";
}

/** The same day n months on (the month's last day where it is shorter: Jan 31 → Feb 28). */
export function addMonthsKeepDay(key: string, n: number): string {
  const d = fromKey(key);
  const day = d.getDate();
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, last));
  return toKey(target);
}

export function addInterval(key: string, every: number, unit: DutyUnit): string {
  const n = Math.max(1, Math.round(every) || 1);
  if (unit === "month") return addMonthsKeepDay(key, n);
  return addDays(key, unit === "week" ? n * 7 : n);
}

export function intervalText(every: number, unit: DutyUnit): string {
  const n = Math.max(1, Math.round(every) || 1);
  if (n === 1) return unit === "day" ? "Every day" : unit === "week" ? "Every week" : "Every month";
  return `Every ${n} ${unit}s`;
}

/** What "done" changes: done today by `by`, due a full interval from today, the turn to the next member after `by`. */
export function doneBy(duty: Duty, by: string, members: string[], today: string): Partial<Duty> {
  const undo = JSON.stringify({ due: duty.due, turn: duty.turn, last_done: duty.last_done, last_by: duty.last_by });
  return {
    last_done: today,
    last_by: by,
    due: addInterval(today, duty.every, duty.unit),
    turn: nextMember(members, by) || by,
    undo,
  };
}

/** Takes the last "done" back (null: nothing to take back). */
export function undoDone(duty: Duty): Partial<Duty> | null {
  if (!duty.undo) return null;
  try {
    const u = JSON.parse(duty.undo) as Pick<Duty, "due" | "turn" | "last_done" | "last_by">;
    return { due: u.due ?? null, turn: u.turn ?? "", last_done: u.last_done ?? null, last_by: u.last_by ?? null, undo: null };
  } catch {
    return null;
  }
}

/** Was it done today (then the check shows done, and a second tap takes it back). */
export const doneToday = (duty: Pick<Duty, "last_done" | "undo">, today: string) => duty.last_done === today && !!duty.undo;

export type DueKind = "overdue" | "today" | "soon" | "later" | "none";

/** How a duty stands: days until it is due, as words. */
export function dueState(duty: Pick<Duty, "due">, today: string): { kind: DueKind; days: number; text: string } {
  if (!duty.due) return { kind: "none", days: 0, text: "Not planned" };
  const days = diffDays(today, duty.due);
  if (days < 0) return { kind: "overdue", days, text: days === -1 ? "1 day overdue" : `${-days} days overdue` };
  if (days === 0) return { kind: "today", days, text: "Due today" };
  if (days === 1) return { kind: "soon", days, text: "Tomorrow" };
  return { kind: days <= 3 ? "soon" : "later", days, text: `In ${days} days` };
}

/** A module's duties in their order. */
export function dutiesOf(duties: Duty[], moduleId: string): Duty[] {
  return duties.filter((d) => d.module_id === moduleId && !d.deleted).sort((a, b) => a.position - b.position);
}
