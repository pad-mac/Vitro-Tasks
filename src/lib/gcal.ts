// Google Calendar events and tasks. A linked calendar's events are read like
// an .ics file's (lib/ics), so both kinds of calendar become the same tasks;
// a task in a linked list goes back as an event (eventBody). Used by the sync
// server (server/src/feeds.ts), which does the talking to Google; nothing here
// uses the network.
import { addDays, pad } from "./dates";
import { icsTasks, momentOf, readRecurrence, wallClock, type IcsEvent, type IcsTask, type IcsTime } from "./ics";
import { locationOf } from "./markdown";
import { formatRule, parseRule } from "./repeat";
import { plainText } from "./rich";

export interface GTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

/** An event as the Calendar API returns it (only what the app reads). */
export interface GEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: GTime;
  end?: GTime;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: GTime;
  updated?: string;
}

/** The task fields a calendar entry sets, and what a linked list's task sends back. */
export const FEED_FIELDS = ["title", "notes", "start_date", "start_time", "end_date", "end_time", "repeat", "priority", "status", "completed_at"] as const;
export type FeedField = (typeof FEED_FIELDS)[number];
export type FeedValues = Record<FeedField, string | number | null>;
/** What goes back to Google (an event has no priority, and a finished task is not a deleted event). */
export const PUSHED_FIELDS: FeedField[] = ["title", "notes", "start_date", "start_time", "end_date", "end_time", "repeat"];

export function feedValues(t: Partial<Record<FeedField, unknown>>): FeedValues {
  const out = {} as FeedValues;
  for (const f of FEED_FIELDS) {
    const v = t[f];
    out[f] = v === undefined || v === "" ? (f === "title" || f === "notes" ? "" : f === "priority" || f === "status" ? 0 : null) : (v as string | number | null);
  }
  return out;
}

export function sameValue(a: unknown, b: unknown): boolean {
  return (a ?? null) === (b ?? null) || String(a ?? "") === String(b ?? "");
}

function gtime(t: GTime | undefined): IcsTime | null {
  if (!t) return null;
  if (t.date) return { date: t.date, time: null, utc: false, tz: null };
  if (!t.dateTime) return null;
  // Google sends an offset; a time without one is in the event's own zone.
  if (!/(Z|[+-]\d\d:?\d\d)$/.test(t.dateTime)) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?/.exec(t.dateTime);
    return m ? { date: m[1], time: `${m[2]}${m[3] ?? ":00"}`, utc: false, tz: t.timeZone ?? null } : null;
  }
  const ms = Date.parse(t.dateTime);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
    utc: true,
    tz: null,
  };
}

/**
 * Which series a changed or cancelled occurrence belongs to, and which of its
 * dates it was. Google gives both; a deleted one may come with its id alone
 * ("<series>_20261218T173000Z" or "<series>_20261218").
 */
export function occurrenceOf(e: GEvent): { series: string; original: GTime } | null {
  if (e.recurringEventId && e.originalStartTime) return { series: e.recurringEventId, original: e.originalStartTime };
  const m = /^(.+)_(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(e.id);
  if (!m) return null;
  const date = `${m[2]}-${m[3]}-${m[4]}`;
  return { series: e.recurringEventId ?? m[1], original: m[5] ? { dateTime: `${date}T${m[5]}:${m[6]}:${m[7]}Z` } : { date } };
}

/** A calendar's events (cancelled occurrences included: they leave their dates out of the series) for lib/ics. */
export function googleEvents(events: GEvent[]): IcsEvent[] {
  return events.map((e): IcsEvent => {
    const occ = e.recurringEventId || e.status === "cancelled" ? occurrenceOf(e) : null;
    const { rrule, exdates } = readRecurrence(e.recurrence ?? []);
    return {
      kind: "event",
      uid: occ?.series ?? e.id,
      key: e.id,
      summary: e.summary ?? "",
      description: e.description ?? "",
      location: e.location ?? "",
      start: gtime(e.start),
      end: gtime(e.end),
      duration: null,
      due: null,
      rrule: occ ? null : rrule,
      exdates,
      recurrenceId: occ ? gtime(occ.original) : null,
      status: (e.status ?? "confirmed").toUpperCase(),
      priority: 0,
      completed: null,
    };
  });
}

export function googleTasks(events: GEvent[], o: { tz: string; today: string; now: number }): IcsTask[] {
  return icsTasks(googleEvents(events), o);
}

/** A description's place (its first line, when that is a place alone) and the rest. */
export function splitPlace(notes: string): { place: string; rest: string } {
  const nl = notes.indexOf("\n");
  const first = nl < 0 ? notes : notes.slice(0, nl);
  const at = first.indexOf("](");
  if (first.startsWith("[") && first.endsWith(")") && at > 0) {
    const place = locationOf(first.slice(at + 2, -1));
    if (place !== null) return { place, rest: nl < 0 ? "" : notes.slice(nl + 1) };
  }
  return { place: "", rest: notes };
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** The recurrence lines for a task's rule (what Google can follow: not "from the day it was done"). */
export function recurrenceLines(repeat: string | null | undefined, startTime: string | null, tz: string): string[] {
  const rule = parseRule(repeat);
  if (!rule) return [];
  let line = formatRule({ ...rule, fromDone: false, except: [] });
  // A timed series ends at the end of its last day, in UTC (RFC 5545).
  if (rule.until && startTime) line = line.replace(/UNTIL=\d{8}/, `UNTIL=${stamp(momentOf(rule.until, "23:59:59", tz))}`);
  const out = [`RRULE:${line}`];
  if (rule.except.length) {
    const dates = rule.except.map((d) => d.replace(/-/g, ""));
    out.push(startTime ? `EXDATE;TZID=${tz}:${dates.map((d) => `${d}T${startTime.replace(":", "")}00`).join(",")}` : `EXDATE;VALUE=DATE:${dates.join(",")}`);
  }
  return out;
}

/**
 * A task as an event: its title, description (a leading place becomes the
 * event's location), dates and times (in `tz`) and repeat. `seriesStart`: a
 * series keeps the first date it has at Google (a task moves on as it is done).
 * Null for a task without a date.
 */
export function eventBody(t: Partial<FeedValues>, tz: string, seriesStart?: string | null): Record<string, unknown> | null {
  let sd = (t.start_date as string | null) ?? null;
  if (!sd) return null;
  const st = (t.start_time as string | null) ?? null;
  let ed = (t.end_date as string | null) ?? null;
  const et = (t.end_time as string | null) ?? null;
  if (seriesStart && seriesStart !== sd) {
    if (ed) ed = addDays(seriesStart, Math.max(0, Math.round((Date.parse(ed) - Date.parse(sd)) / 86400000)));
    sd = seriesStart;
  }
  const { place, rest } = splitPlace(String(t.notes ?? ""));
  let start: GTime;
  let end: GTime;
  if (!st) {
    start = { date: sd };
    end = { date: addDays(ed && ed > sd ? ed : sd, 1) };
  } else {
    start = { dateTime: `${sd}T${st}:00`, timeZone: tz };
    if (et) end = { dateTime: `${ed ?? sd}T${et}:00`, timeZone: tz };
    else {
      // No end: an hour, as the calendar shows it.
      const w = wallClock(momentOf(ed ?? sd, `${st}:00`, tz) + 3600000, tz);
      end = { dateTime: `${w.date}T${w.time}:00`, timeZone: tz };
    }
  }
  return {
    summary: plainText(String(t.title ?? "")),
    description: rest,
    location: place,
    start,
    end,
    recurrence: recurrenceLines(t.repeat as string | null, st, tz),
  };
}

/** The rule without the dates it leaves out (to see whether a series is still the same one). */
export function ruleCore(repeat: string | null | undefined): string | null {
  const r = parseRule(repeat);
  return r ? formatRule({ ...r, except: [], fromDone: false }) : null;
}
