// Single source of truth for the data model.
// The desktop app (SQLite) and the sync server (Postgres) both generate their
// tables from this file, so a future mobile client only has to follow it too.

export type ColType = "text" | "int" | "real";

export interface Col {
  name: string;
  type: ColType;
  /** SQL literal used as default, e.g. "0" or "''". Omit for nullable columns. */
  def?: string;
}

export interface Entity {
  name: EntityName;
  cols: Col[];
}

export type EntityName = "lists" | "sections" | "tasks" | "settings" | "duties";

/** Columns every synced row carries. */
export const SYNC_COLS: Col[] = [
  { name: "updated_at", type: "int", def: "0" },
  { name: "deleted", type: "int", def: "0" },
];

export const ENTITIES: Entity[] = [
  {
    name: "lists",
    cols: [
      { name: "name", type: "text", def: "''" },
      { name: "color", type: "text", def: "''" },
      // A list with a parent is a sublist; nesting depth is not limited.
      { name: "parent_id", type: "text" },
      { name: "position", type: "real", def: "0" },
      { name: "view_mode", type: "text", def: "'list'" },
      { name: "group_by", type: "text", def: "'section'" },
      { name: "sort_by", type: "text", def: "'manual'" },
      { name: "collapsed", type: "int", def: "0" },
    ],
  },
  {
    name: "sections",
    cols: [
      { name: "list_id", type: "text", def: "''" },
      { name: "name", type: "text", def: "''" },
      { name: "position", type: "real", def: "0" },
      // '' a section; otherwise a module in the section's place: "rotation" (jobs done in turns),
      // "description" (a text written in place); see lib/modules.
      { name: "kind", type: "text", def: "''" },
      // A module's own settings as JSON (a rotation: its members).
      { name: "config", type: "text", def: "''" },
    ],
  },
  {
    name: "tasks",
    cols: [
      // null list_id = Inbox
      { name: "list_id", type: "text" },
      { name: "section_id", type: "text" },
      { name: "parent_id", type: "text" },
      { name: "title", type: "text", def: "''" },
      { name: "notes", type: "text", def: "''" },
      // 0 none, 1 low, 2 medium, 3 high
      { name: "priority", type: "int", def: "0" },
      // 0 open, 1 done
      { name: "status", type: "int", def: "0" },
      // Planned date: when you intend to work on it. Dates are floating local
      // values (YYYY-MM-DD / HH:mm) so they mean the same on every device.
      { name: "start_date", type: "text" },
      { name: "start_time", type: "text" },
      { name: "end_date", type: "text" },
      { name: "end_time", type: "text" },
      // Hard deadline: when it must be done. Independent of the planned date.
      { name: "deadline_date", type: "text" },
      { name: "deadline_time", type: "text" },
      { name: "completed_at", type: "int" },
      { name: "position", type: "real", def: "0" },
      { name: "pinned", type: "int", def: "0" },
      { name: "created_at", type: "int", def: "0" },
      // Repeat rule in iCalendar RRULE form ("FREQ=WEEKLY;INTERVAL=1"); null: once.
      { name: "repeat", type: "text" },
      // A horizon instead of a planned date: "week:<that week's Monday>" (This Week). Null with a date.
      { name: "horizon", type: "text" },
    ],
  },
  {
    // Synced key/value settings (id is the key), e.g. view preferences.
    name: "settings",
    cols: [{ name: "value", type: "text", def: "''" }],
  },
  {
    // The jobs of a rotation module: due every so often, done by its members in turns.
    name: "duties",
    cols: [
      { name: "module_id", type: "text", def: "''" },
      { name: "title", type: "text", def: "''" },
      { name: "position", type: "real", def: "0" },
      { name: "every", type: "int", def: "7" },
      // "day" | "week" | "month"
      { name: "unit", type: "text", def: "'day'" },
      // The member whose turn it is (by name, as in the module's members).
      { name: "turn", type: "text", def: "''" },
      // When it is due next (YYYY-MM-DD); null: not planned yet.
      { name: "due", type: "text" },
      { name: "last_done", type: "text" },
      { name: "last_by", type: "text" },
      // What the last "done" replaced (JSON), so it can be taken back on any device.
      { name: "undo", type: "text" },
    ],
  },
];

export const ENTITY_NAMES = ENTITIES.map((e) => e.name);

export function entity(name: EntityName): Entity {
  const e = ENTITIES.find((x) => x.name === name);
  if (!e) throw new Error(`unknown entity ${name}`);
  return e;
}

/** Column names of a synced row, in a stable order (id first). */
export function colNames(name: EntityName): string[] {
  return ["id", ...entity(name).cols.map((c) => c.name), ...SYNC_COLS.map((c) => c.name)];
}

/** Fills columns that are missing or null with their schema default. */
export function withDefaults(name: EntityName, row: Row): Row {
  const out: Row = { ...row };
  for (const c of [...entity(name).cols, ...SYNC_COLS]) {
    if (c.def !== undefined && (out[c.name] === undefined || out[c.name] === null)) {
      out[c.name] = c.type === "text" ? c.def.slice(1, -1) : Number(c.def);
    }
  }
  return out;
}

/** A synced row's whole-number columns (timestamps, flags, status, priority). */
export function intCols(name: EntityName): string[] {
  return [...entity(name).cols, ...SYNC_COLS].filter((c) => c.type === "int").map((c) => c.name);
}

/**
 * The row with its whole-number columns rounded: an iPhone widget (0.15.0)
 * made times with fractions of a millisecond, which a BIGINT column refuses.
 * Anything that is not a finite number is left as it is.
 */
export function roundInts(name: EntityName, row: Row): Row {
  let out = row;
  for (const c of intCols(name)) {
    const v = row[c];
    if (typeof v === "number" && Number.isFinite(v) && !Number.isInteger(v)) {
      if (out === row) out = { ...row };
      out[c] = Math.round(v);
    }
  }
  return out;
}

const SQLITE_TYPES: Record<ColType, string> = { text: "TEXT", int: "INTEGER", real: "REAL" };
const PG_TYPES: Record<ColType, string> = { text: "TEXT", int: "BIGINT", real: "DOUBLE PRECISION" };

function colDdl(c: Col, types: Record<ColType, string>): string {
  return `${c.name} ${types[c.type]}${c.def !== undefined ? ` NOT NULL DEFAULT ${c.def}` : ""}`;
}

/**
 * Columns only the local database has: `dirty` (changed since the last upload)
 * and `origin` (which sync server the row lives on). Servers never see them.
 */
export const LOCAL_COLS: Col[] = [
  { name: "dirty", type: "int", def: "0" },
  { name: "origin", type: "text", def: "''" },
];

/** Statements that create or upgrade the local SQLite schema. */
export function sqliteDdl(): string[] {
  const out: string[] = [];
  for (const e of ENTITIES) {
    const cols = [...e.cols, ...SYNC_COLS, ...LOCAL_COLS];
    out.push(
      `CREATE TABLE IF NOT EXISTS ${e.name} (id TEXT PRIMARY KEY, ${cols
        .map((c) => colDdl(c, SQLITE_TYPES))
        .join(", ")})`,
    );
  }
  out.push("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '')");
  out.push("CREATE INDEX IF NOT EXISTS tasks_list ON tasks (list_id)");
  return out;
}

/**
 * Statements that create the Postgres schema on the sync server. Without a
 * schema name: the tables from before accounts (the public schema, the main
 * space); with one: a space's own tables (one sequence, public.vitro_seq, numbers them all).
 */
export function postgresDdl(schema?: string): string[] {
  const out: string[] = ["CREATE SEQUENCE IF NOT EXISTS public.vitro_seq"];
  const q = schema && schema !== "public" ? `${schema}.` : "";
  if (q) out.push(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  for (const e of ENTITIES) {
    const cols = [...e.cols, ...SYNC_COLS];
    out.push(
      `CREATE TABLE IF NOT EXISTS ${q}${e.name} (id TEXT PRIMARY KEY, ${cols
        .map((c) => colDdl(c, PG_TYPES))
        .join(", ")}, seq BIGINT NOT NULL DEFAULT 0)`,
    );
    // Later versions add columns here without a migration framework.
    for (const c of cols) out.push(`ALTER TABLE ${q}${e.name} ADD COLUMN IF NOT EXISTS ${colDdl(c, PG_TYPES)}`);
    // Fields this server has no column for (from a newer app): kept as they are, so they sync anyway.
    out.push(`ALTER TABLE ${q}${e.name} ADD COLUMN IF NOT EXISTS extra JSONB NOT NULL DEFAULT '{}'`);
    out.push(`CREATE INDEX IF NOT EXISTS ${e.name}_seq ON ${q}${e.name} (seq)`);
  }
  return out;
}

// ---------- Row types ----------

export interface SyncMeta {
  id: string;
  updated_at: number;
  deleted: number;
  /**
   * Local only (never sent): the sync server the row lives on, by its id in
   * the app's server list; '' while no server is set up.
   */
  origin?: string;
}

export type ViewMode = "list" | "kanban" | "timeline";
export type GroupBy = "section" | "date" | "deadline" | "priority" | "list" | "none";
/** `datedeadline`: by whichever comes first of the planned date and the deadline (both count the same). */
export type SortBy = "manual" | "date" | "deadline" | "datedeadline" | "priority" | "title" | "created";

export interface List extends SyncMeta {
  name: string;
  color: string;
  parent_id: string | null;
  position: number;
  view_mode: ViewMode;
  group_by: GroupBy;
  sort_by: SortBy;
  collapsed: number;
}

export interface Section extends SyncMeta {
  list_id: string;
  name: string;
  position: number;
  /** '' (or missing, from an older app or server): a section; "rotation" or "description": a module (lib/modules). */
  kind?: SectionKind;
  /** A module's settings (JSON). */
  config?: string;
}

export interface Task extends SyncMeta {
  list_id: string | null;
  section_id: string | null;
  parent_id: string | null;
  title: string;
  notes: string;
  priority: number;
  status: number;
  start_date: string | null;
  start_time: string | null;
  end_date: string | null;
  end_time: string | null;
  deadline_date: string | null;
  deadline_time: string | null;
  completed_at: number | null;
  position: number;
  pinned: number;
  created_at: number;
  /** Repeat rule (see lib/repeat); null for a task that happens once. */
  repeat: string | null;
  /** A horizon instead of a planned date ("week:YYYY-MM-DD", that week's Monday); null or missing: none. */
  horizon?: string | null;
  /** Never stored: set on the calendar's projected later occurrences of a repeating task, to the real task's id. */
  ghostOf?: string;
}

export interface Setting extends SyncMeta {
  value: string;
}

/** A section, or a module in a section's place (`kind`). */
export type SectionKind = "" | "rotation" | "description";

export type DutyUnit = "day" | "week" | "month";

export interface Duty extends SyncMeta {
  module_id: string;
  title: string;
  position: number;
  every: number;
  unit: DutyUnit;
  turn: string;
  due: string | null;
  last_done: string | null;
  last_by: string | null;
  undo: string | null;
}

export type Row = Record<string, string | number | null>;
export type ChangeSet = Partial<Record<EntityName, Row[]>>;

export interface SyncRequest {
  since: number;
  changes: ChangeSet;
}

export interface SyncResponse {
  cursor: number;
  changes: ChangeSet;
  /** From protocol 2 on: what the server can do, and (from 0.14.1) its version. Older servers send nothing here. */
  server?: { protocol: number; version?: string; accounts?: boolean };
}

/**
 * Sync protocol of this version. 2: the server keeps fields it has no column
 * for and returns them, and a field missing from a row leaves the stored
 * value as it is (both ways), so new fields sync without updating the server
 * and an older app does not clear what a newer one set. 3: accounts and
 * spaces, and the duties of rotation modules (an older server would drop them:
 * they are only sent to a server that said it is 3 or newer).
 */
export const SYNC_PROTOCOL = 3;

/** Entities a server only keeps from this protocol on (sent only to such a server). */
export const ENTITY_SINCE: Partial<Record<EntityName, number>> = { duties: 3 };
