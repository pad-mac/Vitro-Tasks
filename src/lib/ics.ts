// iCalendar (.ics) files and feeds: events (and to-dos) read into tasks.
// Used by the app's import (a file, a file opened with the app) and by the
// sync server's calendar subscriptions and Google Calendar links, so it uses
// nothing outside src/lib and src/shared.
//
// Times: a task's dates are floating local values. A time in UTC or in a named
// time zone is shown in `tz` (the time zone of whoever imports it; the device's
// own when not given); a floating time stays as written. Windows' own zone names
// (Outlook) are mapped for the common ones; an unknown zone counts as floating.
import { addDays, diffDays, pad } from "./dates";
import { withLocation } from "./markdown";
import { formatRule, nextOccurrence, occurrences, parseRule } from "./repeat";

export interface IcsTime {
  /** The date as written (YYYY-MM-DD). */
  date: string;
  /** The time as written (HH:MM:SS); null for a whole day. */
  time: string | null;
  utc: boolean;
  tz: string | null;
}

export interface IcsEvent {
  kind: "event" | "todo";
  uid: string;
  /** What tells this entry apart from the others of its calendar (default: the UID, a changed occurrence's with its date). */
  key?: string;
  summary: string;
  description: string;
  location: string;
  start: IcsTime | null;
  end: IcsTime | null;
  /** DURATION (when there is no end). */
  duration: string | null;
  /** To-dos: when it is due. */
  due: IcsTime | null;
  rrule: string | null;
  exdates: IcsTime[];
  /** Set on a changed occurrence of a series: which one it replaces. */
  recurrenceId: IcsTime | null;
  status: string;
  priority: number;
  completed: IcsTime | null;
}

// ---------- Reading the file ----------

function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

/** Content lines, unfolded (a line starting with a space or tab goes on the one before). */
function unfold(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function readProp(line: string): Prop | null {
  // The value starts after the first colon outside quotes.
  let q = false;
  let i = 0;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') q = !q;
    else if (c === ":" && !q) break;
  }
  if (i >= line.length) return null;
  const head = line.slice(0, i).split(";");
  const params: Record<string, string> = {};
  for (const p of head.slice(1)) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: head[0].toUpperCase(), params, value: line.slice(i + 1) };
}

function readTime(p: Prop): IcsTime | null {
  const v = p.value.trim().split(",")[0];
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v);
  if (!m) return null;
  return {
    date: `${m[1]}-${m[2]}-${m[3]}`,
    time: m[4] ? `${m[4]}:${m[5]}:${m[6] ?? "00"}` : null,
    utc: !!m[7],
    tz: m[7] ? null : (p.params.TZID ?? null),
  };
}

/** RRULE and EXDATE lines (a Google Calendar event's `recurrence`). */
export function readRecurrence(lines: string[]): { rrule: string | null; exdates: IcsTime[] } {
  let rrule: string | null = null;
  const exdates: IcsTime[] = [];
  for (const line of lines) {
    const p = readProp(line);
    if (!p) continue;
    if (p.name === "RRULE" && !rrule) rrule = p.value.trim();
    else if (p.name === "EXDATE")
      for (const v of p.value.split(",")) {
        const t = readTime({ ...p, value: v });
        if (t) exdates.push(t);
      }
  }
  return { rrule, exdates };
}

/** Every VEVENT and VTODO in a file. */
export function parseIcs(text: string): IcsEvent[] {
  const out: IcsEvent[] = [];
  let cur: IcsEvent | null = null;
  let depth = 0;
  for (const line of unfold(text)) {
    if (!line.trim()) continue;
    const p = readProp(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      const what = p.value.trim().toUpperCase();
      if (!cur && (what === "VEVENT" || what === "VTODO")) {
        cur = {
          kind: what === "VTODO" ? "todo" : "event",
          uid: "",
          summary: "",
          description: "",
          location: "",
          start: null,
          end: null,
          duration: null,
          due: null,
          rrule: null,
          exdates: [],
          recurrenceId: null,
          status: "",
          priority: 0,
          completed: null,
        };
        depth = 0;
      } else if (cur) depth++; // an alarm inside the event
      continue;
    }
    if (p.name === "END") {
      if (cur && depth > 0) depth--;
      else if (cur) {
        out.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur || depth > 0) continue;
    switch (p.name) {
      case "UID":
        cur.uid = p.value.trim();
        break;
      case "SUMMARY":
        cur.summary = unescapeText(p.value).trim();
        break;
      case "DESCRIPTION":
        cur.description = unescapeText(p.value);
        break;
      case "LOCATION":
        cur.location = unescapeText(p.value).trim();
        break;
      case "DTSTART":
        cur.start = readTime(p);
        break;
      case "DTEND":
        cur.end = readTime(p);
        break;
      case "DUE":
        cur.due = readTime(p);
        break;
      case "DURATION":
        cur.duration = p.value.trim();
        break;
      case "RRULE":
        cur.rrule = p.value.trim();
        break;
      case "EXDATE":
        for (const v of p.value.split(",")) {
          const t = readTime({ ...p, value: v });
          if (t) cur.exdates.push(t);
        }
        break;
      case "RECURRENCE-ID":
        cur.recurrenceId = readTime(p);
        break;
      case "STATUS":
        cur.status = p.value.trim().toUpperCase();
        break;
      case "PRIORITY":
        cur.priority = parseInt(p.value, 10) || 0;
        break;
      case "COMPLETED":
        cur.completed = readTime(p);
        break;
    }
  }
  return out;
}

// ---------- Time zones ----------

const WINDOWS_ZONES: Record<string, string> = {
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "Romance Standard Time": "Europe/Paris",
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest",
  "Russian Standard Time": "Europe/Moscow",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "Pacific Standard Time": "America/Los_Angeles",
  "Tokyo Standard Time": "Asia/Tokyo",
  "China Standard Time": "Asia/Shanghai",
  "India Standard Time": "Asia/Kolkata",
  "AUS Eastern Standard Time": "Australia/Sydney",
  UTC: "UTC",
  "Coordinated Universal Time": "UTC",
};

const formats = new Map<string, Intl.DateTimeFormat | null>();
function formatFor(tz: string): Intl.DateTimeFormat | null {
  let f = formats.get(tz);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch {
      f = null;
    }
    formats.set(tz, f);
  }
  return f;
}

/** A known zone's name (Windows names mapped), or null. */
export function zoneName(tz: string | null | undefined): string | null {
  if (!tz) return null;
  const name = WINDOWS_ZONES[tz] ?? tz.replace(/^\/[^/]*\/[^/]*\//, ""); // "/mozilla.org/20050126_1/Europe/Berlin"
  return formatFor(name) ? name : null;
}

/** The wall clock in `tz` (the device's own zone when null) at a moment. */
export function wallClock(ms: number, tz: string | null): { date: string; time: string } {
  const f = tz ? formatFor(tz) : null;
  if (!f) {
    const d = new Date(ms);
    return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
  }
  const v: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(ms))) v[p.type] = p.value;
  return { date: `${v.year}-${v.month}-${v.day}`, time: `${v.hour === "24" ? "00" : v.hour}:${v.minute}` };
}

/** The moment a wall clock time in `tz` (the device's own zone when null) stands for. */
export function momentOf(date: string, time: string, tz: string | null): number {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi, s] = time.split(":").map(Number);
  const f = tz ? formatFor(tz) : null;
  if (!f) return new Date(y, m - 1, d, h, mi, s || 0).getTime();
  const guess = Date.UTC(y, m - 1, d, h, mi, s || 0);
  const offset = (ms: number) => {
    const w = wallClock(ms, tz);
    const [wy, wm, wd] = w.date.split("-").map(Number);
    const [wh, wmi] = w.time.split(":").map(Number);
    return Date.UTC(wy, wm - 1, wd, wh, wmi, s || 0) - ms;
  };
  let ms = guess - offset(guess);
  const again = guess - offset(ms);
  if (again !== ms) ms = again;
  return ms;
}

/** A time from the file as a date and time in `tz`. */
export function localOf(t: IcsTime, tz: string | null): { date: string; time: string | null } {
  if (!t.time) return { date: t.date, time: null };
  if (!t.utc && !zoneName(t.tz)) return { date: t.date, time: t.time.slice(0, 5) }; // floating
  const ms = t.utc ? Date.UTC(+t.date.slice(0, 4), +t.date.slice(5, 7) - 1, +t.date.slice(8, 10), +t.time.slice(0, 2), +t.time.slice(3, 5), +t.time.slice(6, 8)) : momentOf(t.date, t.time, zoneName(t.tz));
  return wallClock(ms, tz);
}

/** DURATION ("PT1H30M", "P1D", "P2W") in minutes. */
function durationMinutes(v: string | null): number | null {
  const m = v && /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v);
  if (!m) return null;
  const min = (+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * 1440 + +(m[4] ?? 0) * 60 + +(m[5] ?? 0);
  return m[1] === "-" ? -min : min;
}

// ---------- Into tasks ----------

export interface IcsTask {
  uid: string;
  /** The entry's key in its calendar (see IcsEvent.key). */
  key: string;
  title: string;
  notes: string;
  start_date: string | null;
  start_time: string | null;
  end_date: string | null;
  end_time: string | null;
  repeat: string | null;
  priority: number;
  status: number;
  completed_at: number | null;
}

export interface IcsOptions {
  /** Time zone the tasks' times are in (the device's own when not given). */
  tz?: string | null;
  today: string;
  now: number;
  /** Also events that ended long ago (otherwise only from 30 days back). */
  keepPast?: boolean;
}

/** A description from a calendar, as plain text (some send HTML). */
function plain(text: string): string {
  if (!/<\/?(br|p|div|a|b|i|u|span|ul|li|ol)\b/i.test(text)) return text.trim();
  return text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, (_, href: string, label: string) => (label && label !== href ? `[${label}](${href})` : href))
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const RULE_KEYS = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "COUNT", "UNTIL"]);

/** An RRULE as the app stores it (only what it follows), with the dates it leaves out; null when it cannot follow it. */
export function ruleOf(rrule: string, exdates: string[], tz: string | null): string | null {
  const parts: string[] = [];
  for (const part of rrule.replace(/^RRULE:/i, "").split(";")) {
    const [k, v] = part.split("=");
    const key = (k ?? "").trim().toUpperCase();
    if (!RULE_KEYS.has(key) || !v) continue;
    if (key === "UNTIL") {
      const t = readTime({ name: "UNTIL", params: {}, value: v });
      if (t) parts.push(`UNTIL=${localOf(t, tz).date.replace(/-/g, "")}`);
      continue;
    }
    parts.push(`${key}=${v.trim().toUpperCase()}`);
  }
  if (exdates.length) parts.push(`EXDATE=${[...new Set(exdates)].sort().map((d) => d.replace(/-/g, "")).join(",")}`);
  // As the app writes its own rules (so the same rule reads the same everywhere).
  const rule = parseRule(parts.join(";"));
  return rule ? formatRule(rule) : null;
}

/**
 * The events (and to-dos) of a calendar as tasks. A series starts at its next
 * occurrence from today (with COUNT turned into an end date); a changed
 * occurrence becomes a task of its own and is left out of its series; what was
 * cancelled is left out. What already ended comes in done.
 */
export function icsTasks(events: IcsEvent[], o: IcsOptions): IcsTask[] {
  const tz = o.tz ?? null;
  const out: IcsTask[] = [];
  // Changed or cancelled occurrences: left out of their series.
  const moved = new Map<string, string[]>();
  for (const e of events) {
    if (e.recurrenceId && e.uid) {
      const d = localOf(e.recurrenceId, tz).date;
      moved.set(e.uid, [...(moved.get(e.uid) ?? []), d]);
    }
  }
  const oldest = addDays(o.today, -30);
  for (const e of events) {
    if (e.status === "CANCELLED") continue;
    const begin = e.kind === "todo" ? (e.due ?? e.start) : e.start;
    if (!begin && e.kind === "event") continue;
    const s = begin ? localOf(begin, tz) : null;
    let start_date = s?.date ?? null;
    const start_time = s?.time ?? null;
    let end_date: string | null = null;
    let end_time: string | null = null;
    if (e.kind === "event" && s && begin) {
      let end = e.end ? localOf(e.end, tz) : null;
      if (!end && e.duration) {
        const min = durationMinutes(e.duration);
        if (min && min > 0) {
          if (!begin.time) end = { date: addDays(s.date, Math.ceil(min / 1440)), time: null };
          else {
            const at = momentOf(s.date, `${s.time}:00`, tz) + min * 60000;
            end = wallClock(at, tz);
          }
        }
      }
      if (end) {
        if (!begin.time) {
          // A whole-day event's end is the day after its last.
          const last = end.time ? end.date : addDays(end.date, -1);
          if (last > s.date) end_date = last;
        } else if (end.time) {
          if (end.date > s.date) {
            end_date = end.date;
            end_time = end.time;
          } else if (end.date === s.date && end.time > (s.time ?? "")) end_time = end.time;
        }
      }
    }
    // A series: what the app can follow of it, starting at its next occurrence.
    let repeat: string | null = null;
    let over = false;
    if (e.rrule && start_date && !e.recurrenceId) {
      const ex = [...e.exdates.map((t) => localOf(t, tz).date), ...(moved.get(e.uid) ?? [])];
      repeat = ruleOf(e.rrule, ex, tz);
      const rule = parseRule(repeat);
      if (rule && repeat) {
        if (rule.count !== null) {
          const all = occurrences({ ...rule, except: [] }, start_date, start_date, "9999-12-31", rule.count);
          repeat = formatRule({ ...rule, count: null, until: all[all.length - 1] ?? start_date });
        }
        if (start_date < o.today) {
          const next = nextOccurrence(parseRule(repeat)!, start_date, addDays(o.today, -1));
          if (next) {
            const shift = diffDays(start_date, next);
            start_date = next;
            if (end_date) end_date = addDays(end_date, shift);
            // Dates now behind the series are dropped.
            const r = parseRule(repeat)!;
            repeat = formatRule({ ...r, except: r.except.filter((d) => d > next) });
          } else over = true;
        }
      }
    }
    const lastDay = end_date ?? start_date;
    if (!o.keepPast && lastDay && lastDay < oldest && (!repeat || over)) continue;
    if (over) repeat = null;
    // Ended already (a to-do: marked completed): done.
    const endsAt = lastDay ? momentOf(lastDay, `${(end_time ?? start_time ?? "23:59")}:00`, tz) : null;
    const done = e.kind === "todo" ? e.status === "COMPLETED" || !!e.completed : !repeat && endsAt !== null && endsAt < o.now;
    let notes = plain(e.description);
    if (e.location) notes = withLocation(notes, e.location);
    const key = e.key ?? (e.recurrenceId ? `${e.uid}#${localOf(e.recurrenceId, tz).date}` : e.uid || `${e.summary}|${begin?.date ?? ""}${begin?.time ?? ""}`);
    out.push({
      uid: e.uid,
      key,
      title: e.summary || "Untitled",
      notes,
      start_date,
      start_time,
      end_date,
      end_time: start_time ? end_time : null,
      repeat,
      // iCalendar: 1 highest … 9 lowest.
      priority: e.priority >= 1 && e.priority <= 4 ? 3 : e.priority === 5 ? 2 : e.priority >= 6 ? 1 : 0,
      status: done ? 1 : 0,
      completed_at: done ? (e.completed?.time ? momentOf(localOf(e.completed, tz).date, `${localOf(e.completed, tz).time}:00`, tz) : (endsAt ?? o.now)) : null,
    });
  }
  return out;
}

/** A file's events as tasks; a file whose events all ended long ago brings them all (it was picked on purpose). */
export function icsFileTasks(text: string, o: IcsOptions): IcsTask[] {
  const events = parseIcs(text);
  const recent = icsTasks(events, o);
  return recent.length || !events.length ? recent : icsTasks(events, { ...o, keepPast: true });
}

/** A short hash of what an event says, to see whether it changed since it was read. */
export function eventHash(t: IcsTask): string {
  const s = JSON.stringify([t.title, t.notes, t.start_date, t.start_time, t.end_date, t.end_time, t.repeat, t.priority, t.status]);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
