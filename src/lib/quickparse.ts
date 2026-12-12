// Parser for the quick add bar and task titles. Recognised tokens are removed from the title.
//   Planned date: today, tomorrow, day after tomorrow, fri, on fri, next fri (next week's),
//     this fri, 24.12., 24.12.2027, 2026-12-24, 24 dec, dec 24, 24th december 2027,
//     in 3 days / weeks / months / years, in a week, next month, next year,
//     this / next weekend, end of month, end of week; with "on" or "am" in front too.
//   Horizon: this week, next week (diese Woche, nächste Woche).
//   Time: 14:30, 3pm, 3:30 pm, 15h, 15 Uhr, 15.30 Uhr, at 15, um 15, noon, in 2 hours.
//   Span: 14:00-15:30, 2-4pm, 14 bis 16 Uhr, from 2 to 4pm, for 90 min, for 2h (end time);
//     24.12.-30.12., fri to sun, 24.12. bis 30.12. (end date).
//   Deadline: ^ before any date (^fri, ^next fri, ^24.12.), or by / due / fällig / bis before one.
//   Priority: p1 p2 p3 or !1 !2 !3 (high … low); !high !med !low; ! !! !!! (low … high).
//   List and section: #list, #list/section, /section.
//   Place: at Café Central, @home, at "Zum Schwarzen Kameel".
//   Repeat: daily, every day, every other week, every 2 months, every mon and thu,
//     every weekday, every 15th, every last fri; then "until 31.12." or "5 times".
// German words work too (heute, morgen, übermorgen, mo..so, nächsten Montag, am Wochenende,
// in 2 Wochen, täglich, jeden Montag, jede zweite Woche, alle 3 Monate, werktags, montags).
import { addDays, addMonths, diffDays, pad, startOfWeek, todayKey, toKey } from "./dates";
import { horizonWeek, separateWhen } from "./horizon";
import { withLocation } from "./markdown";
import { dateForRule, describeRepeat, firstDate, formatRule, newRule, parseRule, type Freq, type Rule } from "./repeat";
import type { Task } from "../shared/schema";

export interface QuickParse {
  title: string;
  start_date: string | null;
  start_time: string | null;
  /** End of a span: "24.12.-30.12.", "fri to sun". */
  end_date: string | null;
  /** End of a time span: "14:00-15:30", "for 90 min". */
  end_time: string | null;
  /** True when only a time was typed and today was assumed as the date. */
  dateImplied: boolean;
  deadline_date: string | null;
  deadline_time: string | null;
  priority: number;
  /** Text after '#', to be matched against list names by the caller. */
  listQuery: string | null;
  /** Text after '/' ("#list/section" or "/section"), matched against the list's sections. */
  sectionQuery: string | null;
  /** Repeat rule (see lib/repeat); the planned date is then its first day (implied when none was typed). */
  repeat: string | null;
  /** A place: "at" before a capitalised word, or "@" right before one (the description gets it as a location). */
  location: string | null;
  /** A week instead of a day ("this week", "next week"): see lib/horizon. */
  horizon: string | null;
}

const WEEKDAY_WORDS: Record<string, number> = {
  mon: 0, monday: 0, mo: 0, montag: 0,
  tue: 1, tues: 1, tuesday: 1, di: 1, dienstag: 1,
  wed: 2, wednesday: 2, mi: 2, mittwoch: 2,
  thu: 3, thur: 3, thurs: 3, thursday: 3, do: 3, donnerstag: 3,
  fri: 4, friday: 4, fr: 4, freitag: 4,
  sat: 5, saturday: 5, sa: 5, samstag: 5,
  sun: 6, sunday: 6, so: 6, sonntag: 6,
};
/** Two-letter German weekdays collide with words ("do", "so", "mi"): on their own they count only as the last word. */
const SHORT_DE = /^(mo|di|mi|do|fr|sa|so)$/i;

const MONTH_WORDS: Record<string, number> = {
  jan: 1, january: 1, januar: 1, jänner: 1, jaenner: 1, jän: 1,
  feb: 2, february: 2, februar: 2, feber: 2,
  mar: 3, march: 3, mär: 3, märz: 3, maerz: 3,
  apr: 4, april: 4,
  may: 5, mai: 5,
  jun: 6, june: 6, juni: 6,
  jul: 7, july: 7, juli: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, okt: 10, oktober: 10,
  nov: 11, november: 11,
  dec: 12, december: 12, dez: 12, dezember: 12,
};

// p1 is the highest, as in Todoist; ! !! !!! count up.
const PRIORITY_WORDS: Record<string, number> = {
  "1": 3, "2": 2, "3": 1,
  low: 1, niedrig: 1, med: 2, medium: 2, mittel: 2, high: 3, hoch: 3, urgent: 3, dringend: 3,
};

const NEXT_WORDS = new Set(["next", "nächste", "nächsten", "nächster", "nächstes", "naechste", "naechsten", "naechster", "naechstes", "kommende", "kommenden", "kommender", "kommendes"]);
const THIS_WORDS = new Set(["this", "diese", "diesen", "dieser", "dieses"]);
const WEEK_WORDS = new Set(["week", "woche"]);
const MONTH_UNIT = new Set(["month", "monat"]);
const YEAR_UNIT = new Set(["year", "jahr"]);
const WEEKEND_ONE = new Set(["weekend", "wochenende"]);
/** Words before a date that make it the deadline. */
const DEADLINE_WORDS = new Set(["by", "due", "deadline", "fällig", "faellig", "bis"]);
/** Words between the start and end of a span. */
const SPAN_WORDS = new Set(["-", "–", "to", "bis", "until", "till"]);
const AMOUNTS: Record<string, number> = {
  a: 1, an: 1, one: 1, ein: 1, eine: 1, einem: 1, einer: 1, einen: 1,
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  zwei: 2, drei: 3, vier: 4, fünf: 5, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10,
};
const HOUR_UNITS = /^(h|hr|hrs|hour|hours|std|stunde|stunden)$/;
const MINUTE_UNITS = /^(m|min|mins|minute|minutes|minuten)$/;

function validDate(y: number, m: number, d: number): string | null {
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return toKey(dt);
}

/** A day and month without a year: this year's, or next year's once it has passed. */
function nextDayMonth(m: number, d: number, today: string): string | null {
  const y = +today.slice(0, 4);
  const key = validDate(y, m, d);
  if (!key) return m === 2 && d === 29 ? validDate(y + (4 - (y % 4)), 2, 29) : null;
  return key < today ? validDate(y + 1, m, d) : key;
}

/** Resolves a single date word; returns null if the word is not a date. */
export function parseDateWord(word: string, today: string): string | null {
  const w = word.toLowerCase().replace(/[,;]+$/, "");
  if (w === "today" || w === "heute" || w === "tonight") return today;
  if (w === "tomorrow" || w === "morgen" || w === "tmrw") return addDays(today, 1);
  // Short forms that are also names ("Tom") count only in small letters.
  if (word === "tod") return today;
  if (word === "tom" || word === "tmr") return addDays(today, 1);
  if (w === "übermorgen" || w === "uebermorgen") return addDays(today, 2);
  if (w in WEEKDAY_WORDS) {
    // Next occurrence of that weekday, never today.
    const target = addDays(startOfWeek(today), WEEKDAY_WORDS[w]);
    return target > today ? target : addDays(target, 7);
  }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(w);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?$/.exec(w);
  if (m) {
    if (!m[3]) return nextDayMonth(+m[2], +m[1], today);
    return validDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  }
  return null;
}

const lw = (w: string | undefined) => (w ?? "").toLowerCase().replace(/[,;]+$/, "");
const monthOf = (w: string | undefined): number | null => MONTH_WORDS[lw(w).replace(/\.$/, "")] ?? null;
function dayNum(w: string | undefined): number | null {
  const m = /^(\d{1,2})(st|nd|rd|th|\.)?$/.exec(lw(w));
  return m && +m[1] >= 1 && +m[1] <= 31 ? +m[1] : null;
}
function yearNum(w: string | undefined): number | null {
  const m = /^(\d{4})$/.exec(lw(w));
  return m && +m[1] >= 2000 && +m[1] <= 2100 ? +m[1] : null;
}

interface DateHit {
  date: string | null;
  /** A week instead of a day. */
  horizon?: string;
  /** "24.12.-30.12." in one word. */
  end?: string;
  used: number;
}

/**
 * A date phrase at word `k`, and how many words it takes. `prefixed`: a word
 * before it already says a date follows ("on", "am", "^", "by"), so the
 * two-letter German weekdays count anywhere.
 */
function matchDate(ws: string[], k: number, today: string, prefixed = false): DateHit | null {
  const w = lw(ws[k]);
  if (!w) return null;
  const n1 = lw(ws[k + 1]);
  const monday = startOfWeek(today);
  // "on fri", "am Freitag", "on the 15th", "am 15."
  if ((w === "on" || w === "am") && k + 1 < ws.length) {
    if (w === "on" && n1 === "the") {
      if (WEEKEND_ONE.has(lw(ws[k + 2]))) return { ...thisWeekend(today), used: 3 };
      const d = dayNum(ws[k + 2]);
      if (d && /\D$/.test(lw(ws[k + 2])) && !monthOf(ws[k + 3])) return monthDay(d, today, 3);
    }
    const day = dayNum(ws[k + 1]);
    if (w === "am" && day && /\.$/.test(lw(ws[k + 1])) && !monthOf(ws[k + 2]) && !/^\d+\.\d/.test(n1)) return monthDay(day, today, 2);
    const inner = matchDate(ws, k + 1, today, true);
    return inner && { ...inner, used: inner.used + 1 };
  }
  // "in der nächsten Woche", "in dieser Woche"
  if (w === "in" && (n1 === "der" || n1 === "dieser")) {
    const inner = matchDate(ws, n1 === "der" ? k + 2 : k + 1, today, true);
    if (inner?.horizon) return { ...inner, used: inner.used + (n1 === "der" ? 2 : 1) };
    return null;
  }
  if (w === "day" && n1 === "after" && lw(ws[k + 2]) === "tomorrow") return { date: addDays(today, 2), used: 3 };
  if (w === "the" && n1 === "day" && lw(ws[k + 2]) === "after" && lw(ws[k + 3]) === "tomorrow") return { date: addDays(today, 2), used: 4 };
  if (NEXT_WORDS.has(w)) {
    if (n1 in WEEKDAY_WORDS) return { date: addDays(monday, 7 + WEEKDAY_WORDS[n1]), used: 2 };
    if (WEEK_WORDS.has(n1)) return { date: null, horizon: `week:${addDays(monday, 7)}`, used: 2 };
    if (WEEKEND_ONE.has(n1)) return { date: addDays(monday, 12), used: 2 };
    if (MONTH_UNIT.has(n1)) return { date: addMonths(today, 1), used: 2 };
    if (YEAR_UNIT.has(n1)) return { date: `${+today.slice(0, 4) + 1}-01-01`, used: 2 };
    return null;
  }
  if (THIS_WORDS.has(w)) {
    if (n1 in WEEKDAY_WORDS) {
      const d = addDays(monday, WEEKDAY_WORDS[n1]);
      return { date: d >= today ? d : addDays(d, 7), used: 2 };
    }
    if (WEEK_WORDS.has(n1)) return { date: null, horizon: `week:${monday}`, used: 2 };
    if (WEEKEND_ONE.has(n1)) return { ...thisWeekend(today), used: 2 };
    return null;
  }
  // "am Wochenende", "on weekend"
  if (prefixed && WEEKEND_ONE.has(w)) return { ...thisWeekend(today), used: 1 };
  // "end of (the) month / week", "eom", "Monatsende", "Ende des Monats", "Ende der Woche"
  if (w === "end" && n1 === "of") {
    const j = lw(ws[k + 2]) === "the" ? k + 3 : k + 2;
    const u = lw(ws[j]);
    if (MONTH_UNIT.has(u)) return { date: addDays(addMonths(today, 1), -1), used: j + 1 - k };
    if (WEEK_WORDS.has(u)) return { date: endOfWeek(today), used: j + 1 - k };
    return null;
  }
  if (w === "ende" && (n1 === "des" || n1 === "der")) {
    const u = lw(ws[k + 2]);
    if (u === "monats") return { date: addDays(addMonths(today, 1), -1), used: 3 };
    if (u === "woche") return { date: endOfWeek(today), used: 3 };
    return null;
  }
  if (w === "eom" || w === "monatsende") return { date: addDays(addMonths(today, 1), -1), used: 1 };
  if (w === "eow") return { date: endOfWeek(today), used: 1 };
  // "24 dec", "24. Dezember 2027", "24th of december"
  const dn = dayNum(ws[k]);
  if (dn) {
    const of = n1 === "of" ? 1 : 0;
    const m = monthOf(ws[k + 1 + of]);
    if (m) {
      const y = yearNum(ws[k + 2 + of]);
      const date = y ? validDate(y, m, dn) : nextDayMonth(m, dn, today);
      return date ? { date, used: (y ? 3 : 2) + of } : null;
    }
  }
  // "dec 24", "December 24th, 2027" ("Jan" with a capital is a name)
  const mo = monthOf(ws[k]);
  if (mo && ws[k] !== "Jan" && ws[k] !== "Jan.") {
    const d = dayNum(ws[k + 1]);
    if (d && !/^\d+\.$/.test(lw(ws[k + 1]))) {
      const y = yearNum(ws[k + 2]);
      const date = y ? validDate(y, mo, d) : nextDayMonth(mo, d, today);
      return date ? { date, used: y ? 3 : 2 } : null;
    }
  }
  // "24.12.-30.12.", "mon-fri"
  const span = /^([^-–]+)[-–]([^-–]+)$/.exec(w);
  if (span && !/^\d{4}/.test(w)) {
    const a = parseDateWord(span[1], today);
    let b = parseDateWord(span[2], today);
    if (a && b && b < a && span[2] in WEEKDAY_WORDS) b = addDays(b, 7);
    if (a && b && b >= a) return { date: a, end: b, used: 1 };
  }
  // "Mo 14:00": a time after it makes it a day too.
  if (!prefixed && SHORT_DE.test(w) && k !== ws.length - 1 && !matchTime(ws, k + 1)) return null;
  const date = parseDateWord(ws[k], today);
  return date ? { date, used: 1 } : null;
}

/** The next day with that number: this month's, else the next month that has it. */
function monthDay(d: number, today: string, used: number): DateHit | null {
  for (let i = 0; i < 3; i++) {
    const m = addMonths(today, i);
    const key = validDate(+m.slice(0, 4), +m.slice(5, 7), d);
    if (key && key >= today) return { date: key, used };
  }
  return null;
}

/** Saturday of this week (today once it is Sunday). */
function thisWeekend(today: string): { date: string } {
  const sat = addDays(startOfWeek(today), 5);
  return { date: sat >= today ? sat : today };
}

/** Friday of this week (the day itself once it is the weekend). */
function endOfWeek(today: string): string {
  const fri = addDays(startOfWeek(today), 4);
  return fri >= today ? fri : today;
}

interface Clock {
  min: number;
  /** How it was written: "colon" 14:30, "mer" 3pm, "h" 15h, "uhr" 15 Uhr, "word" noon, "bare" 15. */
  kind: "colon" | "mer" | "h" | "uhr" | "word" | "bare";
  /** am / pm was written. */
  mer: "am" | "pm" | null;
  used: number;
}

/** A clock time at word `k`. */
function readClock(ws: string[], k: number): Clock | null {
  const w = lw(ws[k]);
  const next = lw(ws[k + 1]);
  if (!w) return null;
  if (w === "noon" || w === "midday" || w === "mittags") return { min: 720, kind: "word", mer: null, used: 1 };
  const m = /^(\d{1,2})(?:([:.])(\d{2}))?(am|pm|a\.m\.|p\.m\.|h|uhr)?$/.exec(w);
  if (!m) return null;
  let h = +m[1];
  const mm = m[3] ? +m[3] : 0;
  if (mm > 59) return null;
  let suffix = m[4] ?? null;
  let used = 1;
  if (!suffix && /^(am|pm|a\.m\.|p\.m\.|uhr|h)$/.test(next)) {
    suffix = next;
    used = 2;
  }
  // "14.30" is a time only with "Uhr" ("Room 3.12" is not one).
  if (m[2] === "." && suffix !== "uhr") return null;
  if (suffix === "am" || suffix === "a.m." || suffix === "pm" || suffix === "p.m.") {
    if (h < 1 || h > 12) return null;
    const pm = suffix[0] === "p";
    h = (h % 12) + (pm ? 12 : 0);
    return { min: h * 60 + mm, kind: "mer", mer: pm ? "pm" : "am", used };
  }
  if (h > 23) return null;
  const kind = suffix === "uhr" ? "uhr" : suffix === "h" ? "h" : m[2] ? "colon" : "bare";
  return { min: h * 60 + mm, kind, mer: null, used };
}

const clockText = (min: number) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;

interface TimeHit {
  start: number;
  end: number | null;
  used: number;
}

/**
 * A time or time span at word `k`: "14:30", "3pm", "15 Uhr", "at 15", "um 15",
 * "14:00-15:30", "2-4pm", "14 bis 16 Uhr", "from 2 to 4pm", "von 14 bis 16 Uhr".
 */
function matchTime(ws: string[], k: number): TimeHit | null {
  const w = lw(ws[k]);
  let j = k;
  let lead: "at" | "from" | null = null;
  if (w === "at" || w === "um" || w === "gegen") {
    lead = "at";
    j++;
  } else if (w === "from" || w === "von" || w === "ab") {
    lead = "from";
    j++;
  }
  // A span in one word: "14:00-15:30", "2-4pm", "14-16" (+ Uhr).
  const one = /^([^-–]+)[-–]([^-–]+)$/.exec(lw(ws[j]));
  if (one) {
    const rest = ws.slice(j + 1, j + 2);
    const a = readClock([one[1]], 0);
    const b = readClock([one[2], ...rest], 0);
    if (a && b && a.used === 1) {
      const strong = a.kind !== "bare" || b.kind !== "bare" || lead !== null;
      if (strong) return { ...span(a, b), used: j - k + b.used };
    }
  }
  const a = readClock(ws, j);
  if (!a) return null;
  const after = j + a.used;
  // "14:00 - 15:30", "14 bis 16 Uhr", "from 2 to 4pm"
  if (SPAN_WORDS.has(lw(ws[after]))) {
    const b = readClock(ws, after + 1);
    if (b && (b.kind !== "bare" || (lead === "from" && a.kind === "bare")) && (a.kind !== "bare" || b.kind !== "bare" || lead)) {
      return { ...span(a, b), used: after + 1 + b.used - k };
    }
  }
  if (a.kind === "bare") {
    // A bare number is a time only after "at" / "um" (not before a capitalised word: "at 10 Downing Street").
    if (lead !== "at" || /^\p{Lu}/u.test(ws[after] ?? "")) return null;
  }
  if (lead === "from" && a.kind === "bare") return null;
  return { start: a.min, end: null, used: after - k };
}

/** A span's start takes the end's am / pm when it has none of its own ("2-4pm"). */
function span(a: Clock, b: Clock): { start: number; end: number } {
  let start = a.min;
  if (a.kind === "bare" && b.mer === "pm" && start < 720 && start + 720 <= b.min) start += 720;
  return { start, end: b.min };
}

/** "for 2h", "for 90 min", "für 1,5 Stunden": minutes; "for 3 days", "für 2 Wochen": days. */
function matchDuration(ws: string[], k: number): { min: number; days: number; used: number } | null {
  const w = lw(ws[k]);
  if (w !== "for" && w !== "für" && w !== "fuer") return null;
  const r = readAmount(ws, k + 1);
  if (!r) return null;
  if (r.unit === "d" || r.unit === "w") {
    const days = r.unit === "d" ? r.n : r.n * 7;
    return days >= 1 && days <= 366 ? { min: 0, days, used: r.used + 1 } : null;
  }
  const min = r.unit === "h" ? r.n * 60 : r.unit === "m" ? r.n : null;
  return min && min > 0 && min < 1440 ? { min: Math.round(min), days: 0, used: r.used + 1 } : null;
}

/** A number and its unit at word `k`: "2 hours", "2h", "a week", "drei Tagen", "1,5 Stunden". */
function readAmount(ws: string[], k: number): { n: number; unit: "m" | "h" | "d" | "w" | "mo" | "y"; used: number } | null {
  const w = lw(ws[k]);
  let n: number | null = null;
  let unitWord = "";
  let used = 2;
  const glued = /^(\d+(?:[.,]\d+)?)([a-zäö]+)$/.exec(w);
  if (glued) {
    n = parseFloat(glued[1].replace(",", "."));
    unitWord = glued[2];
    used = 1;
  } else if (/^\d+(?:[.,]\d+)?$/.test(w)) {
    n = parseFloat(w.replace(",", "."));
    unitWord = lw(ws[k + 1]);
  } else if (w in AMOUNTS) {
    n = AMOUNTS[w];
    unitWord = lw(ws[k + 1]);
    // "half an hour", "eine halbe Stunde"
  }
  if (w === "half" && lw(ws[k + 1]) === "an" && HOUR_UNITS.test(lw(ws[k + 2]))) return { n: 30, unit: "m", used: 3 };
  if ((w === "eine" || w === "einer") && /^halben?$/.test(lw(ws[k + 1])) && HOUR_UNITS.test(lw(ws[k + 2]))) return { n: 30, unit: "m", used: 3 };
  if (n === null || !unitWord) return null;
  const unit = HOUR_UNITS.test(unitWord)
    ? "h"
    : MINUTE_UNITS.test(unitWord)
      ? "m"
      : /^(d|day|days|tag|tage|tagen)$/.test(unitWord)
        ? "d"
        : /^(w|wk|wks|week|weeks|woche|wochen)$/.test(unitWord)
          ? "w"
          : /^(month|months|monat|monate|monaten)$/.test(unitWord)
            ? "mo"
            : /^(y|year|years|jahr|jahre|jahren)$/.test(unitWord)
              ? "y"
              : null;
  if (!unit) return null;
  // Days and longer come in whole numbers.
  if (unit !== "h" && unit !== "m" && !Number.isInteger(n)) return null;
  return { n, unit, used };
}

export function parseQuick(input: string, today = todayKey(), now = new Date()): QuickParse {
  const out: QuickParse = {
    title: "",
    start_date: null,
    start_time: null,
    end_date: null,
    end_time: null,
    dateImplied: false,
    deadline_date: null,
    deadline_time: null,
    priority: 0,
    listQuery: null,
    sectionQuery: null,
    repeat: null,
    location: null,
    horizon: null,
  };
  const words = input.trim().split(/\s+/).filter(Boolean);
  const keep: { i: number; w: string }[] = [];
  /** What the last token set: a time after it belongs to it, "to" after it opens a span. */
  // (Read through a getter: the helpers below set it too, which type narrowing does not see.)
  let last: "start" | "deadline" | "starttime" | "repeat" | null = null;
  const lastIs = (...kinds: (typeof last)[]) => kinds.includes(last);
  let duration: { min: number; days: number; at: number; used: number } | null = null;

  const caret = (k: number): string[] | null => {
    if (!words[k].startsWith("^") || words[k].length < 2) return null;
    const ws = words.slice();
    ws[k] = ws[k].slice(1);
    return ws;
  };
  /** Whether word `k` starts a token of its own (it ends a place). */
  const isToken = (k: number): boolean => {
    const w = words[k];
    if (/^(!{1,3}|![a-z0-9]+|p[1-3]|#\S+|\^\S+|@\S+|\/\S+)$/i.test(w)) return true;
    if (matchTime(words, k) || matchRepeat(words, k) || matchDuration(words, k)) return true;
    if (lw(w) === "in" && readAmount(words, k + 1)) return true;
    if (DEADLINE_WORDS.has(lw(w)) && matchDate(words, k + 1, today, true)) return true;
    return !!matchDate(words, k, today);
  };
  /** A place from word `k` on: until a token, a comma, or a joining word ("with", "for", …); returns the next word's index. */
  const readPlace = (first: string, k: number): number => {
    const parts: string[] = [];
    // In quotes, the place runs to the closing quote, whatever comes between.
    const quoted = /^["“„']/.test(first);
    let w = quoted ? first.slice(1) : first;
    let j = k;
    for (;;) {
      const closed = quoted && /["”“']$/.test(w);
      const comma = !quoted && /,$/.test(w);
      parts.push(closed || comma ? w.slice(0, -1) : w);
      j++;
      if (closed || comma || j >= words.length) break;
      if (!quoted && (isToken(j) || PLACE_ENDS.has(words[j].toLowerCase()))) break;
      w = words[j];
    }
    const place = parts.join(" ").trim();
    if (place) out.location = place;
    return j;
  };
  const setStart = (d: DateHit) => {
    if (d.horizon) {
      out.horizon = d.horizon;
      out.start_date = null;
    } else {
      out.start_date = d.date;
      out.horizon = null;
    }
    out.dateImplied = false;
    if (d.end) out.end_date = d.end;
    last = d.horizon ? null : "start";
  };
  const setDeadline = (d: DateHit) => {
    // A week as a deadline: its last day.
    out.deadline_date = d.horizon ? addDays(d.horizon.slice(5), 6) : d.date;
    last = "deadline";
  };
  const setTime = (t: TimeHit) => {
    if (lastIs("deadline") && t.end === null) {
      out.deadline_time = clockText(t.start);
      last = null;
      return;
    }
    out.start_time = clockText(t.start);
    out.end_time = t.end === null ? null : clockText(t.end);
    if (!out.start_date && !out.horizon) {
      out.start_date = today;
      out.dateImplied = true;
    }
    last = "starttime";
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const l = lw(word);

    // "at Café Central": a place (a capital letter, so "look at it" stays; "at 14:00" is the time).
    if (l === "at" && i + 1 < words.length && !matchTime(words, i)) {
      if (/^["“„']?\p{Lu}/u.test(words[i + 1]) && !isToken(i + 1)) {
        i = readPlace(words[i + 1], i + 1) - 1;
        last = null;
        continue;
      }
    }
    // "@home", "@Café Central": a place, whatever its case.
    if (word.startsWith("@") && word.length > 1) {
      i = readPlace(word.slice(1), i) - 1;
      last = null;
      continue;
    }

    // p1 p2 p3, !1 !2 !3: high … low. !high !med !low. ! !! !!!: low … high.
    if (/^!{1,3}$/.test(word)) {
      out.priority = word.length;
      continue;
    }
    const pn = /^p([1-3])$/i.exec(word);
    if (pn) {
      out.priority = PRIORITY_WORDS[pn[1]];
      continue;
    }
    if (word.startsWith("!") && word.length > 1) {
      const p = PRIORITY_WORDS[word.slice(1).toLowerCase()];
      if (p !== undefined) {
        out.priority = p;
        continue;
      }
    }
    // #list, #list/section, /section
    if (word.startsWith("#") && word.length > 1) {
      const [list, section] = word.slice(1).split("/", 2);
      if (list) out.listQuery = list;
      if (section) out.sectionQuery = section;
      continue;
    }
    if (/^\/[^/\s]+$/.test(word)) {
      out.sectionQuery = word.slice(1);
      continue;
    }
    // ^ before any date: the deadline.
    const cw = caret(i);
    if (cw) {
      const d = matchDate(cw, i, today, true);
      if (d) {
        setDeadline(d);
        i += d.used - 1;
        continue;
      }
    }
    const rep = matchRepeat(words, i);
    if (rep) {
      out.repeat = formatRule(rep.rule);
      i += rep.used - 1;
      last = "repeat";
      continue;
    }
    // After a repeat: "until 31.12.", "bis Juni 30", "5 times", "10 mal".
    if (lastIs("repeat") || (lastIs("starttime") && out.repeat)) {
      if (l === "until" || l === "bis") {
        const d = matchDate(words, i + 1, today, true);
        if (d?.date) {
          const r = parseRule(out.repeat)!;
          out.repeat = formatRule({ ...r, until: d.date, count: null });
          i += d.used;
          continue;
        }
      }
      if (/^\d{1,3}$/.test(l) && /^(times|x|mal)$/.test(lw(words[i + 1])) && +l > 0) {
        const r = parseRule(out.repeat)!;
        out.repeat = formatRule({ ...r, count: +l, until: null });
        i += 1;
        continue;
      }
    }
    // A span: "fri to sun", "24.12. bis 30.12.", "14:00 - 15:30" (after a date with a time too).
    if (SPAN_WORDS.has(l) && lastIs("start", "starttime")) {
      const d = matchDate(words, i + 1, today, true);
      // A weekday at the end is the first one after the start ("fri to sun" on a Saturday).
      if (d?.date && out.start_date && d.date < out.start_date && d.used === 1 && lw(words[i + 1]) in WEEKDAY_WORDS) {
        d.date = addDays(d.date, 7 * Math.ceil(diffDays(d.date, out.start_date) / 7));
      }
      if (d?.date && out.start_date && d.date >= out.start_date) {
        out.end_date = d.date;
        i += d.used;
        const t = matchTime(words, i + 1);
        if (t && out.start_time) {
          out.end_time = clockText(t.start);
          i += t.used;
        }
        last = null;
        continue;
      }
      const b = lastIs("starttime") ? readClock(words, i + 1) : null;
      if (b && out.start_time) {
        out.end_time = clockText(b.min);
        i += b.used;
        last = null;
        continue;
      }
    }
    // "by fri", "due 24.12.", "fällig am Montag", "bis Freitag": the deadline.
    if (DEADLINE_WORDS.has(l)) {
      let j = i + 1;
      if ((l === "due" && lw(words[j]) === "on") || (l === "bis" && (lw(words[j]) === "zum" || lw(words[j]) === "spätestens"))) j++;
      const d = matchDate(words, j, today, true);
      if (d) {
        setDeadline(d);
        i = j + d.used - 1;
        continue;
      }
    }
    // "in 3 days", "in a week", "in 2 Monaten"; "in 2 hours", "in 30 min" (from now).
    if (l === "in") {
      const r = readAmount(words, i + 1);
      if (r) {
        const a = r;
        if (a.unit === "h" || a.unit === "m") {
          const at = new Date(now.getTime() + a.n * (a.unit === "h" ? 3600000 : 60000));
          out.start_date = toKey(at);
          out.start_time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
          out.dateImplied = false;
          out.horizon = null;
          last = "starttime";
        } else {
          const date =
            a.unit === "d" ? addDays(today, a.n) : a.unit === "w" ? addDays(today, a.n * 7) : a.unit === "mo" ? addMonthsKeep(today, a.n) : addMonthsKeep(today, a.n * 12);
          setStart({ date, used: 0 });
        }
        i += a.used;
        continue;
      }
    }
    const dur = matchDuration(words, i);
    if (dur) {
      duration = { ...dur, at: i };
      i += dur.used - 1;
      continue;
    }
    const time = matchTime(words, i);
    if (time) {
      setTime(time);
      i += time.used - 1;
      continue;
    }
    const date = matchDate(words, i, today);
    if (date) {
      setStart(date);
      i += date.used - 1;
      continue;
    }
    last = null;
    keep.push({ i, w: word });
  }
  // A duration: the end time (or, in days, the end date). Without a time or day to count from it stays in the title.
  if (duration) {
    if (duration.days && out.start_date && !out.dateImplied && !out.end_date) {
      if (duration.days > 1) out.end_date = addDays(out.start_date, duration.days - 1);
    } else if (!duration.days && out.start_time && !out.end_time) {
      const [h, m] = out.start_time.split(":").map(Number);
      const end = h * 60 + m + duration.min;
      out.end_time = clockText(end % 1440);
      if (end >= 1440 && out.start_date && !out.end_date) out.end_date = addDays(out.start_date, 1);
    } else {
      for (let k = 0; k < duration.used; k++) keep.push({ i: duration.at + k, w: words[duration.at + k] });
      keep.sort((a, b) => a.i - b.i);
    }
  }
  out.title = keep.map((x) => x.w).join(" ");
  // An end time before the start runs past midnight.
  if (out.start_time && out.end_time && out.end_time <= out.start_time && out.start_date && !out.end_date) out.end_date = addDays(out.start_date, 1);
  if (!out.start_time) out.end_time = null;
  if (out.end_date && (!out.start_date || out.end_date <= out.start_date)) out.end_date = null;
  if (out.horizon) {
    // A week and a time: the week wins (a time needs a day).
    if (out.dateImplied) {
      out.start_date = null;
      out.start_time = null;
      out.end_time = null;
      out.dateImplied = false;
    }
    if (out.start_date) out.horizon = null;
  }
  if (out.repeat) {
    // The series starts on the typed date, or on the first day its rule allows (in a typed week: from its Monday).
    const rule = parseRule(out.repeat)!;
    const own = rule.days.length || rule.monthDays.length || rule.nth !== null;
    const week = horizonWeek(out.horizon);
    if (week) {
      out.start_date = firstDate(rule, week > today ? week : today);
      out.horizon = null;
      out.dateImplied = false;
    } else if (!out.start_date) {
      out.start_date = firstDate(rule, today);
      out.dateImplied = true;
    } else if (own) out.start_date = firstDate(rule, out.start_date);
  }
  return out;
}

/** n months on, the same day (the month's last when it has fewer). */
function addMonthsKeep(key: string, n: number): string {
  const first = addMonths(key, n);
  const day = +key.slice(8, 10);
  return validDate(+first.slice(0, 4), +first.slice(5, 7), day) ?? addDays(addMonths(key, n + 1), -1);
}

/** Whether the text holds anything besides a title. */
export function hasTokens(p: QuickParse): boolean {
  return !!(
    p.start_date || p.horizon || p.deadline_date || p.priority || p.listQuery || p.sectionQuery || p.repeat || p.location || p.start_time
  );
}

type Named = { id: string; name: string };
type NamedSection = Named & { list_id: string | null; kind?: string | null };

/**
 * What a parse does to a task: `base` is what it starts from (a view's defaults,
 * the day it is added on, the task being edited). A bare time keeps the base's
 * day; a typed day or time keeps the length the base already had (a span dragged
 * in the calendar); a typed day replaces a week, a typed week the day.
 */
export function quickPatch(
  p: QuickParse,
  base: Partial<Task>,
  lists: Named[],
  sections: NamedSection[] = [],
  today = todayKey(),
): Partial<Task> & { title: string } {
  const patch: Partial<Task> & { title: string } = { ...base, title: p.title };
  if (p.horizon) Object.assign(patch, separateWhen({ horizon: p.horizon }));
  if (p.start_date && !(p.dateImplied && base.start_date)) {
    if (base.start_date && base.end_date && !p.end_date && p.start_date !== base.start_date) {
      patch.end_date = addDays(base.end_date, Math.round((Date.parse(p.start_date) - Date.parse(base.start_date)) / 86400000));
    }
    patch.start_date = p.start_date;
  }
  if (p.repeat) {
    patch.repeat = p.repeat;
    if (p.dateImplied && base.start_date) patch.start_date = dateForRule(p.repeat, base.start_date, today);
  }
  if (p.start_time) {
    if (p.end_time) patch.end_time = p.end_time;
    else if (base.start_time && base.end_time && (!base.end_date || base.end_date === base.start_date)) {
      const mins = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
      let len = mins(base.end_time) - mins(base.start_time);
      if (len < 0) len += 1440;
      const end = mins(p.start_time) + len;
      patch.end_time = clockText(end % 1440);
      if (end >= 1440 && patch.start_date) patch.end_date = addDays(patch.start_date, 1);
    } else patch.end_time = null;
    patch.start_time = p.start_time;
  }
  if (p.end_date) patch.end_date = p.end_date;
  if (p.deadline_date) {
    patch.deadline_date = p.deadline_date;
    patch.deadline_time = p.deadline_time;
  }
  if (p.priority) patch.priority = p.priority;
  // A typed place goes into the description as a location.
  if (p.location) patch.notes = withLocation(base.notes, p.location);
  const list = matchList(p.listQuery, lists);
  if (list) {
    patch.list_id = list.id;
    if (base.list_id !== list.id) patch.section_id = null;
  }
  if (p.sectionQuery) {
    const listId = patch.list_id ?? null;
    const section = matchList(
      p.sectionQuery,
      sections.filter((s) => s.list_id === listId && !s.kind),
    );
    if (section) patch.section_id = section.id;
  }
  if (patch.end_date && (!patch.start_date || patch.end_date <= patch.start_date)) patch.end_date = null;
  // A typed day wins over This Week of the view it is added in.
  if (patch.start_date && patch.start_date !== base.start_date) patch.horizon = null;
  return patch;
}

/** Words that end a place and go on with the title: "Lunch at Luigi's with Anna". */
const PLACE_ENDS = new Set(["with", "for", "about", "to", "and", "re", "mit", "für", "wegen", "zum", "zur", "und"]);

// ---------- Repeats ----------

const lower = (w: string | undefined) => (w ?? "").toLowerCase().replace(/[,;]+$/, "");
const UNIT_WORDS: Record<string, Freq> = {
  day: "DAILY", days: "DAILY", tag: "DAILY", tage: "DAILY", tagen: "DAILY",
  week: "WEEKLY", weeks: "WEEKLY", woche: "WEEKLY", wochen: "WEEKLY",
  month: "MONTHLY", months: "MONTHLY", monat: "MONTHLY", monate: "MONTHLY", monaten: "MONTHLY",
  year: "YEARLY", years: "YEARLY", jahr: "YEARLY", jahre: "YEARLY", jahren: "YEARLY",
};
const ADVERBS: Record<string, [Freq, number, number[]?]> = {
  daily: ["DAILY", 1], täglich: ["DAILY", 1], taeglich: ["DAILY", 1],
  weekly: ["WEEKLY", 1], wöchentlich: ["WEEKLY", 1], woechentlich: ["WEEKLY", 1],
  biweekly: ["WEEKLY", 2], fortnightly: ["WEEKLY", 2], zweiwöchentlich: ["WEEKLY", 2],
  monthly: ["MONTHLY", 1], monatlich: ["MONTHLY", 1],
  yearly: ["YEARLY", 1], annually: ["YEARLY", 1], jährlich: ["YEARLY", 1], jaehrlich: ["YEARLY", 1],
  werktags: ["WEEKLY", 1, [0, 1, 2, 3, 4]], weekdays: ["WEEKLY", 1, [0, 1, 2, 3, 4]],
};
/** "other", "second", "3rd", "zweiten": how many; ordinals also name the nth weekday of a month. */
const ORDINALS: Record<string, number> = {
  first: 1, "1st": 1, erste: 1, ersten: 1, erstes: 1,
  other: 2, second: 2, "2nd": 2, zweite: 2, zweiten: 2, zweites: 2, anderen: 2,
  third: 3, "3rd": 3, dritte: 3, dritten: 3, drittes: 3,
  fourth: 4, "4th": 4, vierte: 4, vierten: 4, viertes: 4,
  fifth: 5, "5th": 5, fünfte: 5, fünften: 5, fünftes: 5,
  last: -1, letzte: -1, letzten: -1, letztes: -1,
};
const COUNTS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, zwei: 2, drei: 3, vier: 4, fünf: 5, fuenf: 5, sechs: 6 };
const WORKDAY_WORDS = new Set(["weekday", "weekdays", "workday", "workdays", "werktag", "werktage"]);
const WEEKEND_WORDS = new Set(["weekend", "weekends", "wochenende", "wochenenden"]);
const EVERY = new Set(["every", "jeden", "jede", "jedes", "alle"]);

/** A weekday word, also plural ("mondays", "montags"); two-letter German ones count here (after "every"). */
function weekdayOf(word: string | undefined): number | null {
  const w = lower(word);
  if (w in WEEKDAY_WORDS) return WEEKDAY_WORDS[w];
  if (w.length > 4 && w.endsWith("s") && w.slice(0, -1) in WEEKDAY_WORDS) return WEEKDAY_WORDS[w.slice(0, -1)];
  return null;
}

/** Weekdays from `j` on: "mon wed", "mon, wed and fri", "Montag und Donnerstag". */
function readDays(words: string[], j: number): { days: number[]; next: number } {
  const days: number[] = [];
  let k = j;
  while (k < words.length) {
    const d = weekdayOf(words[k]);
    if (d === null) break;
    if (!days.includes(d)) days.push(d);
    k++;
    const sep = lower(words[k]);
    if ((sep === "and" || sep === "und" || sep === "&") && weekdayOf(words[k + 1]) !== null) k++;
  }
  return { days: days.sort((a, b) => a - b), next: k };
}

/** A repeat phrase starting at word `i`, and how many words it takes. */
export function matchRepeat(words: string[], i: number): { rule: Rule; used: number } | null {
  const w = lower(words[i]);
  const adverb = ADVERBS[w];
  if (adverb) return { rule: { ...newRule(adverb[0], adverb[1]), days: adverb[2] ?? [] }, used: 1 };
  // "montags", "mondays": every week on that day.
  if (w.length > 4 && w.endsWith("s") && weekdayOf(w) !== null && !(w in WEEKDAY_WORDS)) {
    const { days, next } = readDays(words, i);
    return { rule: { ...newRule("WEEKLY"), days }, used: next - i };
  }
  if (!EVERY.has(w)) return null;
  let j = i + 1;
  let interval = 1;
  let nth: number | null = null;
  const n = lower(words[j]);
  // "every 15th", "jeden 15.": a day of the month.
  const dayOfMonth = /^(\d{1,2})(st|nd|rd|th|\.)$/.exec(n);
  if (dayOfMonth && +dayOfMonth[1] >= 1 && +dayOfMonth[1] <= 31 && !(lower(words[j + 1]) in UNIT_WORDS) && weekdayOf(words[j + 1]) === null) {
    return { rule: { ...newRule("MONTHLY"), monthDays: [+dayOfMonth[1]] }, used: 2 };
  }
  if (/^\d{1,3}$/.test(n) && +n >= 1) {
    interval = +n;
    j++;
  } else if (n in COUNTS) {
    interval = COUNTS[n];
    j++;
  } else if (n in ORDINALS || /^\d{1,2}(st|nd|rd|th)$/.test(n)) {
    const o = ORDINALS[n] ?? parseInt(n, 10);
    j++;
    // "every third week": how many. "every other/second Monday" is every two weeks;
    // "every first/third/last Monday" one of the month's.
    if (lower(words[j]) in UNIT_WORDS) {
      if (o < 1) return null;
      interval = o;
    } else if (o === 2) interval = 2;
    else nth = o;
  }
  // "alle" needs its number: "alle 2 Wochen" (on its own it is just "all").
  if (w === "alle" && j === i + 1) return null;
  const unitWord = lower(words[j]);
  if (unitWord in UNIT_WORDS && nth === null) {
    const freq = UNIT_WORDS[unitWord];
    j++;
    // "every 2 weeks on mon, thu"
    if (freq === "WEEKLY" && (lower(words[j]) === "on" || lower(words[j]) === "am")) {
      const { days, next } = readDays(words, j + 1);
      if (days.length) return { rule: { ...newRule(freq, interval), days }, used: next - i };
    }
    return { rule: newRule(freq, interval), used: j - i };
  }
  if (WORKDAY_WORDS.has(unitWord) && interval === 1 && nth === null) return { rule: { ...newRule("WEEKLY"), days: [0, 1, 2, 3, 4] }, used: j + 1 - i };
  if (WEEKEND_WORDS.has(unitWord) && nth === null) return { rule: { ...newRule("WEEKLY", interval), days: [5, 6] }, used: j + 1 - i };
  const { days, next } = readDays(words, j);
  if (!days.length) return null;
  if (nth !== null) return { rule: { ...newRule("MONTHLY"), nth, days: [days[0]] }, used: j + 1 - i };
  return { rule: { ...newRule("WEEKLY", interval), days }, used: next - i };
}

/** Phrases offered while a repeat is being typed, with what each means. */
export interface RepeatSuggestion {
  phrase: string;
  label: string;
}

const EN_PHRASES = [
  "every day", "every weekday", "every week", "every other week", "every month", "every year", "every other day", "every weekend",
  "every monday", "every tuesday", "every wednesday", "every thursday", "every friday", "every saturday", "every sunday",
];
const DE_PHRASES = [
  "jeden Tag", "jeden Werktag", "jede Woche", "jede zweite Woche", "jeden Monat", "jedes Jahr", "jeden zweiten Tag", "jedes Wochenende",
  "jeden Montag", "jeden Dienstag", "jeden Mittwoch", "jeden Donnerstag", "jeden Freitag", "jeden Samstag", "jeden Sonntag",
];

/**
 * Repeat phrases that complete what is typed before the caret: after
 * "every " / "jeden " / "jede " / "jedes ", or "alle 2". `typed` is the part
 * the chosen phrase replaces.
 */
export function repeatSuggestions(before: string, today = todayKey()): { typed: string; items: RepeatSuggestion[] } | null {
  const m = /(?:^|\s)((?:every|jeden|jede|jedes)\s+(?:\S+\s*){0,2}|alle\s+\d+\s*\S*)$/i.exec(before);
  if (!m) return null;
  const typed = m[1];
  const t = typed.toLowerCase().replace(/\s+/g, " ");
  const head = t.split(" ")[0];
  const num = /^(every|alle) (\d+)/.exec(t)?.[2];
  let pool: string[];
  if (head === "every") pool = num ? [`every ${num} days`, `every ${num} weeks`, `every ${num} months`, `every ${num} years`] : EN_PHRASES;
  else if (head === "alle") pool = [`alle ${num} Tage`, `alle ${num} Wochen`, `alle ${num} Monate`, `alle ${num} Jahre`];
  else pool = DE_PHRASES.filter((p) => p.toLowerCase().startsWith(head + " "));
  const items = pool
    .filter((p) => p.toLowerCase().startsWith(t.trimEnd()) && p.toLowerCase() !== t.trimEnd())
    .slice(0, 6)
    .map((phrase) => {
      const r = parseQuick(phrase, today);
      return { phrase, label: describeRepeat(r.repeat, r.start_date) };
    })
    .filter((x) => x.label);
  return items.length ? { typed, items } : null;
}

/** Picks the list whose name best matches the '#query' (prefix first, then substring). */
export function matchList<T extends { id: string; name: string }>(query: string | null, lists: T[]): T | null {
  if (!query) return null;
  const q = query.toLowerCase();
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");
  return (
    lists.find((l) => norm(l.name) === q) ??
    lists.find((l) => norm(l.name).startsWith(q)) ??
    lists.find((l) => norm(l.name).includes(q)) ??
    null
  );
}
