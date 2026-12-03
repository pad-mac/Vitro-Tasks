// Minimal database interface with two drivers:
//  - Tauri: SQLite file in the app data folder (tauri-plugin-sql)
//  - sql.js: in-browser / in-test SQLite, used for `npm run dev` and vitest
// SQL uses $1..$n placeholders, each once and in order, which both accept.

export type Param = string | number | null;

export interface Db {
  exec(sql: string, params?: Param[]): Promise<void>;
  all<T = Record<string, Param>>(sql: string, params?: Param[]): Promise<T[]>;
}

export const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function openTauriDb(): Promise<Db> {
  const { default: Database } = await import("@tauri-apps/plugin-sql");
  const db = await Database.load("sqlite:vitro.db");
  return {
    async exec(sql, params = []) {
      await db.execute(sql, params);
    },
    async all<T>(sql: string, params: Param[] = []) {
      return (await db.select(sql, params)) as T[];
    },
  };
}

interface SqlJsDatabase {
  run(sql: string, params?: Param[]): unknown;
  prepare(sql: string): {
    bind(params?: Param[]): boolean;
    step(): boolean;
    getAsObject(): Record<string, unknown>;
    free(): boolean;
  };
  export(): Uint8Array;
}

/** Wraps a sql.js database. `onChange` fires after every write (for persistence). */
export function wrapSqlJs(raw: SqlJsDatabase, onChange?: () => void): Db {
  return {
    async exec(sql, params = []) {
      raw.run(sql, params);
      onChange?.();
    },
    async all<T>(sql: string, params: Param[] = []) {
      const stmt = raw.prepare(sql);
      const rows: T[] = [];
      try {
        stmt.bind(params);
        while (stmt.step()) rows.push(stmt.getAsObject() as T);
      } finally {
        stmt.free();
      }
      return rows;
    },
  };
}

const LS_KEY = "vitro.db.v1";

/**
 * The browser's copy of the database: IndexedDB (raw bytes, room for far more
 * than localStorage's few megabytes). The first start after 0.23.0 takes the
 * copy over from localStorage, where the web version kept it before.
 */
const IDB_NAME = "vitro";
const IDB_STORE = "files";
const IDB_KEY = "db";

function idb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

function idbGet(db: IDBDatabase): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(IDB_KEY);
    req.onsuccess = () => resolve(req.result instanceof Uint8Array ? req.result : req.result ? new Uint8Array(req.result as ArrayBuffer) : null);
    req.onerror = () => resolve(null);
  });
}

function idbPut(db: IDBDatabase, bytes: Uint8Array): Promise<boolean> {
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(bytes, IDB_KEY);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

function fromLocalStorage(): Uint8Array | null {
  try {
    const saved = localStorage.getItem(LS_KEY);
    return saved ? Uint8Array.from(atob(saved), (c) => c.charCodeAt(0)) : null;
  } catch {
    return null;
  }
}

function toLocalStorage(bytes: Uint8Array) {
  try {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    localStorage.setItem(LS_KEY, btoa(s));
  } catch {
    /* storage full or unavailable: keep working in memory */
  }
}

/** Browser fallback: SQLite in WebAssembly, kept in IndexedDB (localStorage where there is none). */
export async function openBrowserDb(): Promise<Db> {
  const [{ default: initSqlJs }, { default: wasmUrl }, store] = await Promise.all([
    import("sql.js"),
    import("sql.js/dist/sql-wasm.wasm?url"),
    idb(),
  ]);
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  let saved = store ? await idbGet(store) : null;
  const old = saved ? null : fromLocalStorage();
  saved ??= old;
  const raw = (saved ? new SQL.Database(saved) : new SQL.Database()) as unknown as SqlJsDatabase;
  // Taken over from localStorage: in IndexedDB from now on (the old copy goes once this one is written).
  if (old && store && (await idbPut(store, old))) {
    try {
      localStorage.removeItem(LS_KEY);
    } catch {
      /* nothing to clear */
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  const write = () => {
    clearTimeout(timer);
    if (!dirty) return;
    dirty = false;
    const bytes = raw.export();
    if (store) void idbPut(store, bytes).then((ok) => ok || toLocalStorage(bytes));
    else toLocalStorage(bytes);
  };
  // Leaving the app (switching away, locking the phone): written at once, as iOS may end it there.
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && write());
    window.addEventListener("pagehide", write);
  }
  const persist = () => {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(write, 300);
  };
  return wrapSqlJs(raw, persist);
}

export async function openDb(): Promise<Db> {
  return isTauri() ? openTauriDb() : openBrowserDb();
}
