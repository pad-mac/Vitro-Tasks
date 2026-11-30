// In-app keyboard shortcuts. All of them can be changed in Settings.

export type ActionId =
  | "switchLayer"
  | "goTasks"
  | "goCalendar"
  | "addTask"
  | "calWeek"
  | "calMonth"
  | "calToday"
  | "toggleSidebar"
  | "toggleEditMode"
  | "deleteTask"
  | "nextTask"
  | "prevTask"
  | "duplicateTask";

/** Actions on the selected task: they also work while its popup is open. */
export const TASK_ACTIONS: ActionId[] = ["deleteTask", "nextTask", "prevTask", "duplicateTask"];

export const ACTIONS: { id: ActionId; label: string; def: string }[] = [
  { id: "switchLayer", label: "Switch between Tasks and Calendar", def: "Ctrl+Tab" },
  { id: "goTasks", label: "Go to Tasks", def: "1" },
  { id: "goCalendar", label: "Go to Calendar", def: "2" },
  { id: "addTask", label: "Add task (where the add bar is shown)", def: "A" },
  { id: "calWeek", label: "Calendar: week view", def: "W" },
  { id: "calMonth", label: "Calendar: month (or multi-week, if used last)", def: "M" },
  { id: "calToday", label: "Calendar: jump to today", def: "T" },
  { id: "toggleSidebar", label: "Show or hide the list sidebar", def: "S" },
  { id: "toggleEditMode", label: "Switch popup / side pane editing", def: "E" },
  { id: "deleteTask", label: "Delete the selected task", def: "Delete" },
  { id: "nextTask", label: "Select the next task", def: "ArrowDown" },
  { id: "prevTask", label: "Select the previous task", def: "ArrowUp" },
  { id: "duplicateTask", label: "Duplicate the selected task", def: "Ctrl+D" },
];

export type Shortcuts = Record<ActionId, string>;

export const DEFAULT_SHORTCUTS = Object.fromEntries(ACTIONS.map((a) => [a.id, a.def])) as Shortcuts;

const MODS = ["Control", "Alt", "Shift", "Meta", "AltGraph", "CapsLock", "Dead"];

/** "Ctrl+Shift+K" style name of a key press, or null for a lone modifier. */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (MODS.includes(e.key)) return null;
  let key: string;
  if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^Numpad\d$/.test(e.code)) key = e.code.slice(6);
  else if (e.key === " ") key = "Space";
  else if (e.key.length === 1) key = e.key.toUpperCase();
  else key = e.key;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  // Shift only counts for keys whose name does not already carry it.
  if (e.shiftKey && (key.length > 1 || /[A-Z0-9]/.test(key))) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(key);
  return parts.join("+");
}

/** Physical keys as the system's global hotkeys name them (global-hotkey's parser). */
const GLOBAL_KEYS: Record<string, string> = {
  Space: "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Backquote: "Backquote", Minus: "Minus", Equal: "Equal", BracketLeft: "BracketLeft", BracketRight: "BracketRight",
  Backslash: "Backslash", Semicolon: "Semicolon", Quote: "Quote", Comma: "Comma", Period: "Period", Slash: "Slash",
  NumpadAdd: "NumpadAdd", NumpadSubtract: "NumpadSubtract", NumpadMultiply: "NumpadMultiply", NumpadDivide: "NumpadDivide",
  NumpadDecimal: "NumpadDecimal", NumpadEnter: "NumpadEnter",
  PrintScreen: "PrintScreen", ScrollLock: "ScrollLock", Pause: "Pause",
};

/**
 * A pressed combination as a global shortcut ("Ctrl+Alt+V", "Super+Shift+K"): by the physical
 * key, as the system registers it; the Windows key is "Super". Null while only modifiers are
 * held, for keys a global shortcut cannot take, and without a modifier (except F13–F24),
 * so one key alone never stops working everywhere.
 */
export function globalComboFromEvent(e: KeyboardEvent): string | null {
  const c = e.code;
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3);
  else if (/^Digit\d$/.test(c)) key = c.slice(5);
  else if (/^Numpad\d$/.test(c)) key = c;
  else if (/^F([1-9]|1\d|2[0-4])$/.test(c)) key = c;
  else key = GLOBAL_KEYS[c] ?? null;
  if (!key) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  if (!parts.length && !/^F(1[3-9]|2[0-4])$/.test(key)) return null;
  parts.push(key);
  return parts.join("+");
}

/** A global shortcut as shown: the Windows key as "Win". */
export const showGlobalCombo = (combo: string) => combo.replace(/\b(Super|Meta|Cmd|Command)\b/g, "Win");

/** True while the user is typing somewhere: single-key shortcuts must stay out of the way. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable;
}

export function hasModifier(combo: string): boolean {
  return /^(Ctrl|Alt|Meta)\+/.test(combo);
}

export function parseShortcuts(raw: string | null): Shortcuts {
  try {
    return { ...DEFAULT_SHORTCUTS, ...(raw ? (JSON.parse(raw) as Partial<Shortcuts>) : {}) };
  } catch {
    return DEFAULT_SHORTCUTS;
  }
}

/** Set while Settings records a new shortcut, so the app does not act on those keys. */
export const shortcutRecording = { active: false };
