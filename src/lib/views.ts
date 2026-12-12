// Pure view logic: which tasks a view shows, and how they are grouped and sorted.
import { addDays, diffDays, isoWeek, todayKey } from "./dates";
import { dueThisWeek, horizonOverdue, horizonWeek, thisWeek, weeksAway } from "./horizon";
import { occurrences, parseRule } from "./repeat";
import { applyRanks, type Ranks } from "./order";
import type { GroupBy, List, Section, SortBy, Task, ViewMode } from "../shared/schema";

export type SmartId = "all" | "today" | "next7" | "thisweek" | "inbox" | "deadlines" | "completed" | "trash";

export type ViewRef =
  | { kind: "smart"; id: SmartId }
  | { kind: "list"; id: string }
  /** One week's list: the tasks with that week (its Monday) as their horizon. */
  | { kind: "week"; id: string }
  /** One day's overview (opened from the calendar): its timed tasks, then the rest of the day's. */
  | { kind: "day"; id: string }
  | { kind: "calendar" };

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const thisWeekMonday = () => horizonWeek(thisWeek(todayKey()));
const shortDay = (key: string) => `${MONTHS_SHORT[+key.slice(5, 7) - 1]} ${+key.slice(8)}`;

/** A view's name: the list's, the smart view's, or "Week 49" with its days. */
export function viewTitle(view: Exclude<ViewRef, { kind: "calendar" }>, lists: List[]): string {
  if (view.kind === "list") return lists.find((l) => l.id === view.id)?.name ?? "";
  if (view.kind === "week") return view.id === thisWeekMonday() ? "This Week" : `Week ${isoWeek(view.id)} · ${shortDay(view.id)} – ${shortDay(addDays(view.id, 6))}`;
  if (view.kind === "day") {
    const wd = WEEKDAYS_LONG[(new Date(`${view.id}T12:00:00`).getDay() + 6) % 7];
    const today = todayKey();
    const rel = view.id === today ? "Today" : view.id === addDays(today, 1) ? "Tomorrow" : view.id === addDays(today, -1) ? "Yesterday" : wd;
    return `${rel} · ${shortDay(view.id)}${view.id.slice(0, 4) !== today.slice(0, 4) ? ` ${view.id.slice(0, 4)}` : ""}`;
  }
  return SMART_VIEWS.find((v) => v.id === view.id)?.name ?? "";
}

export interface ViewPrefs {
  view_mode: ViewMode;
  group_by: GroupBy;
  sort_by: SortBy;
  /** Today: the day's timed tasks in a compact block of their own on top, by time. */
  timed_top?: boolean;
}

export const SMART_VIEWS: { id: SmartId; name: string }[] = [
  { id: "all", name: "All" },
  { id: "today", name: "Today" },
  { id: "thisweek", name: "This Week" },
  { id: "next7", name: "Next 7 Days" },
  { id: "deadlines", name: "Deadlines" },
  { id: "inbox", name: "Inbox" },
  { id: "completed", name: "Completed" },
  // Hidden by default (Settings → Sidebar shows it, or opens it from there).
  { id: "trash", name: "Trash" },
];

export const SMART_DEFAULTS: Record<SmartId, ViewPrefs> = {
  all: { view_mode: "list", group_by: "list", sort_by: "date" },
  today: { view_mode: "list", group_by: "date", sort_by: "priority" },
  // A board of days (see dayColumns), each day in order of time.
  next7: { view_mode: "kanban", group_by: "date", sort_by: "date" },
  thisweek: { view_mode: "list", group_by: "date", sort_by: "priority" },
  deadlines: { view_mode: "list", group_by: "deadline", sort_by: "deadline" },
  inbox: { view_mode: "list", group_by: "none", sort_by: "manual" },
  completed: { view_mode: "list", group_by: "none", sort_by: "date" },
  trash: { view_mode: "list", group_by: "none", sort_by: "date" },
};

const WEEK_DEFAULTS: ViewPrefs = { view_mode: "list", group_by: "none", sort_by: "priority" };
/** A day's overview is always a list in two parts (timed, then the rest); only its sorting is a setting. */
const DAY_DEFAULTS: ViewPrefs = { view_mode: "list", group_by: "none", sort_by: "priority" };

/** View mode, grouping and sorting for a view: stored on the list, or in settings for smart views. */
export function computePrefs(view: ViewRef, lists: List[], settings: Record<string, string>): ViewPrefs {
  if (view.kind === "list") {
    const l = lists.find((x) => x.id === view.id);
    if (l) return { view_mode: l.view_mode, group_by: l.group_by, sort_by: l.sort_by };
  }
  // Week lists share one setting (default: no grouping, by priority).
  const id = view.kind === "smart" ? view.id : view.kind === "week" || view.kind === "day" ? view.kind : "all";
  const base = id === "week" ? WEEK_DEFAULTS : id === "day" ? DAY_DEFAULTS : SMART_DEFAULTS[id as SmartId];
  try {
    const raw = settings[`view:${id}`];
    return raw ? { ...base, ...(JSON.parse(raw) as Partial<ViewPrefs>) } : base;
  } catch {
    return base;
  }
}


export const PRIORITY_LABELS = ["None", "Low", "Medium", "High"];

export interface Data {
  lists: List[];
  sections: Section[];
  tasks: Task[];
  /** Lists hidden from All, from Today / Next 7 Days, and from the calendar. */
  hidden?: Hidden;
  /** Just completed: still shown (struck through) for a moment. */
  lingering?: Record<string, true>;
}

export type VisibilityKey = "all" | "today" | "calendar";
export type Hidden = Record<VisibilityKey, Set<string>>;
export type ListVisibility = Record<VisibilityKey, boolean>;

export const SHOWN_EVERYWHERE: ListVisibility = { all: true, today: true, calendar: true };

/** Per-list visibility, stored as synced settings `listvis:<listId>`. */
export function listVisibility(settings: Record<string, string>, listId: string): ListVisibility {
  try {
    const raw = settings[`listvis:${listId}`];
    return raw ? { ...SHOWN_EVERYWHERE, ...(JSON.parse(raw) as Partial<ListVisibility>) } : SHOWN_EVERYWHERE;
  } catch {
    return SHOWN_EVERYWHERE;
  }
}

export function hiddenLists(settings: Record<string, string>): Hidden {
  const out: Hidden = { all: new Set(), today: new Set(), calendar: new Set() };
  for (const key of Object.keys(settings)) {
    if (!key.startsWith("listvis:")) continue;
    const id = key.slice(8);
    const v = listVisibility(settings, id);
    for (const k of ["all", "today", "calendar"] as VisibilityKey[]) if (!v[k]) out[k].add(id);
  }
  return out;
}

/** The list itself plus all of its sublists, depth first. */
export function listWithDescendants(lists: List[], id: string): string[] {
  const out = [id];
  for (const child of lists.filter((l) => l.parent_id === id)) out.push(...listWithDescendants(lists, child.id));
  return out;
}

export function childLists(lists: List[], parentId: string | null): List[] {
  return lists.filter((l) => (l.parent_id ?? null) === parentId).sort((a, b) => a.position - b.position);
}

/** The earliest date that matters for a task: its planned date or its deadline. */
function firstDate(t: Task): string | null {
  if (t.start_date && t.deadline_date) return t.start_date < t.deadline_date ? t.start_date : t.deadline_date;
  return t.start_date ?? t.deadline_date;
}

/** Top-level tasks belonging to a view (subtasks hang under their parent). */
/** `wide`: Next 7 Days with everything dated after its seven days too (its board of days goes on as This Month, Next Month, Later). */
export function tasksForView(view: ViewRef, data: Data, showCompleted: boolean, today = todayKey(), wide = false): Task[] {
  const roots = data.tasks.filter((t) => !t.parent_id);
  const shownIn = (key: VisibilityKey) => (t: Task) => !t.list_id || !data.hidden?.[key].has(t.list_id);
  const shown = (t: Task) => showCompleted || t.status === 0 || !!data.lingering?.[t.id];
  if (view.kind === "calendar") return roots.filter((t) => shown(t) && shownIn("calendar")(t));
  if (view.kind === "smart" && view.id === "completed") return roots.filter((t) => t.status !== 0);
  // Deleted tasks are not loaded with the rest: the trash reads them itself (see the store).
  if (view.kind === "smart" && view.id === "trash") return [];
  const open = roots.filter(shown);
  if (view.kind === "list") {
    const ids = new Set(listWithDescendants(data.lists, view.id));
    return open.filter((t) => t.list_id !== null && ids.has(t.list_id));
  }
  if (view.kind === "week") return open.filter((t) => horizonWeek(t.horizon) === view.id && shownIn("today")(t));
  if (view.kind === "day") {
    // What the calendar shows on that day, repeating tasks' later occurrences included.
    const seen = new Set<string>();
    return entriesForDay(withRepeats(open.filter(shownIn("calendar")), view.id, view.id), view.id)
      .map((e) => e.task)
      .filter((t) => !seen.has(t.id) && !!seen.add(t.id));
  }
  switch (view.id) {
    case "all":
      return open.filter(shownIn("all"));
    case "inbox":
      return open.filter((t) => t.list_id === null);
    case "today":
      return open.filter((t) => {
        const d = firstDate(t);
        return d !== null && d <= today && shownIn("today")(t);
      });
    case "next7": {
      const end = wide ? "9999-12-31" : addDays(today, 6);
      return open.filter((t) => {
        const d = firstDate(t);
        return d !== null && d <= end && shownIn("today")(t);
      });
    }
    case "thisweek":
      // Planned for this week, or for a week gone by (shown as overdue).
      return open.filter((t) => dueThisWeek(t, today) && shownIn("today")(t));
    case "deadlines":
      return open.filter((t) => t.deadline_date !== null);
    default:
      return open;
  }
}

export interface Group {
  key: string;
  label: string;
  tasks: Task[];
  /** Fields a task receives when it is dropped into this group (kanban) or added here. */
  patch: Partial<Task>;
  tone?: "overdue";
  /** A list's group: its colour (for the dot before its name). */
  color?: string;
  /** A module in the list (lib/modules): drawn as the module, holds no tasks. */
  module?: Section;
}

/** A task's bucket by its planned date, or by its horizon when it has none. */
export function planBucket(t: Pick<Task, "start_date" | "horizon">, today: string): string {
  if (!t.start_date && horizonWeek(t.horizon)) return horizonOverdue(t.horizon, today) ? "overdue" : (weeksAway(t.horizon, today) ?? 0) > 0 ? "later" : "thisweek";
  return dateBucket(t.start_date, today);
}

export function dateBucket(date: string | null, today: string): string {
  if (!date) return "none";
  if (date < today) return "overdue";
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  if (date <= addDays(today, 6)) return "week";
  return "later";
}

const DATE_BUCKETS: { key: string; label: string; date: (today: string) => string | null; planned?: boolean }[] = [
  { key: "overdue", label: "Overdue", date: (t) => t },
  { key: "today", label: "Today", date: (t) => t },
  { key: "tomorrow", label: "Tomorrow", date: (t) => addDays(t, 1) },
  // Only by planned date: tasks with This Week as their horizon.
  { key: "thisweek", label: "This Week", date: () => null, planned: true },
  { key: "week", label: "Next 7 Days", date: (t) => addDays(t, 2) },
  { key: "later", label: "Later", date: (t) => addDays(t, 7) },
  { key: "none", label: "No Date", date: () => null },
];

/**
 * A task's first date: its planned date or its deadline, whichever comes first
 * (with its time; a day without a time after the timed ones that day).
 */
export function firstWhen(t: Task): string | null {
  const a = t.start_date ? `${t.start_date}T${t.start_time ?? "~"}` : null;
  const b = t.deadline_date ? `${t.deadline_date}T${t.deadline_time ?? "~"}` : null;
  return a && b ? (a < b ? a : b) : (a ?? b);
}

export function compareTasks(sort: SortBy): (a: Task, b: Task) => number {
  const nullsLast = (x: string | null, y: string | null) =>
    x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
  const byPos = (a: Task, b: Task) => a.position - b.position || a.created_at - b.created_at;
  // Undated tasks with a horizon: an earlier week first (last week's, overdue, before this week's), then the rest.
  const byWeek = (a: Task, b: Task) => nullsLast(horizonWeek(a.horizon), horizonWeek(b.horizon));
  return (a, b) => {
    // Completed tasks always come last, newest completion first, whatever the sort (pinned or not).
    const ad = a.status !== 0, bd = b.status !== 0;
    if (ad !== bd) return ad ? 1 : -1;
    if (ad) return (b.completed_at ?? 0) - (a.completed_at ?? 0) || byPos(a, b);
    if (a.pinned !== b.pinned) return b.pinned - a.pinned;
    switch (sort) {
      case "date":
        return nullsLast(a.start_date, b.start_date) || nullsLast(a.start_time, b.start_time) || (!a.start_date && byWeek(a, b)) || byPos(a, b);
      case "deadline":
        return nullsLast(a.deadline_date, b.deadline_date) || nullsLast(a.deadline_time, b.deadline_time) || byPos(a, b);
      case "datedeadline":
        return nullsLast(firstWhen(a), firstWhen(b)) || (!firstWhen(a) && byWeek(a, b)) || byPos(a, b);
      case "priority":
        return b.priority - a.priority || nullsLast(a.start_date, b.start_date) || (!a.start_date && byWeek(a, b)) || byPos(a, b);
      case "title":
        return a.title.localeCompare(b.title) || byPos(a, b);
      case "created":
        return b.created_at - a.created_at;
      default:
        return byPos(a, b);
    }
  };
}

/**
 * Groups a view's tasks. Structural groupings (section, priority, list) keep
 * empty groups so kanban columns stay put; date groupings drop empty buckets
 * except the ones you would want to drop a card into.
 */
export function groupTasks(
  tasks: Task[],
  /** With `view_mode` "kanban", Next 7 Days keeps its later columns even when empty (to drop a card into). */
  prefs: Pick<ViewPrefs, "group_by" | "sort_by"> & { view_mode?: ViewMode },
  view: ViewRef,
  data: Data,
  today = todayKey(),
  /** A custom order dragged into place (not used with the "Custom" sort, which uses positions). */
  ranks?: Ranks,
): Group[] {
  const cmp = compareTasks(prefs.sort_by);
  const custom = ranks && prefs.sort_by !== "manual" ? ranks : null;
  const make = (key: string, label: string, patch: Partial<Task>, pick: (t: Task) => boolean, tone?: "overdue"): Group => {
    const sorted = tasks.filter(pick).sort(cmp);
    return { key, label, patch, tone, tasks: custom ? applyRanks(sorted, custom) : sorted };
  };
  if (view.kind === "day") {
    // What is due that day first (by its time; without one, after), then the day's timed tasks by time, then the rest.
    const D = view.id;
    const due = (t: Task) => t.deadline_date === D;
    const at = (t: Task) => (t.start_date === D && !(t.end_date && t.end_date > t.start_date) ? t.start_time : null);
    const order = (key: (t: Task) => string | null) => (a: Task, b: Task) => {
      if (a.status !== b.status) return a.status - b.status;
      const x = key(a) ?? "~";
      const y = key(b) ?? "~";
      return x < y ? -1 : x > y ? 1 : a.position - b.position;
    };
    const deadlines = make("deadlines", "Deadlines", { deadline_date: D }, due);
    deadlines.tasks = tasks.filter(due).sort(order((t) => t.deadline_time));
    const timed = make("timed", "Scheduled", { start_date: D }, (t) => !due(t) && !!at(t));
    timed.tasks = tasks.filter((t) => !due(t) && !!at(t)).sort(order(at));
    const rest = make("allday", "All Day", { start_date: D, start_time: null, end_time: null }, (t) => !due(t) && !at(t));
    return [deadlines, timed, rest].filter((g) => g.tasks.length || g.key !== "deadlines");
  }
  const groups = groupsOf();
  // A list's modules: in their place among its sections, or (grouped otherwise) above its groups.
  if (view.kind !== "list" || prefs.group_by === "section") return groups;
  const modules = data.sections.filter((s) => s.list_id === view.id && s.kind).sort((a, b) => a.position - b.position);
  return modules.length ? [...modules.map((m) => moduleGroup(m)), ...groups] : groups;

  function groupsOf(): Group[] {
  let groupBy = prefs.group_by;
  if (view.kind === "smart" && view.id === "next7" && groupBy === "date") return dayColumns(make, today, prefs.view_mode === "kanban");
  // Sections only exist inside one concrete list.
  if (groupBy === "section" && view.kind !== "list") groupBy = "none";

  switch (groupBy) {
    case "section": {
      const listId = (view as { id: string }).id;
      const sections = data.sections.filter((s) => s.list_id === listId).sort((a, b) => a.position - b.position);
      // A module is no place for a task: one in it (from elsewhere) shows under No Section.
      const known = new Set(sections.filter((s) => !s.kind).map((s) => s.id));
      // Beside modules alone, the list's tasks are just its tasks.
      const rest = known.size || !sections.length ? "No Section" : "Tasks";
      const groups = [
        make("nosection", rest, { section_id: null, list_id: listId }, (t) => !t.section_id || !known.has(t.section_id)),
        ...sections.map((s) => (s.kind ? moduleGroup(s) : make(s.id, s.name, { section_id: s.id, list_id: listId }, (t) => t.section_id === s.id))),
      ];
      // Hide the catch-all when sections exist and nothing is in it (a board keeps it beside modules alone: a column to add tasks to).
      const hide = known.size > 0 || (sections.length > 0 && prefs.view_mode !== "kanban");
      return hide && !groups[0].tasks.length ? groups.slice(1) : groups;
    }
    case "priority":
      return [3, 2, 1, 0].map((p) => make(`p${p}`, PRIORITY_LABELS[p], { priority: p }, (t) => t.priority === p));
    case "list": {
      const groups = [
        { ...make("inbox", "Inbox", { list_id: null, section_id: null }, (t) => t.list_id === null), color: "var(--faint)" },
        ...orderedLists(data.lists).map((l) => ({
          ...make(l.id, l.name, { list_id: l.id, section_id: null }, (t) => t.list_id === l.id),
          color: l.color,
        })),
      ];
      return groups.filter((g) => g.tasks.length);
    }
    case "date":
    case "deadline": {
      const field = groupBy === "date" ? "start_date" : "deadline_date";
      const bucket = (t: Task) => (groupBy === "date" ? planBucket(t, today) : dateBucket(t.deadline_date, today));
      const groups = DATE_BUCKETS.filter((b) => !b.planned || groupBy === "date").map((b) =>
        make(
          b.key,
          b.key === "none" ? (groupBy === "date" ? "No Date" : "No Deadline") : b.label,
          b.key === "overdue" ? {} : b.key === "thisweek" ? { horizon: thisWeek(today) } : groupBy === "date" ? { start_date: b.date(today), horizon: null } : ({ [field]: b.date(today) } as Partial<Task>),
          (t) => bucket(t) === b.key,
          b.key === "overdue" ? "overdue" : undefined,
        ),
      );
      // Empty groups stay only where a task could land in this view (as drop targets):
      // Today can only hold today's tasks, Next 7 Days nothing undated.
      const keepEmpty =
        view.kind === "smart" && view.id === "today"
          ? ["today"]
          : view.kind === "smart" && view.id === "thisweek"
            ? ["thisweek"]
          : view.kind === "smart" && view.id === "next7"
            ? ["today", "tomorrow"]
            : ["today", "tomorrow", "none"];
      return groups.filter((g) => g.tasks.length || keepEmpty.includes(g.key));
    }
    default:
      // Ungrouped: a task dropped in from elsewhere takes on what the view stands for (Today: today).
      return [make("all", "", defaultsForView(view, today), () => true)];
  }
  }
}

/** A module as a group of its list's view: no tasks, and nothing a task could be dropped into. */
function moduleGroup(m: Section): Group {
  return { key: m.id, label: m.name, tasks: [], patch: {}, module: m };
}

/**
 * Next 7 Days by date: Overdue, then each of the seven days on its own (Today,
 * Tomorrow, then by weekday), then This Month, Next Month and Later. A task
 * goes by its planned date, else its deadline. The days stay when empty (to
 * drop into); so do the later columns on a board.
 */
function dayColumns(make: (key: string, label: string, patch: Partial<Task>, pick: (t: Task) => boolean, tone?: "overdue") => Group, today: string, board: boolean): Group[] {
  const when = (t: Task) => t.start_date ?? t.deadline_date;
  const [y, m] = today.split("-").map(Number);
  const monthStart = (k: number) => {
    const mm = m - 1 + k;
    return `${y + Math.floor(mm / 12)}-${String((mm % 12) + 1).padStart(2, "0")}-01`;
  };
  const afterWeek = addDays(today, 7);
  const next = monthStart(1);
  const afterNext = monthStart(2);
  const groups: Group[] = [make("overdue", "Overdue", {}, (t) => when(t)! < today, "overdue")];
  for (let i = 0; i < 7; i++) {
    const d = addDays(today, i);
    const label = i === 0 ? "Today" : i === 1 ? "Tomorrow" : `${WEEKDAYS_LONG[(new Date(`${d}T12:00:00`).getDay() + 6) % 7]}, ${shortDay(d)}`;
    groups.push(make(i === 0 ? "today" : i === 1 ? "tomorrow" : `day:${d}`, label, { start_date: d, horizon: null }, (t) => when(t) === d));
  }
  const later = (from: string) => (afterWeek > from ? afterWeek : from);
  if (afterWeek < next) groups.push(make("month", "This Month", { start_date: afterWeek, horizon: null }, (t) => when(t)! >= afterWeek && when(t)! < next));
  groups.push(make("nextmonth", "Next Month", { start_date: later(next), horizon: null }, (t) => when(t)! >= later(next) && when(t)! < afterNext));
  groups.push(make("later", "Later", { start_date: later(afterNext), horizon: null }, (t) => when(t)! >= later(afterNext)));
  return groups.filter((g) => g.tasks.length || g.key.startsWith("day:") || g.key === "today" || g.key === "tomorrow" || (board && g.key !== "overdue"));
}

export interface Subgroup {
  key: string;
  label: string;
  tasks: Task[];
  tone?: "overdue" | "pinned";
}

/**
 * Splits one board lane into sub-groups that follow the sort order, the way
 * TickTick does: sorted by date gives Overdue / Today / ... / No Date, sorted
 * by priority gives High / Medium / Low / None. Pinned tasks always come first.
 */
export function subgroupTasks(tasks: Task[], sort: SortBy, today = todayKey()): Subgroup[] {
  const out: Subgroup[] = [];
  const pinned = tasks.filter((t) => t.pinned && t.status === 0);
  const rest = tasks.filter((t) => !t.pinned || t.status !== 0);
  if (pinned.length) out.push({ key: "pinned", label: "Pinned", tasks: pinned, tone: "pinned" });
  if (sort === "date" || sort === "deadline" || sort === "datedeadline") {
    const day = (t: Task) => (sort === "date" ? t.start_date : sort === "deadline" ? t.deadline_date : (firstWhen(t)?.slice(0, 10) ?? null));
    const bucket = (t: Task) => (sort === "deadline" ? dateBucket(day(t), today) : !day(t) ? planBucket(t, today) : dateBucket(day(t), today));
    for (const b of DATE_BUCKETS) {
      const inBucket = rest.filter((t) => bucket(t) === b.key);
      if (!inBucket.length) continue;
      const label = b.key === "none" ? (sort === "deadline" ? "No Deadline" : "No Date") : b.label;
      out.push({ key: b.key, label, tasks: inBucket, tone: b.key === "overdue" ? "overdue" : undefined });
    }
  } else if (sort === "priority") {
    for (const p of [3, 2, 1, 0]) {
      const inPrio = rest.filter((t) => t.priority === p);
      if (inPrio.length) out.push({ key: `p${p}`, label: PRIORITY_LABELS[p], tasks: inPrio });
    }
  } else if (rest.length) {
    out.push({ key: "all", label: out.length ? "Others" : "", tasks: rest });
  }
  return out;
}

/** Lists flattened in sidebar order (parents before their sublists). */
export function orderedLists(lists: List[], parentId: string | null = null, depth = 0): (List & { depth: number })[] {
  const out: (List & { depth: number })[] = [];
  for (const l of childLists(lists, parentId)) {
    out.push({ ...l, depth });
    out.push(...orderedLists(lists, l.id, depth + 1));
  }
  return out;
}

export function subtasksOf(tasks: Task[], parentId: string): Task[] {
  return tasks.filter((t) => t.parent_id === parentId).sort((a, b) => a.position - b.position || a.created_at - b.created_at);
}

/** Open-task counters for the sidebar. */
export function countOpen(view: ViewRef, data: Data, today = todayKey()): number {
  return tasksForView(view, data, false, today).length;
}

/** Default fields for a task created inside a view. */
export function defaultsForView(view: ViewRef, today = todayKey()): Partial<Task> {
  if (view.kind === "list") return { list_id: view.id };
  if (view.kind === "week") return { horizon: `week:${view.id}` };
  if (view.kind === "day") return { start_date: view.id };
  if (view.kind === "smart") {
    if (view.id === "today") return { start_date: today };
    if (view.id === "next7") return { start_date: today };
    if (view.id === "thisweek") return { horizon: thisWeek(today) };
    if (view.id === "deadlines") return { deadline_date: today };
  }
  return {};
}

/**
 * The calendar's tasks plus the later occurrences of open repeating tasks
 * from `from` to `to`, as entries with ids "<id>~<date>" and `ghostOf` set to
 * the real task. Only the calendar shows these; every other view shows a
 * repeating task once, on its current date.
 */
export function withRepeats(tasks: Task[], from: string, to: string): Task[] {
  let out: Task[] | null = null;
  for (const t of tasks) {
    if (!t.repeat || t.status !== 0 || t.parent_id || t.ghostOf) continue;
    const base = t.start_date ?? t.deadline_date;
    const rule = base ? parseRule(t.repeat) : null;
    if (!rule || !base) continue;
    // A span that starts before `from` can still reach into it.
    const span = t.start_date && t.end_date && t.end_date > t.start_date ? diffDays(t.start_date, t.end_date) : 0;
    for (const d of occurrences(rule, base, span ? addDays(from, -span) : from, to, 62)) {
      if (d === base) continue;
      const delta = diffDays(base, d);
      const shift = (x: string | null) => (x ? addDays(x, delta) : null);
      (out ??= tasks.slice()).push({
        ...t,
        id: `${t.id}~${d}`,
        ghostOf: t.id,
        start_date: shift(t.start_date),
        end_date: shift(t.end_date),
        deadline_date: shift(t.deadline_date),
      });
    }
  }
  return out ?? tasks;
}

/** Tasks that fall on a calendar day, as planned work or as a deadline. */
export interface DayEntry {
  task: Task;
  kind: "planned" | "deadline";
}

export function entriesForDay(tasks: Task[], day: string): DayEntry[] {
  const out: DayEntry[] = [];
  for (const t of tasks) {
    if (t.start_date) {
      const end = t.end_date && t.end_date >= t.start_date ? t.end_date : t.start_date;
      if (day >= t.start_date && day <= end) out.push({ task: t, kind: "planned" });
    }
    if (t.deadline_date === day) out.push({ task: t, kind: "deadline" });
  }
  // Multi-day spans first and in a stable order, so their bars line up from one day to the next;
  // then deadlines; then entries without a time; then timed ones by time. Ties by the tasks' position.
  // (Each rank is a number: a check that answered null for one task and false for another made the
  // sort inconsistent, and the day came out in storage order.)
  const rank = (e: DayEntry) => (e.kind === "deadline" ? 1 : e.task.end_date && e.task.start_date && e.task.end_date > e.task.start_date ? 0 : e.task.start_time ? 3 : 2);
  const timeOf = (e: DayEntry) => (e.kind === "planned" ? e.task.start_time : e.task.deadline_time) ?? "";
  return out.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return a.task.start_date! < b.task.start_date! ? -1 : a.task.start_date! > b.task.start_date! ? 1 : a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
    const ta = timeOf(a);
    const tb = timeOf(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.task.position - b.task.position;
  });
}
