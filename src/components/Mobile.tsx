// Phone layout pieces: the bottom bar, the add sheet, and touch gestures
// (long press for the menu, long press and drag to reorder).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { haptic, isMobile } from "../lib/platform";
import { hasNative } from "../lib/native";
import { setBackdropRising } from "../lib/backdrop";
import { holdMenu, hideTask, taskRect } from "./HoldMenu";
import { parseQuick } from "../lib/quickparse";
import { isTyping } from "../lib/shortcuts";
import { PRIORITY_LABELS, SMART_VIEWS, defaultsForView, groupTasks, hiddenLists, orderedLists, tasksForView, viewTitle } from "../lib/views";
import { orderKey, parseRanks } from "../lib/order";
import { ListView } from "./ListView";
import { SMART_ICONS } from "./Sidebar";
import { ParsedChips } from "../QuickAdd";
import { addDays, diffDays, formatDateTime, minutesOf, todayKey } from "../lib/dates";
import { horizonLabel } from "../lib/horizon";
import type { Task } from "../shared/schema";
import { computePrefs, useStore, viewKey, type TaskViewRef } from "../store";
import { SuggestList, useListSuggest } from "./ListSuggest";
import { PaneKey, ViewDot, paneDropPatch, useCreateTask, type TouchDragDetail } from "./tasks";
import { DayPicker, SpanPicker, useSheetGesture, type PropValues } from "./PhonePickers";
import { TaskDetail } from "./TaskDetail";
import { Flag, Icon, MenuItem, Popover, usePresence } from "./ui";

/**
 * The bottom bar. In the iOS app the native glass bar draws it (and handles
 * the tabs); the page keeps an invisible + under the native one, because the
 * text field has to be focused inside the tap for the keyboard to open.
 */
export function MobileBar({
  settingsOpen,
  hidden,
  onCloseSettings,
  onAdd,
}: {
  settingsOpen: boolean;
  hidden: boolean;
  onCloseSettings: () => void;
  onAdd: () => void;
}) {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const lastTaskView = useStore((s) => s.lastTaskView);
  const inCalendar = view.kind === "calendar";
  const active = inCalendar ? "calendar" : "tasks";
  const tabs = {
    tasks: () => {
      holdMenu.close();
      onCloseSettings();
      setView(lastTaskView);
    },
    calendar: () => {
      holdMenu.close();
      onCloseSettings();
      setView({ kind: "calendar" });
    },
  };
  const bubble = useStore((s) => s.bubble);
  const setBubble = useStore((s) => s.setBubble);
  // Settings (opened from the sidebar) show only a round back button, bottom left: no tabs, no +.
  return (
    <nav className={`m-bar ${hidden ? "is-hidden" : ""} ${settingsOpen ? "is-back" : ""}`} aria-hidden={hidden}>
      {settingsOpen ? (
        <button type="button" className="m-round m-back" aria-label="Back" onClick={onCloseSettings}>
          <Icon name="chevron" size={21} />
        </button>
      ) : (
        <>
          <div className="m-tabs">
            <button type="button" className={active === "tasks" ? "is-active" : ""} onClick={tabs.tasks}>
              <Icon name="tasks" size={19} />
              <span>Tasks</span>
            </button>
            <button type="button" className={active === "calendar" ? "is-active" : ""} onClick={tabs.calendar}>
              <Icon name="calendar" size={19} />
              <span>Calendar</span>
            </button>
          </div>
          <button
            type="button"
            className={`m-round m-list ${bubble ? "is-on" : ""}`}
            aria-label={bubble ? "Close the task list" : "Open a task list over this view"}
            aria-pressed={bubble}
            onClick={() => {
              haptic("light");
              setBubble(!bubble);
            }}
          >
            <Icon name="bubble" size={21} />
          </button>
          {/* Focus has to happen inside the tap itself, or iOS keeps the keyboard closed. */}
          <button type="button" className="m-round m-add" aria-label="Add task" onClick={onAdd}>
            <Icon name="plus" size={22} />
          </button>
        </>
      )}
    </nav>
  );
}

let openAddImpl: ((base: Partial<Task> | null) => void) | null = null;

/** Opens the add sheet with defaults (call it from a touch or click handler, so the keyboard comes up). */
export function openAddSheet(base: Partial<Task> | null = null) {
  openAddImpl?.(base);
}

type Tool = "date" | "deadline" | "priority" | "list";

// The task sheet opens its next task at full screen (the quick add, pulled up, hands over to it).
let sheetFullNext: string | null = null;
// A task the quick add made for the editor: dropped again if it is left empty.
let draftTask: string | null = null;

/** Opens a task in the editor at full screen, its title ready for typing. */
export function openEditorFull(id: string, draft = false) {
  sheetFullNext = id;
  if (draft) draftTask = id;
  useStore.getState().select(id);
}

/** Keeps the keyboard up: the press must not take focus from the line being typed in. */
const keepFocus = {
  onPointerDown: (e: React.PointerEvent) => e.preventDefault(),
  onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
};

/**
 * The add sheet: a line to type into, with buttons for date, deadline,
 * priority and list below it. Priority and list open as a small menu above
 * the buttons, with the keyboard still up; date and deadline take the
 * keyboard's place (a tap on the line brings it back). Typed shortcuts still
 * work. Pulled up (or with the expand button) the task moves on to the full
 * editor. It stays mounted (off screen) so the tap on + can focus it right away.
 */
export function MobileAdd({
  open,
  onClose,
  inputRef,
  onOpen,
  preset,
}: {
  open: boolean;
  onClose: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
  onOpen: (base: Partial<Task> | null) => void;
  preset: Partial<Task> | null;
}) {
  const view = useStore((s) => s.view);
  const lists = useStore((s) => s.lists);
  const create = useCreateTask();
  const [value, setValue] = useState("");
  const [picked, setPicked] = useState<PropValues>({});
  const [tool, setTool] = useState<Tool | null>(null);
  // The small menu for priority or list, placed above its button.
  const [float, setFloat] = useState<{ kind: "priority" | "list"; left: number; bottom: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // A picker button is being pressed: the line losing focus must not close the sheet.
  const keep = useRef(false);
  // "#" does not list matches under the line here: the list picker itself opens and filters as you type.
  const suggest = useListSuggest(value, setValue, inputRef as RefObject<HTMLInputElement>, { lists: false });
  const parsed = parseQuick(value);
  const title = parsed.title;
  const typed = !!(parsed.start_date || parsed.deadline_date || parsed.priority || parsed.listQuery || parsed.repeat || parsed.location);
  useEffect(() => {
    openAddImpl = onOpen;
    return () => {
      openAddImpl = null;
    };
  }, [onOpen]);
  // Each opening starts clean.
  useEffect(() => {
    if (open) return;
    setTool(null);
    setFloat(null);
    setPicked({});
  }, [open]);
  // In the iOS app the keyboard shortens the web view a moment after the sheet starts to rise: what had
  // risen then went below the new bottom edge and the sheet seemed to start again from lower. It waits
  // for the keyboard (or a moment) and rises once, from where the keyboard will end. Meanwhile the colour
  // behind the keyboard stays the page's (`is-rising`), so the gap the keyboard slides into does not switch colour.
  const [risen, setRisen] = useState(false);
  const [rising, setRising] = useState(false);
  useLayoutEffect(() => {
    if (!open) {
      setRisen(false);
      setRising(false);
      setBackdropRising(false);
      return;
    }
    if (!hasNative() || document.documentElement.classList.contains("kb-up")) {
      setRisen(true);
      return;
    }
    const h0 = innerHeight;
    let done = 0;
    setBackdropRising(true);
    const go = (keyboard: boolean) => {
      stop();
      flushSync(() => {
        setRisen(true);
        setRising(keyboard);
      });
      if (!keyboard) return setBackdropRising(false);
      done = window.setTimeout(() => {
        setRising(false);
        setBackdropRising(false);
      }, 320);
    };
    const onResize = () => innerHeight < h0 - 120 && go(true);
    // No keyboard coming (a hardware keyboard): it opens anyway. The first keyboard after launch can be slow.
    const wait = window.setTimeout(() => go(false), 300);
    window.addEventListener("resize", onResize);
    const stop = () => {
      clearTimeout(wait);
      window.removeEventListener("resize", onResize);
    };
    return () => {
      stop();
      clearTimeout(done);
    };
  }, [open]);
  // In the calendar, the day that is open (its list under the week), else today.
  const openDay = useStore((s) => s.calOpenDay);
  const base: Partial<Task> = { ...(preset ?? (view.kind === "calendar" ? { start_date: openDay ?? todayKey() } : defaultsForView(view))), ...picked };
  const close = () => {
    inputRef.current?.blur();
    onClose();
  };
  const submit = () => {
    if (!title) return;
    void create(value, base);
    setValue("");
    close();
  };
  // On to the full editor with what is typed so far (the keyboard stays: its title takes over the focus).
  const expand = async () => {
    keep.current = true;
    const made = title ? await create(value, base) : await useStore.getState().addTask({ ...base, title: "" } as Partial<Task> & { title: string });
    if (!made) return;
    openEditorFull(made.id, true);
    setValue("");
    setPicked({});
    setTool(null);
    setFloat(null);
    onClose();
    // The editor's title takes the focus (and the keyboard) if iOS lets it; otherwise this line must not keep it while hidden.
    setTimeout(() => {
      keep.current = false;
      if (document.activeElement === inputRef.current) inputRef.current?.blur();
    }, 250);
  };
  const drag = useSheetGesture(ref, { enabled: open, full: false, onFull: () => void expand(), onHalf: () => {}, onClose: close });
  const pick = (patch: PropValues) => setPicked((p) => ({ ...p, ...patch }));
  const holdOpen = () => {
    keep.current = true;
    setTimeout(() => (keep.current = false), 350);
  };
  // The list picker is open while a "#…" is being typed; it sits above the list button (placed when it opens).
  const listOpen = open && suggest.listQuery !== null;
  const listBtn = useRef<HTMLButtonElement>(null);
  const [listAt, setListAt] = useState<{ left: number; bottom: number } | null>(null);
  useLayoutEffect(() => {
    if (!listOpen) return setListAt(null);
    // Above the whole bubble, so the line being typed in stays in view.
    const r = listBtn.current?.getBoundingClientRect();
    const top = ref.current?.getBoundingClientRect().top;
    if (r && top !== undefined) setListAt({ left: r.left, bottom: innerHeight - top + 8 });
  }, [listOpen]);
  const q = suggest.listQuery ?? "";
  const listRows: { id: string | null; name: string; color?: string; path?: string }[] = q
    ? [...("inbox".startsWith(q) ? [{ id: null, name: "Inbox" }] : []), ...suggest.listMatches]
    : [{ id: null, name: "Inbox" }, ...orderedLists(lists).map((l) => ({ id: l.id, name: l.name, color: l.color, depth: l.depth }))];
  // The likeliest: the best match while filtering, else the list already chosen.
  const likely = q ? listRows[0] : (listRows.find((r) => r.id === (base.list_id ?? null)) ?? listRows[0]);
  const takeList = (id: string | null) => {
    pick({ list_id: id, section_id: null });
    suggest.dropListToken();
    inputRef.current?.focus();
  };
  const toolButton = (t: Tool, icon: ReactNode, label: string, set: boolean, extra = "") => (
    <button
      type="button"
      className={`m-tool ${extra} ${tool === t || float?.kind === t || (t === "list" && listOpen) ? "is-open" : ""} ${set ? "is-set" : ""}`}
      ref={t === "list" ? listBtn : undefined}
      aria-label={label}
      onPointerDown={(e) => {
        holdOpen();
        // Priority and list keep the keyboard; their menu opens over the sheet.
        if (t === "priority" || t === "list") e.preventDefault();
      }}
      onMouseDown={(e) => (t === "priority" || t === "list") && e.preventDefault()}
      onClick={(e) => {
        if (t === "list") {
          // The picker is "#" in the line: typing after it filters the lists, Enter takes the likeliest.
          setTool(null);
          setFloat(null);
          if (listOpen) {
            suggest.dropListToken();
          } else {
            const next = `${value}${value && !/\s$/.test(value) ? " " : ""}#`;
            setValue(next);
            suggest.placeCaret(next.length);
          }
          inputRef.current?.focus();
          return;
        }
        if (t === "priority") {
          if (float?.kind === t) return setFloat(null);
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const top = ref.current?.getBoundingClientRect().top ?? r.top;
          setTool(null);
          setFloat({ kind: t, left: r.left, bottom: innerHeight - top + 8 });
          inputRef.current?.focus();
          return;
        }
        setFloat(null);
        if (tool === t) {
          setTool(null);
          inputRef.current?.focus();
        } else {
          setTool(t);
          inputRef.current?.blur();
        }
      }}
    >
      {icon}
    </button>
  );
  const backToTyping = () => {
    setTool(null);
    inputRef.current?.focus();
  };
  const today = todayKey();
  const list = lists.find((l) => l.id === base.list_id);
  const when = base.start_date
    ? `${formatDateTime(base.start_date, base.start_time ?? null, today)}${base.end_date ? ` – ${formatDateTime(base.end_date, base.end_time ?? null, today)}` : ""}`
    : horizonLabel(base.horizon, today);
  return (
    <>
      <div className={`m-scrim ${open ? "is-open" : ""}`} onClick={close} />
      <div
        ref={ref}
        className={`m-sheet m-add-sheet ${open && risen ? "is-open" : ""} ${rising ? "is-rising" : ""} ${drag ? "is-pulling" : ""}`}
        style={drag ? { transform: `translateY(${drag}px)` } : undefined}
        aria-hidden={!open}
      >
        <div className="p-sheet-top">
          <div className="m-grabber" {...keepFocus} onClick={() => void expand()}>
            <i />
          </div>
        </div>
        <div className="p-scroll">
          <div className="m-add-row">
            <input
              ref={inputRef}
              value={value}
              placeholder="What needs doing?"
              enterKeyHint="done"
              autoCapitalize="sentences"
              tabIndex={open ? 0 : -1}
              {...suggest.inputProps}
              onFocus={() => setTool(null)}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (listOpen && e.key === "Enter") {
                  e.preventDefault();
                  if (likely) takeList(likely.id);
                  return;
                }
                if (suggest.onKeyDown(e)) return;
                if (e.key === "Enter") submit();
                if (e.key === "Escape") close();
              }}
              onBlur={() => {
                // Closing the keyboard closes an empty sheet (not when a picker takes its place).
                setTimeout(() => {
                  const input = inputRef.current;
                  if (keep.current || !input || document.activeElement === input) return;
                  if (!input.value.trim() && !ref.current?.contains(document.activeElement)) onClose();
                }, 60);
              }}
            />
            <button type="button" className="m-send" disabled={!title} aria-label="Add" {...keepFocus} onClick={submit}>
              <Icon name="arrowup" size={18} />
            </button>
          </div>
          {suggest.open ? (
            <SuggestList s={suggest} className="m-suggest" />
          ) : (
            typed &&
            !listOpen && (
              <div className="m-add-foot">
                <ParsedChips value={value} typedListOnly />
              </div>
            )
          )}
          <div className="m-tools">
            {toolButton("date", <Icon name={!base.start_date && base.horizon ? "horizon" : "calendar"} size={20} />, "Date", !!base.start_date || !!base.horizon)}
            {toolButton("deadline", <Icon name="deadline" size={20} />, "Deadline", !!base.deadline_date)}
            {toolButton("priority", <Flag priority={base.priority ?? 0} size={20} />, "Priority", !!base.priority)}
            {toolButton(
              "list",
              <>
                {list ? <i className="dot m-tool-dot" style={{ background: list.color }} /> : <Icon name="inbox" size={18} />}
                <span className="m-tool-name">{list?.name ?? "Inbox"}</span>
              </>,
              "List",
              !!picked.list_id,
              "is-wide",
            )}
            <span className="m-tools-value">
              {when}
              {when && base.repeat && <Icon name="repeat" size={13} />}
            </span>
            <button type="button" className="m-tool" aria-label="Full screen" {...keepFocus} onClick={() => void expand()}>
              <Icon name="expand" size={18} />
            </button>
          </div>
          {tool && (
            <div className="m-add-picker">
              {tool === "date" && <SpanPicker v={base} onChange={pick} />}
              {tool === "deadline" && (
                <DayPicker
                  date={base.deadline_date ?? null}
                  time={base.deadline_time ?? null}
                  clearLabel="Remove deadline"
                  onChange={(d, t) => pick({ deadline_date: d, deadline_time: d ? t : null })}
                />
              )}
            </div>
          )}
        </div>
      </div>
      {float && open && (
        <>
          <div className="m-float-catch" {...keepFocus} onClick={() => setFloat(null)} />
          <div
            className="m-float"
            style={{ left: Math.max(12, Math.min(float.left - 8, innerWidth - 12 - 248)), bottom: float.bottom, maxHeight: Math.max(160, innerHeight - float.bottom - 56) }}
            {...keepFocus}
          >
            {[3, 2, 1, 0].map((p) => (
              <button
                type="button"
                key={p}
                className={`m-float-row ${(base.priority ?? 0) === p ? "is-on" : ""}`}
                onClick={() => {
                  pick({ priority: p });
                  setFloat(null);
                  backToTyping();
                }}
              >
                <Flag priority={p} size={18} />
                <span>{p ? `${PRIORITY_LABELS[p]} Priority` : "No Priority"}</span>
                {(base.priority ?? 0) === p && <Icon name="check" size={16} />}
              </button>
            ))}
          </div>
        </>
      )}
      {listOpen && listAt && (
        <>
          <div className="m-float-catch" {...keepFocus} onClick={() => suggest.dropListToken()} />
          <div
            className="m-float m-float-lists"
            style={{ left: Math.max(12, Math.min(listAt.left - 8, innerWidth - 12 - 248)), bottom: listAt.bottom, maxHeight: Math.max(160, innerHeight - listAt.bottom - 56) }}
            {...keepFocus}
          >
            {listRows.length ? (
              listRows.map((l) => (
                <button
                  type="button"
                  key={l.id ?? "inbox"}
                  className={`p-list-row ${l === likely ? "is-likely" : ""} ${l.id === (base.list_id ?? null) ? "is-on" : ""}`}
                  style={!q && "depth" in l ? { paddingLeft: 10 + (l.depth as number) * 18 } : undefined}
                  onClick={() => takeList(l.id)}
                >
                  {l.id ? <i className="dot" style={{ background: l.color }} /> : <Icon name="inbox" size={16} />}
                  <span>{q && l.path ? l.path : l.name}</span>
                  {l === likely && <span className="m-float-enter" aria-hidden="true">↵</span>}
                </button>
              ))
            ) : (
              <p className="m-float-empty">No list “{q}”</p>
            )}
          </div>
        </>
      )}
    </>
  );
}

const LIFT_MS = 380;
// A held task whose menu needs room it has to make: the menu waits this long for the finger to rest.
const REVEAL_MS = 220;
// How far off the menu the finger may stray (while sliding over it) before the task is dragged instead.
const OFF_MENU = 4;
const SLOP = 8;
// Subtasks are held (menu, reorder) in the full-screen editor.
const SHEET_SUB = ".m-task-sheet.is-full .subtask[data-id]";
// Calendar days (the month's, the week view's all-day row) and the week view's hours: holding them adds a task.
const DAY_CELL = ".m-week .cal-cell[data-day], .week-allday .cal-cell[data-day]";
const LONG_PRESS = `.task-row, .card, .cal-chip, .nav-row, .tl-item, .tl-title, .m-week .cal-cell, .week-allday .cal-cell, .week-col[data-day], ${SHEET_SUB}`;
// Calendar entries too: onto another day, or into the list bubble (repeats' later dates have no id and stay put).
const DRAGGABLE = `.task-row[data-depth="0"], .card, .cal-chip[data-id], ${SHEET_SUB}`;
// Items that get the task menu.
const TASK_ITEM = `.task-row[data-id], .card[data-id], .cal-chip[data-id], .tl-item[data-id], ${SHEET_SUB}`;

/** The app's own menu for a held list (or other item): below it. */
function openWebMenu(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 12, clientY: r.bottom + 4 }));
}

export interface DayRange {
  a: string;
  b: string;
}

/** A time swept on one day of the week view (minutes from midnight, a ≤ b not required). */
export interface TimeRange {
  day: string;
  a: number;
  b: number;
}

/** A finger is holding something (a task, a day, a time): the calendar's sideways swipe keeps out of it. */
let claimed = false;
export const touchClaimed = () => claimed || holdMenu.isOpen() || document.documentElement.classList.contains("is-touch-dragging");

/** Minutes into the day at height `y` of an hour column (its height is the day's 24 hours), to the quarter hour. */
export function minutesAt(col: HTMLElement, y: number, round: "nearest" | "down" = "nearest"): number {
  const r = col.getBoundingClientRect();
  const m = ((y - r.top) / (r.height / 24)) * 60;
  const q = round === "down" ? Math.floor(m / 15) * 15 : Math.round(m / 15) * 15;
  return Math.max(0, Math.min(24 * 60 - 15, q));
}
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * Touch gestures for the phone.
 * - Hold a task: it lifts and its menu opens (HoldMenu). With the finger
 *   still down, sliding onto the menu picks an entry on release; moving any
 *   other way drags the task instead. After letting go the menu stays; tap an
 *   entry, or press the lifted task and move it to drag it.
 * - Hold a list (or another item): it lifts, its menu opens on release.
 * - Hold a calendar day: add a task on it; hold and move across days: add one spanning them.
 */
export function useTouchGestures() {
  useEffect(() => {
    if (!isMobile) return;
    let liftTimer = 0;
    let revealTimer = 0;
    let el: HTMLElement | null = null;
    let start = { x: 0, y: 0 };
    let armed = false;
    // A task is held with the finger still down: "wait" until the finger says
    // what it wants, "select" once it slid onto the menu.
    let held: { draggable: boolean; mode: "wait" | "select"; at: { x: number; y: number } } | null = null;
    // The finger pressed the lifted task while its menu was open.
    let liftPress: { x: number; y: number } | null = null;
    let drag: DragDriver | null = null;
    let range: DayRange | null = null;
    let times: (TimeRange & { col: HTMLElement }) | null = null;
    let swallowClickUntil = 0;

    const reset = () => {
      clearTimeout(liftTimer);
      clearTimeout(revealTimer);
      el?.classList.remove("is-lifted");
      el = null;
      armed = false;
      claimed = !!(held || liftPress || drag || range || times);
    };
    const showTimes = () => window.dispatchEvent(new CustomEvent<TimeRange | null>("vitro:timerange", { detail: times && { day: times.day, a: times.a, b: times.b } }));
    const moveTimes = (y: number) => {
      if (!times) return;
      // The end follows the finger by the quarter hour; at least a quarter hour long.
      const m = minutesAt(times.col, y);
      const b = m >= times.a ? Math.max(times.a + 15, m) : m;
      if (b !== times.b) {
        times.b = b;
        haptic("selection");
        showTimes();
      }
    };
    const showRange = () => window.dispatchEvent(new CustomEvent<DayRange | null>("vitro:dayrange", { detail: range && { ...range } }));
    const moveRange = (x: number, y: number) => {
      const day = document.elementFromPoint(x, y)?.closest<HTMLElement>(DAY_CELL)?.dataset.day;
      if (range && day && day !== range.b) {
        range.b = day;
        haptic("selection");
        showRange();
      }
    };
    /** The held task becomes a drag. `keep`: the copy stays where it is under the finger. */
    const dragHeld = (from: { x: number; y: number }, x: number, y: number, keep: boolean) => {
      const d = holdMenu.toDrag();
      if (!d) return;
      drag = dragCopy(d.el, d.id, from, keep ? d.shift : 0, x, y, d.el.classList.contains("is-deadline") ? "deadline" : "planned");
    };
    const onStart = (e: TouchEvent) => {
      reset();
      held = null;
      liftPress = null;
      claimed = holdMenu.isOpen();
      if (e.touches.length !== 1) return;
      const target = e.target as HTMLElement;
      const p = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      if (holdMenu.isOpen()) {
        if (target.closest(".hold-lift")) liftPress = p;
        else if (!target.closest(".hold-menu")) {
          // A touch anywhere else closes the menu (and is not a tap on what lies under it).
          holdMenu.close();
          swallowClickUntil = Date.now() + 600;
        }
        return;
      }
      const item = target.closest("input, textarea, [contenteditable='true'], .check, .fold, .sel-group, .week-resize, .week-allday-grip") ? null : target.closest<HTMLElement>(LONG_PRESS);
      if (!item) return;
      // Select mode: a hold is a tap. A subtask is not held while the keyboard is up (the editor would shift under the menu).
      if (useStore.getState().selecting && item.matches(TASK_ITEM)) return;
      if (item.matches(SHEET_SUB) && isTyping(document.activeElement)) return;
      el = item;
      start = p;
      liftTimer = window.setTimeout(() => {
        if (!el) return;
        claimed = true;
        if (el.matches(TASK_ITEM)) {
          holdFromBubble = !!el.closest(".m-bubble");
          held = { draggable: el.matches(DRAGGABLE), mode: "wait", at: start };
          holdMenu.open(el, false, el.matches(DRAGGABLE) && useStore.getState().bubble);
          el = null;
          // A menu that needs the task moved aside comes out once the finger rests (moving first drags).
          revealTimer = window.setTimeout(() => holdMenu.reveal(), REVEAL_MS);
          return;
        }
        armed = true;
        el.classList.add("is-lifted");
        haptic("medium");
      }, LIFT_MS);
    };
    const onMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (drag) {
        e.preventDefault();
        drag.move(t.clientX, t.clientY);
        return;
      }
      if (range) {
        e.preventDefault();
        moveRange(t.clientX, t.clientY);
        return;
      }
      if (times) {
        e.preventDefault();
        moveTimes(t.clientY);
        return;
      }
      if (liftPress) {
        e.preventDefault();
        if (Math.hypot(t.clientX - liftPress.x, t.clientY - liftPress.y) > SLOP) {
          dragHeld(liftPress, t.clientX, t.clientY, true);
          liftPress = null;
        }
        return;
      }
      if (held) {
        e.preventDefault();
        if (held.mode === "select") {
          const key = holdMenu.itemAt(t.clientX, t.clientY);
          // Slid off the menu again (back over the task, or past its side): now it drags.
          if (!key && held.draggable && !holdMenu.inMenu(t.clientX, t.clientY, OFF_MENU)) {
            dragHeld(held.at, t.clientX, t.clientY, false);
            held = null;
            return;
          }
          return holdMenu.setHot(key);
        }
        const dx = t.clientX - held.at.x;
        const dy = t.clientY - held.at.y;
        // Not moved yet: nothing under the resting finger counts (the menu may have opened under it).
        if (Math.hypot(dx, dy) <= SLOP) return;
        if (holdMenu.isWaiting()) {
          clearTimeout(revealTimer);
          if (held.draggable) dragHeld(held.at, t.clientX, t.clientY, false);
          else holdMenu.reveal();
          if (held.draggable) held = null;
          return;
        }
        const key = holdMenu.itemAt(t.clientX, t.clientY);
        // Anywhere off the menu (also the gap between it and the task), a move that does not head into it drags.
        if (key || !held.draggable || holdMenu.inMenu(t.clientX, t.clientY) || holdMenu.toward(held.at, dx, dy)) {
          if (key) {
            held.mode = "select";
            holdMenu.setHot(key);
          }
          return;
        }
        dragHeld(held.at, t.clientX, t.clientY, false);
        held = null;
        return;
      }
      if (!el) return;
      const moved = Math.hypot(t.clientX - start.x, t.clientY - start.y) > SLOP;
      if (!armed) {
        // Moving before the item lifted is scrolling.
        if (moved) reset();
        return;
      }
      // From the haptic tick on, every move is the hold's, the smallest too: a scroll that once
      // started could not be stopped any more, and it competed with the sweep.
      e.preventDefault();
      if (!moved) return;
      if (el.matches(".cal-cell") && el.dataset.day) {
        range = { a: el.dataset.day, b: el.dataset.day };
        el.classList.remove("is-lifted");
        el = null;
        showRange();
        moveRange(t.clientX, t.clientY);
      } else if (el.matches(".week-col") && el.dataset.day) {
        // Hold an hour and move: the new task's time, from the quarter hour held.
        const a = minutesAt(el, start.y, "down");
        times = { day: el.dataset.day, a, b: a + 60, col: el };
        el.classList.remove("is-lifted");
        el = null;
        showTimes();
        moveTimes(t.clientY);
      } else reset();
    };
    const onEnd = () => {
      if (drag) {
        drag.drop();
        drag = null;
        haptic("light");
        swallowClickUntil = Date.now() + 500;
      } else if (liftPress) {
        // A tap on the lifted task opens it.
        const id = holdMenu.heldId();
        holdMenu.close();
        if (id) useStore.getState().select(id);
        swallowClickUntil = Date.now() + 500;
      } else if (held) {
        holdMenu.reveal();
        const key = held.mode === "select" ? holdMenu.hot() : null;
        // Let go on an entry: pick it. Anywhere else the menu stays open.
        if (key) holdMenu.act(key);
        else holdMenu.setHot(null);
        swallowClickUntil = Date.now() + 500;
      } else if (range) {
        const [from, to] = range.a <= range.b ? [range.a, range.b] : [range.b, range.a];
        range = null;
        showRange();
        openAddSheet({ start_date: from, end_date: to > from ? to : null });
        swallowClickUntil = Date.now() + 500;
      } else if (times) {
        const [a, b] = times.a <= times.b ? [times.a, times.b] : [times.b, times.a + 15];
        const day = times.day;
        times = null;
        showTimes();
        openAddSheet({ start_date: day, start_time: hhmm(a), end_time: hhmm(Math.min(b, 24 * 60 - 1)) });
        swallowClickUntil = Date.now() + 500;
      } else if (armed && el) {
        if (el.matches(".cal-cell") && el.dataset.day) openAddSheet({ start_date: el.dataset.day });
        else if (el.matches(".week-col") && el.dataset.day) {
          // Held without moving: an hour from the half hour held.
          const a = Math.floor(minutesAt(el, start.y, "down") / 30) * 30;
          openAddSheet({ start_date: el.dataset.day, start_time: hhmm(a), end_time: hhmm(Math.min(a + 60, 24 * 60 - 1)) });
        } else openWebMenu(el);
        swallowClickUntil = Date.now() + 500;
      }
      held = null;
      liftPress = null;
      reset();
    };
    const onCancel = () => {
      drag?.cancel();
      drag = null;
      if (range) {
        range = null;
        showRange();
      }
      if (times) {
        times = null;
        showTimes();
      }
      if (held) holdMenu.setHot(null);
      held = null;
      liftPress = null;
      reset();
    };
    // A long press must not also count as a tap (opening the task, or closing the menu it just opened).
    const onClick = (e: MouseEvent) => {
      // The web version's haptic tick (a hidden switch's label, see lib/platform.ts) is no tap.
      if ((e.target as HTMLElement | null)?.closest?.("[data-haptic]")) return;
      if (Date.now() < swallowClickUntil) {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === "click") swallowClickUntil = 0;
      }
    };
    // A touch's events go to the element it started on, even once that has left the page (a dragged
    // entry's day scrolled away as the days moved on): they no longer reach the document then. Its own
    // listeners still get them, so they are passed on from there while it is detached.
    let origin: EventTarget | null = null;
    const viaOrigin = (f: (e: TouchEvent) => void) => (e: TouchEvent) => {
      if (!(e.currentTarget as Node).isConnected) f(e);
    };
    const fwdMove = viaOrigin((e) => onMove(e));
    const fwdEnd = viaOrigin(() => {
      onEnd();
      setTimeout(unhook);
    });
    const fwdCancel = viaOrigin(() => {
      onCancel();
      setTimeout(unhook);
    });
    const unhook = () => {
      if (!origin) return;
      origin.removeEventListener("touchmove", fwdMove as EventListener);
      origin.removeEventListener("touchend", fwdEnd as EventListener);
      origin.removeEventListener("touchcancel", fwdCancel as EventListener);
      origin = null;
    };
    const hook = (e: TouchEvent) => {
      unhook();
      origin = e.target;
      origin?.addEventListener("touchmove", fwdMove as EventListener, { passive: false });
      origin?.addEventListener("touchend", fwdEnd as EventListener);
      origin?.addEventListener("touchcancel", fwdCancel as EventListener);
    };
    const end = () => setTimeout(unhook);
    document.addEventListener("touchstart", hook, { passive: true, capture: true });
    document.addEventListener("touchend", end, { capture: true });
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onCancel);
    document.addEventListener("click", onClick, true);
    document.addEventListener("mousedown", onClick, true);
    return () => {
      unhook();
      document.removeEventListener("touchstart", hook, { capture: true });
      document.removeEventListener("touchend", end, { capture: true });
      document.removeEventListener("mousedown", onClick, true);
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
}

/**
 * A task dropped on a calendar day: its planned span (or its deadline) moves there.
 * `minutes`: undefined keeps its times, null makes it all-day, a number is its new start (its length kept).
 */
function moveToDay(id: string, kind: "planned" | "deadline", day: string, minutes?: number | null) {
  const st = useStore.getState();
  const t = st.tasks.find((x) => x.id === id);
  if (!t) return;
  if (kind === "deadline")
    return void st.updateTask(id, { deadline_date: day, ...(minutes === undefined ? {} : { deadline_time: minutes === null ? null : hhmm(minutes) }) });
  const shift = t.start_date ? diffDays(t.start_date, day) : 0;
  const patch: Partial<Task> = { start_date: day, end_date: t.end_date && t.start_date ? addDays(t.end_date, shift) : null };
  if (minutes === null) {
    patch.start_time = null;
    patch.end_time = null;
  } else if (minutes !== undefined) {
    const len = t.start_time && t.end_time ? Math.max(15, minutesOf(t.end_time) - minutesOf(t.start_time)) : null;
    patch.start_time = hhmm(minutes);
    patch.end_time = len ? hhmm(Math.min(24 * 60 - 1, minutes + len)) : null;
  }
  void st.updateTask(id, patch);
}

/** The held task was taken from the list bubble (a drag onto the bubble from elsewhere sorts it in there). */
let holdFromBubble = false;

/** The group of a list nearest to a point in it that no group covers (the space under its last task, say). */
function nearestGroup(box: Element, y: number): Element | null {
  let best: Element | null = null;
  let dist = Infinity;
  for (const g of box.querySelectorAll("[data-drop-group]")) {
    const r = g.getBoundingClientRect();
    if (!r.height) continue;
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < dist) {
      dist = d;
      best = g;
    }
  }
  return best;
}

/** A task dropped anywhere on the list bubble: it takes on what the bubble's view stands for and sorts in there. */
function moveIntoBubble(id: string) {
  const st = useStore.getState();
  const patch = defaultsForView(st.bubbleView);
  if (Object.keys(patch).length) void st.updateTask(id, patch);
}

interface DragDriver {
  move(x: number, y: number): void;
  drop(): void;
  cancel(): void;
}

/**
 * Drives a touch drag of task `id`: `copy` follows the finger (offset by
 * `shift` px from where it was taken), the group under the finger shows where
 * it would land, and near the edges the list (or the board, sideways) scrolls
 * along. On the drop the copy glides into the task's new place.
 */
function dragCopy(copy: HTMLElement, id: string, from: { x: number; y: number }, shift: number, x: number, y: number, kind: "planned" | "deadline" = "planned"): DragDriver {
  const sources = [...document.querySelectorAll<HTMLElement>(`:is(.task-row, .card, .subtask, .cal-chip)[data-id="${CSS.escape(id)}"]`)];
  sources.forEach((s) => s.classList.add("is-dragging"));
  document.documentElement.classList.add("is-touch-dragging");
  copy.classList.add("drag-ghost", "is-catching");
  setTimeout(() => copy.classList.remove("is-catching"), 140);
  const origin = { left: parseFloat(copy.style.left), top: parseFloat(copy.style.top) };
  let last: { x: number; y: number } | null = null;
  let group: Element | null = null;
  // A calendar day under the finger (when no group is): the task moves to it.
  let day: HTMLElement | null = null;
  // Over the week view's hours: the time the copy's top edge is at, shown in the day's column.
  let at: number | null = null;
  const marker = document.createElement("div");
  marker.className = "week-draft is-landing";
  // The copy's own time shows the time it lands at (the marker lies under it).
  const timeEl = copy.querySelector<HTMLElement>(".week-event-time");
  const timeWas = timeEl?.textContent ?? "";
  const task = useStore.getState().tasks.find((t) => t.id === id);
  const len = kind === "planned" && task?.start_time && task.end_time ? Math.max(15, minutesOf(task.end_time) - minutesOf(task.start_time)) : null;
  const showTime = (m: number | null) => {
    if (timeEl) timeEl.textContent = m === null ? timeWas : len ? `${hhmm(m)} – ${hhmm(Math.min(24 * 60 - 1, m + len))}` : hhmm(m);
  };
  const setDay = (el: HTMLElement | null) => {
    if (el === day) return;
    day?.classList.remove("is-drop-day");
    day = el;
    if (!day?.matches(".week-col")) {
      at = null;
      marker.remove();
      showTime(null);
    }
    if (day) {
      day.classList.add("is-drop-day");
      haptic("selection");
    }
  };
  const showAt = () => {
    const col = day?.matches(".week-col") ? day : null;
    if (!col || !last) {
      at = null;
      marker.remove();
      return;
    }
    const top = origin.top + last.y - from.y + shift;
    const m = minutesAt(col, top);
    if (m !== at) {
      if (at !== null) haptic("selection");
      at = m;
      const hourH = col.getBoundingClientRect().height / 24;
      marker.style.top = `${(m / 60) * hourH}px`;
      marker.style.height = `${Math.max(12, parseFloat(copy.style.height) - 2)}px`;
      marker.textContent = hhmm(m);
      showTime(m);
    }
    if (marker.parentElement !== col) col.appendChild(marker);
  };
  // The list bubble as a whole, for a task brought to it from elsewhere.
  let bubble: HTMLElement | null = null;
  const setBubble = (el: HTMLElement | null) => {
    if (el === bubble) return;
    bubble?.classList.remove("is-drop");
    bubble = el;
    if (bubble) {
      bubble.classList.add("is-drop");
      haptic("selection");
    }
  };
  // The view behind the bubble as a whole, for a task taken out of the bubble that no group or day there takes.
  let pane: HTMLElement | null = null;
  const setPane = (el: HTMLElement | null) => {
    if (el === pane) return;
    pane?.classList.remove("is-drop-pane");
    pane = el;
    if (pane) {
      pane.classList.add("is-drop-pane");
      haptic("selection");
    }
  };
  let raf = 0;
  let done = false;
  let edgeAt = 0;

  const send = (name: "vitro:touchover" | "vitro:touchdrop", target: Element) =>
    last && target.dispatchEvent(new CustomEvent<TouchDragDetail>(name, { detail: { id, y: last.y } }));
  const hover = () => {
    if (!last) return;
    const at = document.elementFromPoint(last.x, last.y);
    const overBubble = at?.closest<HTMLElement>(".m-bubble") ?? null;
    if (overBubble && !holdFromBubble) {
      if (group) {
        group = null;
        useStore.getState().setDropHint(null);
      }
      setDay(null);
      setPane(null);
      setBubble(overBubble);
      return;
    }
    setBubble(null);
    const under = at?.closest("[data-drop-group]") ?? null;
    // Over a list but between or under its groups: the nearest group takes it.
    if (!under) {
      const box = at?.closest(".list-view");
      const near = box ? nearestGroup(box, last.y) : null;
      if (near) {
        if (near !== group) {
          group = near;
          setDay(null);
        }
        setPane(null);
        send("vitro:touchover", group);
        return;
      }
    }
    // A week's number takes the task into that week's list.
    const dayEl = under ? null : (at?.closest<HTMLElement>(".calendar [data-day], .calendar [data-drop-day], .calendar .cal-weeknum[data-weeknum]") ?? null);
    if (dayEl) {
      // A day takes over from a list's group.
      if (group) {
        group = null;
        useStore.getState().setDropHint(null);
      }
      setPane(null);
      setDay(dayEl);
      showAt();
      return;
    }
    if (under) setDay(null);
    // Out of the bubble onto the view, but not on a group or a day (its header, an empty view):
    // the view as a whole takes it. A group of the view just left keeps it across a gap beside it.
    const main = !under && holdFromBubble ? at?.closest<HTMLElement>(".main") : null;
    const r = main && group?.isConnected && main.contains(group) ? group.getBoundingClientRect() : null;
    const beside = !!r && last.x > r.left - 14 && last.x < r.right + 14 && last.y > r.top - 14 && last.y < r.bottom + 14;
    if (main && !beside && paneDropPatch(id, useStore.getState().view)) {
      if (group) {
        group = null;
        useStore.getState().setDropHint(null);
      }
      setDay(null);
      setPane(main);
      return;
    }
    setPane(null);
    // Gaps between groups keep the last group, so its line does not blink; another
    // group takes over only once the finger is clearly inside it (no flicker on the border).
    if (under && under !== group) {
      const r = under.getBoundingClientRect();
      const depth = Math.min(last.y - r.top, r.bottom - last.y, last.x - r.left, r.right - last.x);
      if (!group?.isConnected || depth > 14) group = under;
    }
    if (group) send("vitro:touchover", group);
  };
  const barTop = document.querySelector(".m-bar:not(.is-hidden) .m-tabs")?.getBoundingClientRect().top ?? innerHeight;
  const speed = (depth: number) => Math.round(Math.min(14, Math.max(2, (depth / 52) * 14)));
  const tick = () => {
    if (last) {
      const at = document.elementFromPoint(last.x, last.y);
      const scroller = at?.closest<HTMLElement>(".list-view, .column-body, .m-day-list, .detail-body, .week-scroll");
      const sc = scroller?.getBoundingClientRect();
      if (scroller && sc) {
        const bottom = Math.min(sc.bottom, barTop - 8);
        if (last.y < sc.top + 52) scroller.scrollTop -= speed(sc.top + 52 - last.y);
        else if (last.y > bottom - 52) scroller.scrollTop += speed(last.y - bottom + 52);
      }
      const board = at?.closest<HTMLElement>(".kanban");
      const bc = board?.getBoundingClientRect();
      if (board && bc) {
        if (last.x < bc.left + 36) board.scrollLeft -= 8;
        else if (last.x > bc.right - 36) board.scrollLeft += 8;
      }
      // At the week view's sides the days move on, one at a time, while the finger stays there.
      const week = at?.closest<HTMLElement>(".week")?.querySelector<HTMLElement>(".week-scroll .week-pane")?.getBoundingClientRect();
      if (week && last.y > week.top) {
        const dir = last.x < week.left + 22 ? -1 : last.x > week.right - 22 ? 1 : 0;
        const now = performance.now();
        if (dir && now - edgeAt > 600) {
          edgeAt = now;
          window.dispatchEvent(new CustomEvent("vitro:weekedge", { detail: dir }));
          haptic("selection");
        }
      }
      hover();
    }
    raf = requestAnimationFrame(tick);
  };
  const place = () => {
    if (last) copy.style.transform = `translate(${last.x - from.x}px, ${last.y - from.y + shift}px) scale(1.02)`;
  };
  const clear = () => {
    sources.forEach((s) => s.classList.remove("is-dragging"));
    // Rows React redrew meanwhile.
    document.querySelectorAll(":is(.task-row, .card, .subtask).is-dragging").forEach((s) => s.classList.remove("is-dragging"));
    document.documentElement.classList.remove("is-touch-dragging");
    useStore.getState().setDropHint(null);
    setDay(null);
    setBubble(null);
    setPane(null);
    marker.remove();
  };
  const end = (glide: boolean) => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    clear();
    if (!glide) return void copy.remove();
    // The task stays hidden until the copy has landed where it is now.
    hideTask(id);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      copy.remove();
      if (!holdMenu.heldId()) hideTask(null);
    };
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const r = taskRect(id);
        copy.classList.add("is-landing");
        if (r) copy.style.transform = `translate(${r.left - origin.left}px, ${r.top - origin.top}px)`;
        else copy.style.opacity = "0";
        setTimeout(finish, 190);
      }),
    );
    setTimeout(finish, 600);
  };
  raf = requestAnimationFrame(tick);
  last = { x, y };
  place();
  return {
    move(x: number, y: number) {
      last = { x, y };
      place();
    },
    drop() {
      hover();
      const target = day?.dataset.day ?? day?.dataset.dropDay;
      // Into the hours: at the time shown; into the week view's all-day row: all-day; onto a month's day: times kept.
      const minutes = day?.matches(".week-col") ? at : day?.closest(".week-allday") ? null : undefined;
      const week = day?.dataset.weeknum;
      const patch = pane && paneDropPatch(id, useStore.getState().view);
      if (bubble) moveIntoBubble(id);
      else if (patch) void useStore.getState().updateTask(id, patch);
      else if (week) void useStore.getState().updateTask(id, { horizon: `week:${week}` });
      else if (target) moveToDay(id, kind, target, minutes);
      else if (group) send("vitro:touchdrop", group);
      end(true);
    },
    cancel: () => end(false),
  };
}

export function useSwipe(onPage: (dir: number) => void, vertical: boolean) {
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  return {
    onTouchStart: (e: React.TouchEvent) => {
      if (!isMobile || e.touches.length !== 1) return;
      start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const s = start.current;
      start.current = null;
      if (!s || Date.now() - s.t > 700) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) onPage(dx < 0 ? 1 : -1);
      else if (vertical && Math.abs(dy) > 50 && Math.abs(dy) > 1.5 * Math.abs(dx)) onPage(dy < 0 ? 1 : -1);
    },
  };
}

/** Swiping in from the left edge of the screen opens the lists; swiping left closes them. */
export function useEdgeSwipe() {
  useEffect(() => {
    if (!isMobile) return;
    // Also in the calendar. A finger that rests first (holding a day to drag a range) is no swipe.
    let start: { x: number; y: number; t: number; moved: boolean; open: boolean } | null = null;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      const st = useStore.getState();
      if (e.touches.length !== 1 || st.selectedId || holdMenu.isOpen()) return;
      if (st.drawerOpen || t.clientX < 24) start = { x: t.clientX, y: t.clientY, t: Date.now(), moved: false, open: st.drawerOpen };
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const t = e.touches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (!start.moved) {
        // Moving only after resting is a hold (a day range, a task): not the sidebar.
        if (Date.now() - start.t > 260) {
          start = null;
          return;
        }
        if (Math.hypot(dx, dy) < 6) return;
        start.moved = true;
      }
      if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx)) {
        start = null;
        return;
      }
      const st = useStore.getState();
      // On a page over the lists (settings) the swipe goes back, as everywhere on iOS; it never opens the lists under it.
      if (!start.open && dx > 44 && document.querySelector(".modal-overlay, .modal")) {
        window.dispatchEvent(new CustomEvent("vitro:back"));
        haptic("light");
        start = null;
      } else if (!start.open && dx > 44) {
        st.setDrawerOpen(true);
        haptic("light");
        start = null;
      } else if (start.open && dx < -44) {
        st.setDrawerOpen(false);
        start = null;
      }
    };
    const onEnd = () => (start = null);
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: true });
    document.addEventListener("touchend", onEnd);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
    };
  }, []);
}

/**
 * A task opens in a sheet over the lower part of the screen; pull it up for
 * full-screen editing, pull it down (or tap above it) to close it. A long
 * pull down from full screen closes it too. The sheet only ever moves by
 * transform: switching between the two heights keeps it where the finger
 * left it and glides from there.
 */
/**
 * The phone's floating task list: a third of the screen above the bar, over
 * whatever view is open, which stays usable under it. Both scroll and take taps
 * on their own, and tasks are dragged between them (into the view's groups, or
 * onto a calendar day, and back). It starts on This Week; its title switches it.
 */
export function ListBubble({ hidden }: { hidden: boolean }) {
  const open = useStore((s) => s.bubble);
  const [shown, closing] = usePresence(open ? true : null, 160);
  useEffect(() => {
    document.documentElement.classList.toggle("has-bubble", open);
    return () => document.documentElement.classList.remove("has-bubble");
  }, [open]);
  if (!shown) return null;
  return (
    <section className={`m-bubble ${closing ? "is-closing" : ""} ${hidden ? "is-hidden" : ""}`} aria-label="Task list">
      <BubbleBody />
    </section>
  );
}

function BubbleBody() {
  const view = useStore((s) => s.bubbleView);
  const setView = useStore((s) => s.setBubbleView);
  const setBubble = useStore((s) => s.setBubble);
  const lists = useStore((s) => s.lists);
  const sections = useStore((s) => s.sections);
  const tasks = useStore((s) => s.tasks);
  const settings = useStore((s) => s.settings);
  const lingering = useStore((s) => s.lingering);
  const prefs = useMemo(() => computePrefs(view, lists, settings), [view, lists, settings]);
  const groups = useMemo(() => {
    const data = { lists, sections, tasks, hidden: hiddenLists(settings), lingering };
    const visible = tasksForView(view, data, false);
    return groupTasks(visible, prefs, view, data, undefined, parseRanks(settings[orderKey(viewKey(view), prefs.sort_by)]));
  }, [view, lists, sections, tasks, settings, prefs, lingering]);
  // A list that was deleted meanwhile: back to This Week.
  useEffect(() => {
    if (view.kind === "list" && !lists.some((l) => l.id === view.id)) setView({ kind: "smart", id: "thisweek" });
  }, [view, lists, setView]);
  const title = viewTitle(view, lists);
  const same = (v: TaskViewRef) => v.kind === view.kind && v.id === view.id;
  const count = groups.reduce((n, g) => n + g.tasks.length, 0);
  return (
    <>
      <header className="m-bubble-head">
        <Popover
          className="m-bubble-pick"
          trigger={
            <span className="m-bubble-title">
              <b>
                <ViewDot view={view} />
                {title}
              </b>
              <Icon name="chevron" size={12} />
            </span>
          }
        >
          {(close) => (
            <div className="menu menu-scroll">
              {SMART_VIEWS.filter((v) => v.id !== "trash" && v.id !== "completed").map((v) => (
                <MenuItem key={v.id} active={same({ kind: "smart", id: v.id })} onClick={() => { setView({ kind: "smart", id: v.id }); close(); }}>
                  <Icon name={SMART_ICONS[v.id]} size={15} /> {v.name}
                </MenuItem>
              ))}
              {lists.length > 0 && <div className="cm-sep" />}
              {orderedLists(lists).map((l) => (
                <MenuItem key={l.id} active={same({ kind: "list", id: l.id })} onClick={() => { setView({ kind: "list", id: l.id }); close(); }}>
                  <span style={{ paddingLeft: l.depth * 14 }} className="menu-label">
                    <i className="dot" style={{ background: l.color }} /> {l.name}
                  </span>
                </MenuItem>
              ))}
            </div>
          )}
        </Popover>
        <span className="count">{count}</span>
        <span className="push" />
        <button type="button" className="icon-btn" aria-label="Close the task list" onClick={() => setBubble(false)}>
          <Icon name="x" size={15} />
        </button>
      </header>
      <PaneKey.Provider value="bubble">
        <ListView view={view} groups={groups} sectioned={view.kind === "list" && prefs.group_by === "section"} sort={prefs.sort_by} />
      </PaneKey.Provider>
    </>
  );
}

export function MobileTaskSheet({ task }: { task: Task | null }) {
  const select = useStore((s) => s.select);
  const [shown, closing] = usePresence(task, 220);
  const [full, setFull] = useState(false);
  const [typing, setTyping] = useState(false);
  // Half open, writing makes the sheet taller and stopping makes it shorter again: it glides, no jump.
  const lastHeight = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const was = lastHeight.current;
    lastHeight.current = h;
    if (!full && was && Math.abs(was - h) > 20) el.animate([{ height: `${was}px` }, { height: `${h}px` }], { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  }, [typing]);
  // The height as last laid out (the keyboard changes it too), read before the next change shows.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => (lastHeight.current = el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Half open and not writing, the editor is a preview from its top (the title is in the scrolling body).
  useEffect(() => {
    const body = ref.current?.querySelector<HTMLElement>(".detail-body");
    if (body && !full && !typing) body.scrollTop = 0;
  }, [full, typing]);
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    y: number;
    x: number;
    lastY: number;
    lastT: number;
    v: number;
    active: boolean;
    keyboard?: boolean;
    scroller?: HTMLElement | null;
  } | null>(null);
  const id = task?.id ?? null;
  // A new task opens half (or full, when the quick add handed it over: its title then takes the keyboard).
  const prevId = useRef<string | null>(null);
  useLayoutEffect(() => {
    const prev = prevId.current;
    prevId.current = id;
    if (id) {
      const wantFull = sheetFullNext === id;
      sheetFullNext = null;
      // From one task to another inside the open sheet (a subtask opened, back to its parent): full stays full.
      setFull((f) => wantFull || (!!prev && f));
      if (wantFull)
        requestAnimationFrame(() => {
          const t = ref.current?.querySelector<HTMLTextAreaElement>("textarea.detail-title");
          t?.focus();
          t?.setSelectionRange(t.value.length, t.value.length);
        });
    }
    // Left the task the quick add made for the editor: drop it if nothing was written (after its text is saved).
    if (prev && prev !== id && prev === draftTask) {
      draftTask = null;
      setTimeout(() => {
        const st = useStore.getState();
        const t = st.tasks.find((x) => x.id === prev);
        if (t && !t.title.trim() && !t.notes?.trim() && !st.tasks.some((c) => c.parent_id === prev)) void st.deleteTask(prev);
      }, 800);
    }
  }, [id]);
  // While the sheet follows the finger, nothing under it scrolls (React's touch handlers cannot prevent that).
  const mounted = !!shown;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const hold = (e: TouchEvent) => {
      if (gesture.current?.active) e.preventDefault();
    };
    el.addEventListener("touchmove", hold, { passive: false });
    return () => el.removeEventListener("touchmove", hold);
  }, [mounted]);
  if (!shown) return null;

  /** Settles the sheet at `next` (a height, or closed), starting from where it is drawn now. */
  const glide = (next: boolean | "close") => {
    const el = ref.current;
    if (!el) return;
    el.classList.remove("is-pulling");
    if (next === "close") {
      el.style.transition = "transform 190ms cubic-bezier(0.2, 0.7, 0.3, 1)";
      el.style.transform = "translateY(100%)";
      select(null);
      return;
    }
    const from = el.getBoundingClientRect().top;
    flushSync(() => setFull(next));
    el.style.transition = "none";
    el.style.transform = "";
    const natural = el.getBoundingClientRect().top;
    el.style.transform = `translateY(${from - natural}px)`;
    void el.offsetHeight;
    el.style.transition = "";
    el.style.transform = "";
  };
  const onTouchStart = (e: React.TouchEvent) => {
    const target = e.target as HTMLElement;
    gesture.current = null;
    if (target.closest(".floating, .pop-panel") || holdMenu.isOpen()) return;
    // A field being written in keeps its touches (caret, selection); a field not in use can be pulled like the rest.
    const field = target.closest<HTMLElement>("input, textarea, [contenteditable='true'], .rich-view");
    const active = document.activeElement;
    if (field && active && (field === active || field.contains(active))) return;
    const inHead = !!target.closest(".m-grabber, .detail-head, .detail-bar");
    const t = e.touches[0];
    // Writing: a swipe down on the rows above the keyboard puts the keyboard away first.
    if (typing && inHead) {
      gesture.current = { x: t.clientX, y: t.clientY, lastY: t.clientY, lastT: Date.now(), v: 0, active: false, keyboard: true };
      return;
    }
    // A part that scrolls (a long description, many subtasks) keeps its moves, except a pull down from its top.
    // (Half open, a part only scrolls while being written in; otherwise it is a cut preview the sheet is pulled by.)
    const sec = target.closest<HTMLElement>(".detail-body");
    const scroller = sec && sec.scrollHeight > sec.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(sec).overflowY) ? sec : null;
    gesture.current = { x: t.clientX, y: t.clientY, lastY: t.clientY, lastT: Date.now(), v: 0, active: false, scroller };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const g = gesture.current;
    const el = ref.current;
    if (!g || !el) return;
    // A held or dragged subtask has the finger now.
    if (holdMenu.isOpen() || document.documentElement.classList.contains("is-touch-dragging")) {
      if (g.active) glide(full);
      gesture.current = null;
      return;
    }
    const t = e.touches[0];
    const dy = t.clientY - g.y;
    if (g.keyboard) {
      if (dy > 18 && dy > Math.abs(t.clientX - g.x)) {
        (document.activeElement as HTMLElement | null)?.blur();
        gesture.current = null;
      }
      return;
    }
    if (!g.active) {
      if (Math.abs(dy) < 8) return;
      if (Math.abs(t.clientX - g.x) > Math.abs(dy)) {
        gesture.current = null;
        return;
      }
      // Full screen: up is nothing to the sheet; a scrolled part scrolls.
      if ((full && dy < 0) || (g.scroller && (dy < 0 || g.scroller.scrollTop > 0))) {
        gesture.current = null;
        return;
      }
      g.active = true;
      el.classList.add("is-pulling");
    }
    const now = Date.now();
    g.v = (t.clientY - g.lastY) / Math.max(1, now - g.lastT);
    g.lastY = t.clientY;
    g.lastT = now;
    // Pulling past full height meets resistance.
    el.style.transform = `translateY(${full ? Math.max(0, dy) : dy < 0 ? dy * 0.6 : dy}px)`;
  };
  const onTouchEnd = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g?.active) return;
    const dy = g.lastY - g.y;
    if (!full) {
      if (dy < -50 || g.v < -0.5) {
        haptic("light");
        glide(true);
      } else if (dy > 80 || g.v > 0.6) glide("close");
      else glide(false);
    } else if (dy > innerHeight * 0.5 || (dy > 140 && g.v > 1.1)) glide("close");
    else if (dy > 90 || g.v > 0.6) glide(false);
    else glide(true);
  };
  const editing = (el: EventTarget | null) => !!(el as HTMLElement | null)?.closest?.("input, textarea, [contenteditable='true']");

  return (
    <>
      <div className={`m-scrim m-task-scrim ${closing ? "" : "is-open"}`} onClick={() => select(null)} />
      <div
        ref={ref}
        className={`m-task-sheet ${full ? "is-full" : ""} ${typing ? "is-typing" : ""} ${closing ? "is-closing" : ""}`}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        onFocusCapture={(e) => editing(e.target) && setTyping(true)}
        onBlurCapture={() => setTimeout(() => setTyping(editing(document.activeElement) && !!ref.current?.contains(document.activeElement)), 50)}
      >
        <div className="m-grabber" onClick={() => glide(!full)}>
          <i />
        </div>
        <TaskDetail key={shown.id} task={shown} variant="sheet" full={full} />
      </div>
    </>
  );
}
