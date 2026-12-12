import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { serverMarks } from "../lib/marks";
import { createPortal } from "react-dom";
import { useStore, type Anchor } from "../store";
import {
  MONTHS_LONG,
  WEEKDAYS,
  addDays,
  addMonths,
  deadlineCountdown,
  formatDateTime,
  pad,
  startOfMonth,
  startOfWeek,
  todayKey,
} from "../lib/dates";
import { horizonLabel, horizonWeek, thisWeek } from "../lib/horizon";
import { isMobile, openExternal } from "../lib/platform";
import { childLists, orderedLists } from "../lib/views";
import { describeRepeat } from "../lib/repeat";
import { RepeatPanel, dateForRule } from "./RepeatPicker";
import { richParts } from "../lib/rich";
import { locationLink, parseInline, type Inline } from "../lib/markdown";

// ---------- Icons ----------

// 16px grid, 1.4 stroke, round caps and joins, corner radius 1.8 on boxes.
// Every icon is built from straight lines, circles and rounded rectangles so
// the set stays geometric and even.
const PATHS: Record<string, ReactNode> = {
  list: <path d="M3 4.5h10M3 8h10M3 11.5h10" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.2 10.2 13.5 13.5" />
    </>
  ),
  board: (
    <>
      <rect x="2.5" y="2.5" width="3" height="11" rx="1.2" />
      <rect x="6.5" y="2.5" width="3" height="8" rx="1.2" />
      <rect x="10.5" y="2.5" width="3" height="5.5" rx="1.2" />
    </>
  ),
  timeline: <path d="M2.5 4.5h6M6 8h7.5M4 11.5h5" />,
  calendar: (
    <>
      <rect x="2.5" y="3.5" width="11" height="10" rx="1.8" />
      <path d="M2.5 6.8h11M5.5 2.2v2.6M10.5 2.2v2.6" />
    </>
  ),
  tasks: (
    <>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.8" />
      <path d="M5.3 8.1l1.9 1.9 3.6-3.9" />
    </>
  ),
  plus: <path d="M8 3v10M3 8h10" />,
  x: <path d="M4 4l8 8M12 4l-8 8" />,
  check: <path d="M3.5 8.5l3 3 6-7" />,
  chevron: <path d="M6 4l4 4-4 4" />,
  back: <path d="M10 3.5L5.5 8l4.5 4.5" />,
  clock: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 5v3l2 1.3" />
    </>
  ),
  // Target: the hard deadline. Flags belong to priorities.
  deadline: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <circle cx="8" cy="8" r="2.6" />
      <circle cx="8" cy="8" r=".6" fill="currentColor" />
    </>
  ),
  trash: <path d="M3 4.5h10M6.3 4.5V3.3h3.4v1.2M4.4 4.5l.6 8.1a1 1 0 0 0 1 .9h4a1 1 0 0 0 1-.9l.6-8.1" />,
  settings: <path d="M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6M10 3.4v3.2M6 9.4v3.2" />,
  sync: <path d="M13 6.5A5.2 5.2 0 0 0 3.6 5M3 9.5A5.2 5.2 0 0 0 12.4 11M3.2 2.6V5h2.4M12.8 13.4V11h-2.4" />,
  inbox: <path d="M2.5 9l1.5-5a.9.9 0 0 1 .9-.6h6.2a.9.9 0 0 1 .9.6l1.5 5v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 9h3l.8 1.5h3.4L10.5 9h3" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.7" />
      <path d="M8 1.9v1.3M8 12.8v1.3M1.9 8h1.3M12.8 8h1.3M3.7 3.7l.9.9M11.4 11.4l.9.9M12.3 3.7l-.9.9M4.6 11.4l-.9.9" />
    </>
  ),
  week: (
    <>
      <rect x="2.5" y="3.5" width="11" height="9" rx="1.8" />
      <path d="M6.2 3.5v9M9.8 3.5v9" />
    </>
  ),
  // The description's formatting bar.
  "fmt-text": <path d="M3.5 3.5h9M8 3.5v9" />,
  "fmt-h1": <path d="M2.5 3.5v9M7.5 3.5v9M2.5 8h5M10.6 9.2l1.6-1.2v4.5" />,
  "fmt-h2": <path d="M2.5 3.5v9M7.5 3.5v9M2.5 8h5M10.3 9.1a1.4 1.4 0 0 1 2.7.5c0 1.3-2.8 2-2.8 2.9h2.9" />,
  "fmt-h3": <path d="M2.5 3.5v9M7.5 3.5v9M2.5 8h5M10.4 8.3h2.6l-1.4 1.6a1.3 1.3 0 1 1-1.3 2" />,
  "fmt-ul": (
    <>
      <path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h7" />
      <circle cx="3.2" cy="4.5" r=".8" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="8" r=".8" fill="currentColor" stroke="none" />
      <circle cx="3.2" cy="11.5" r=".8" fill="currentColor" stroke="none" />
    </>
  ),
  "fmt-ol": <path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h7M2.6 3.6l.9-.6v3M2.5 9.3a.9.9 0 0 1 1.7.4c0 .7-1.7 1.2-1.7 1.9h1.8" />,
  "fmt-quote": <path d="M3.5 3.5v9M6.5 5h7M6.5 8h7M6.5 11h4.5" />,
  "fmt-b": <path d="M5 3.2h3.4a2.3 2.3 0 0 1 0 4.6H5zM5 7.8h3.9a2.5 2.5 0 0 1 0 5H5z" />,
  "fmt-i": <path d="M7 3.2h5M4 12.8h5M9.5 3.2l-3 9.6" />,
  "fmt-s": <path d="M11.2 4.6c-.5-.9-1.7-1.5-3.2-1.5-1.9 0-3.3.9-3.3 2.3 0 1.1.8 1.8 2.2 2.2M2.8 8h10.4M5 11.3c.5 1 1.7 1.6 3.2 1.6 2 0 3.4-.9 3.4-2.4 0-.5-.2-1-.5-1.3" />,
  "fmt-u": <path d="M4.8 3v4.7a3.2 3.2 0 0 0 6.4 0V3M3.8 13.3h8.4" />,
  link: <path d="M6.8 9.2a2.5 2.5 0 0 0 3.6 0l2-2a2.5 2.5 0 0 0-3.6-3.6l-.6.6M9.2 6.8a2.5 2.5 0 0 0-3.6 0l-2 2a2.5 2.5 0 0 0 3.6 3.6l.6-.6" />,
  // Week numbers: a calendar with a lane on its right.
  weeknum: (
    <>
      <rect x="2.5" y="3.5" width="11" height="10" rx="1.8" />
      <path d="M2.5 6.8h11M10.5 6.8v6.7M5.5 2.2v2.6" />
    </>
  ),
  // Puts the keyboard away: a keyboard over a chevron.
  kbdown: (
    <>
      <rect x="2" y="2.5" width="12" height="7.5" rx="1.6" />
      <path d="M4.6 5h.01M7 5h.01M9.4 5h.01M11.6 5h.01M5.5 7.6h5M6 12.2l2 1.6 2-1.6" />
    </>
  ),
  // The phone's floating task list: a bubble with lines.
  bubble: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="2.6" />
      <path d="M5.4 6.4h5.2M5.4 9.6h3.4" />
    </>
  ),
  // A place: the map pin of location pills.
  place: (
    <>
      <path d="M8 14s4.6-4.1 4.6-7.6a4.6 4.6 0 0 0-9.2 0C3.4 9.9 8 14 8 14z" />
      <circle cx="8" cy="6.4" r="1.6" />
    </>
  ),
  // This Week: a calendar with one week's row as a band.
  horizon: (
    <>
      <rect x="2.5" y="3.5" width="11" height="10" rx="1.8" />
      <path d="M2.5 6.8h11M5.5 2.2v2.6M10.5 2.2v2.6" />
      <rect x="4.7" y="8.9" width="6.6" height="2.4" rx="1.2" />
    </>
  ),
  layers: <path d="M8 2.5L2.5 5.5 8 8.5l5.5-3zM2.5 8.5L8 11.5l5.5-3M2.5 11L8 14l5.5-3" />,
  done: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M5.6 8.2l1.7 1.7 3.2-3.5" />
    </>
  ),
  dots: (
    <>
      <circle cx="3.5" cy="8" r=".9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r=".9" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r=".9" fill="currentColor" stroke="none" />
    </>
  ),
  sort: <path d="M4.5 3v10M2.5 11l2 2 2-2M9 4h4.5M9 8h3.2M9 12h2" />,
  pin: <path d="M6 2.5h4l-.5 3.8 2 2.2H4.5l2-2.2zM8 8.5v5" />,
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
      <path d="M10.5 3.6v-.1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.1" />
    </>
  ),
  ban: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M4.1 11.9l7.8-7.8" />
    </>
  ),
  move: (
    <>
      <path d="M2.5 5.2a1.3 1.3 0 0 1 1.3-1.3h2.6l1.3 1.4h4.5a1.3 1.3 0 0 1 1.3 1.3v5.1a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3z" />
      <path d="M6.3 9.1h3.4M8.5 7.8l1.3 1.3-1.3 1.3" />
    </>
  ),
  subtask: (
    <>
      <path d="M3.5 3v6.2a1.3 1.3 0 0 0 1.3 1.3H7M3.5 5.5H7" />
      <rect x="8.5" y="4" width="5" height="3" rx="1" />
      <rect x="8.5" y="9" width="5" height="3" rx="1" />
    </>
  ),
  edit: <path d="M3 13l.6-2.8 7.2-7.2 2.2 2.2-7.2 7.2zM9.6 4.2l2.2 2.2" />,
  undo: <path d="M4.5 6.5h6a3 3 0 0 1 0 6H7M6.5 4.5l-2 2 2 2" />,
  expand: <path d="M9.5 3h3.5v3.5M6.5 13H3V9.5M13 3L9 7M3 13l4-4" />,
  arrowup: <path d="M8 13V3.5M4.2 7.3L8 3.5l3.8 3.8" />,
  arrowdown: <path d="M8 3v9.5M4.2 8.7L8 12.5l3.8-3.8" />,
  minus: <path d="M3.5 8h9" />,
  download: <path d="M8 2.5v7.5M5 7.2l3 3 3-3M3 13.2h10" />,
  upload: <path d="M8 10.5V3M5 5.8l3-3 3 3M3 13.2h10" />,
  winmin: <path d="M4 8h8" />,
  winmax: <rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1" />,
  lines: <path d="M3 4.5h10M3 8h10M3 11.5h6.5" />,
  // A list's sections and modules: a module's block over section lines.
  sections: (
    <>
      <rect x="2.5" y="2.5" width="11" height="5" rx="1.8" />
      <path d="M2.5 10.5h11M2.5 13.5h7" />
    </>
  ),
  // A handle to drag a row by.
  grip: <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" />,
  // Chevrons together (fold all) and apart (unfold all).
  foldall: <path d="M5 2.5l3 3 3-3M5 13.5l3-3 3 3" />,
  unfoldall: <path d="M5 5.5l3-3 3 3M5 10.5l3 3 3-3" />,
  select: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M5.6 8.1l1.7 1.7 3.1-3.4" />
    </>
  ),
  notes: (
    <>
      <rect x="3" y="2.5" width="10" height="11" rx="1.8" />
      <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
    </>
  ),
  window: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.8" />
      <path d="M2.5 6h11" />
    </>
  ),
  repeat: (
    <>
      <path d="M2.8 7.4V6.6a2.3 2.3 0 0 1 2.3-2.3h7.6" />
      <path d="M11 2.4l1.9 1.9L11 6.2" />
      <path d="M13.2 8.6v.8a2.3 2.3 0 0 1-2.3 2.3H3.3" />
      <path d="M5 13.6l-1.9-1.9L5 9.8" />
    </>
  ),
};

// 20px grid with a 1.25 stroke: for icons shown larger (menus, toolbar
// toggles). Same corner radius (2.2 here, 1.8 at 16 px) as the 16 px set.
const PATHS20: Record<string, ReactNode> = {
  today: (
    <>
      <circle cx="10" cy="10" r="3.2" />
      <path d="M10 2.6v1.5M10 15.9v1.5M2.6 10h1.5M15.9 10h1.5M4.8 4.8l1 1M14.2 14.2l1 1M15.2 4.8l-1 1M5.8 14.2l-1 1" />
    </>
  ),
  tomorrow: <path d="M2.8 15.2h14.4M6 15.2a4 4 0 0 1 8 0M10 3.2v4M8.3 4.9L10 3.2l1.7 1.7M4.4 10.4l1.1.9M15.6 10.4l-1.1.9" />,
  nextweek: (
    <>
      <rect x="3.2" y="4.4" width="13.6" height="12" rx="2.2" />
      <path d="M3.2 7.9h13.6M7 2.9v2.8M13 2.9v2.8M6.6 12.3h2.6M7.9 11v2.6M11.2 10.6h2.6l-1.7 3.8" />
    </>
  ),
  thisweek: (
    <>
      <rect x="3.2" y="4.4" width="13.6" height="12" rx="2.2" />
      <path d="M3.2 7.9h13.6M7 2.9v2.8M13 2.9v2.8" />
      <rect x="5.7" y="10.6" width="8.6" height="3" rx="1.5" />
    </>
  ),
  pickdate: (
    <>
      <rect x="3.2" y="4.4" width="13.6" height="12" rx="2.2" />
      <path d="M3.2 7.9h13.6M7 2.9v2.8M13 2.9v2.8" />
      <circle cx="7" cy="11" r=".75" fill="currentColor" stroke="none" />
      <circle cx="10" cy="11" r=".75" fill="currentColor" stroke="none" />
      <circle cx="13" cy="11" r=".75" fill="currentColor" stroke="none" />
      <circle cx="7" cy="13.8" r=".75" fill="currentColor" stroke="none" />
      <circle cx="10" cy="13.8" r=".75" fill="currentColor" stroke="none" />
    </>
  ),
  sidebar: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2.2" />
      <path d="M8 4v12" />
    </>
  ),
  // Editing in the side pane: a window with a panel on its right.
  editpane: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2.2" />
      <path d="M12 4v12" />
    </>
  ),
  // Editing in a popup: a window with a small card floating in its lower right.
  editpopup: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2.2" />
      <rect x="9" y="8.5" width="5.5" height="5" rx="1.1" />
    </>
  ),
};

/** Priority flag: filled in the priority colour, outlined for none. */
export function Flag({ priority, size = 16 }: { priority: number; size?: number }) {
  return (
    <svg className={`icon flag-icon fp${priority}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 14V2.5M4 3h7.5l-1.8 2.6L11.5 8H4" fill={priority ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const big = name in PATHS20;
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox={big ? "0 0 20 20" : "0 0 16 16"}
      fill="none"
      stroke="currentColor"
      strokeWidth={big ? 1.25 : 1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {big ? PATHS20[name] : PATHS[name]}
    </svg>
  );
}

// ---------- Presence (lets things fade out before they unmount) ----------

/**
 * Keeps showing the last non-null value for `ms` after it turns null, and
 * reports that it is closing, so panels can play an exit animation.
 */
export function usePresence<T>(value: T | null, ms = 140): [T | null, boolean] {
  const open = value !== null;
  const last = useRef<T | null>(value);
  const wasOpen = useRef(open);
  const [closing, setClosing] = useState(false);
  if (open) last.current = value;
  // Switch to "closing" in the same render the value disappears, so the
  // panel never unmounts for a frame.
  if (!open && wasOpen.current && !closing && last.current !== null) setClosing(true);
  if (open && closing) setClosing(false);
  wasOpen.current = open;
  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => {
      last.current = null;
      setClosing(false);
    }, ms);
    return () => clearTimeout(t);
  }, [closing, ms]);
  if (open) return [value, false];
  return closing ? [last.current, true] : [null, false];
}

// ---------- Popover ----------

/**
 * A button that opens a floating panel. The panel lives at the top of the
 * page (so scrolling containers cannot clip it), opens below the trigger or
 * above it when there is no room, and closes on outside press or Escape.
 */
/** Text on one line that fades out at its end when it does not fit (instead of a hard cut or "…"). */
/** A name that fades out at its right edge when cut. With `floor`, the flex item it sits in (its `.pop`)
 *  never squeezes it below that many pixels (or below its own width, if shorter). */
export function FadeText({ children, className = "", floor }: { children: ReactNode; className?: string; floor?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const range = document.createRange();
    const item = floor ? el.closest<HTMLElement>(".pop") : null;
    const check = () => {
      if (item) {
        // Everything but the name (padding, dot, arrows) stays the same width however much the name is cut.
        range.selectNodeContents(el);
        const own = range.getBoundingClientRect().width;
        const chrome = item.getBoundingClientRect().width - el.getBoundingClientRect().width;
        item.style.minWidth = `${chrome + Math.min(own, floor!)}px`;
      }
      setOver(el.scrollWidth > el.clientWidth + 1);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children, floor]);
  return (
    <span ref={ref} className={`fade-text ${over ? "is-over" : ""} ${className}`}>
      {children}
    </span>
  );
}

let probe: HTMLElement | null = null;
/** The screen's safe-area insets (status bar, home indicator) in pixels. */
export function safeInsets(): { top: number; bottom: number } {
  if (!probe) {
    probe = document.createElement("div");
    probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)";
    document.body.appendChild(probe);
  }
  const cs = getComputedStyle(probe);
  return { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
}

export function Popover({
  trigger,
  children,
  align = "left",
  className = "",
  title,
  prefer = "below",
}: {
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  className?: string;
  title?: string;
  prefer?: "below" | "above";
}) {
  const [open, setOpen] = useState(false);
  const [shown, closing] = usePresence(open ? true : null, 110);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // Placed once: from then on it may glide to a new place (the phone's keyboard).
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (!pos) return setPlaced(false);
    const f = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(f);
  }, [!!pos]);

  const place = () => {
    const t = ref.current?.getBoundingClientRect();
    const el = panel.current;
    if (!t || !el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 6;
    const m = 8;
    // Never under the status bar or the home indicator.
    const safe = safeInsets();
    const mt = Math.max(m, safe.top + 6);
    const mb = Math.max(m, safe.bottom);
    const below = t.bottom + gap;
    const above = t.top - gap - h;
    const fitsBelow = below + h <= innerHeight - mb;
    const fitsAbove = above >= mt;
    let top = prefer === "above" ? (fitsAbove || !fitsBelow ? above : below) : fitsBelow || !fitsAbove ? below : above;
    top = Math.max(mt, Math.min(innerHeight - h - mb, top));
    let left = align === "right" ? t.right - w : t.left;
    left = Math.max(m, Math.min(innerWidth - w - m, left));
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  };
  useLayoutEffect(() => {
    if (shown && !closing) place();
  });
  // Content that grows inside the panel (the time columns) moves it back on screen.
  useEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shown]);
  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onScroll = (e: Event) => {
      if (!panel.current?.contains(e.target as Node)) place();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    // A desktop window resized: the menu goes. On the phone a resize is the keyboard coming
    // or going (a search field in the menu): the menu stays, moving with it.
    const onResize = () => (isMobile ? place() : setOpen(false));
    window.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <div className={`pop ${className}`} ref={ref}>
      <button type="button" className={`pop-trigger ${open ? "is-open" : ""}`} title={title} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {shown &&
        createPortal(
          <div
            className={`pop-panel layer ${closing ? "is-closing" : ""} ${placed ? "is-placed" : ""}`}
            ref={panel}
            style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? undefined : "hidden" }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * Choosing a task's list: a search field, then Inbox and the lists in the
 * sidebar's order. Lists with sublists fold; they start folded as in the
 * sidebar, and folding here leaves the sidebar as it is. Typing shows the
 * matching lists (with their parents' names); Enter takes the first.
 */
export function ListChooser({
  current,
  onPick,
  title,
  only,
}: {
  current: string | null;
  onPick: (id: string | null) => void;
  title?: ReactNode;
  /** Only the lists of one server (or space); no Inbox then. */
  only?: string;
}) {
  const allLists = useStore((s) => s.lists);
  const lists = useMemo(() => (only === undefined ? allLists : allLists.filter((l) => (l.origin ?? "") === only)), [allLists, only]);
  const [q, setQ] = useState("");
  // Desktop: typing goes straight into the search (once the menu is in place: a hidden field takes no focus).
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isMobile) return;
    const f = requestAnimationFrame(() => requestAnimationFrame(() => input.current?.focus({ preventScroll: true })));
    return () => cancelAnimationFrame(f);
  }, []);
  const [folded, setFolded] = useState(() => new Set(lists.filter((l) => l.collapsed).map((l) => l.id)));
  const query = q.trim().toLowerCase();
  const rows = useMemo(() => {
    const all = orderedLists(lists);
    if (query) {
      const byId = new Map(lists.map((l) => [l.id, l]));
      const path = (l: (typeof all)[number]) => {
        const names = [l.name];
        for (let p = l.parent_id ? byId.get(l.parent_id) : undefined; p; p = p.parent_id ? byId.get(p.parent_id) : undefined) names.unshift(p.name);
        return names.join(" › ");
      };
      return all.filter((l) => l.name.toLowerCase().includes(query)).map((l) => ({ ...l, depth: 0, label: path(l), kids: false }));
    }
    const out: ((typeof all)[number] & { label: string; kids: boolean })[] = [];
    const hidden = new Set<string>();
    for (const l of all) {
      if (l.parent_id && (hidden.has(l.parent_id) || folded.has(l.parent_id))) {
        hidden.add(l.id);
        continue;
      }
      out.push({ ...l, label: l.name, kids: childLists(lists, l.id).length > 0 });
    }
    return out;
  }, [lists, query, folded]);
  const inbox = only === undefined && (!query || "inbox".includes(query));
  const fold = (id: string) =>
    setFolded((f) => {
      const n = new Set(f);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  return (
    <div className="menu list-chooser">
      {title}
      <label className="lc-search">
        <Icon name="search" size={14} />
        <input
          ref={input}
          value={q}
          placeholder="Search lists"
          enterKeyHint="go"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (rows[0]) onPick(rows[0].id);
            else if (inbox) onPick(null);
          }}
        />
      </label>
      <div className="lc-list menu-scroll">
        {inbox && (
          <button type="button" className={`menu-item lc-row ${!current ? "is-active" : ""}`} style={{ paddingLeft: 6 }} onClick={() => onPick(null)}>
            <span className="lc-twist" />
            <span className="lc-mark">
              <Icon name="inbox" size={14} />
            </span>
            <span className="lc-name">Inbox</span>
            {!current && <Icon name="check" size={14} />}
          </button>
        )}
        {rows.map((l) => (
          <button key={l.id} type="button" className={`menu-item lc-row ${l.id === current ? "is-active" : ""}`} style={{ paddingLeft: 6 + l.depth * 16 }} onClick={() => onPick(l.id)}>
            {l.kids ? (
              <span
                role="button"
                aria-label={folded.has(l.id) ? "Show sublists" : "Hide sublists"}
                className={`lc-twist twist ${folded.has(l.id) ? "" : "is-open"}`}
                // Folding keeps the typing in the search field.
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  fold(l.id);
                }}
              >
                <Icon name="chevron" size={12} />
              </span>
            ) : (
              <span className="lc-twist" />
            )}
            <span className="lc-mark">
              <i className="dot" style={{ background: l.color }} />
            </span>
            <span className="lc-name">{l.label}</span>
            {l.id === current && <Icon name="check" size={14} />}
          </button>
        ))}
        {!rows.length && !inbox && <div className="lc-empty">No list called “{q.trim()}”</div>}
      </div>
    </div>
  );
}

export function MenuItem({
  children,
  onClick,
  active,
  danger,
  check = true,
}: {
  children: ReactNode;
  onClick: () => void;
  active?: boolean;
  danger?: boolean;
  /** Show a tick for the active item. */
  check?: boolean;
}) {
  return (
    <button type="button" className={`menu-item ${active ? "is-active" : ""} ${danger ? "is-danger" : ""}`} onClick={onClick}>
      <span className="menu-label">{children}</span>
      {active && check && <Icon name="check" size={14} />}
    </button>
  );
}

/** Menu row with an on/off switch that does not close the menu. */
export function ToggleItem({ children, on, onToggle }: { children: ReactNode; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="menu-item" role="switch" aria-checked={on} onClick={onToggle}>
      <span className="menu-label">{children}</span>
      <i className={`switch ${on ? "is-on" : ""}`} />
    </button>
  );
}

// ---------- Checkbox ----------

export function Check({
  done,
  priority,
  onToggle,
  wontDo,
}: {
  done: boolean;
  priority: number;
  onToggle: () => void;
  wontDo?: boolean;
}) {
  return (
    <button
      type="button"
      className={`check p${priority} ${done ? "is-done" : ""}`}
      aria-label={done ? "Mark as open" : "Mark as done"}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {done && <Icon name={wontDo ? "x" : "check"} size={11} />}
    </button>
  );
}

// ---------- Links in text ----------

const openLink = (href: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  void openExternal(href);
};

/** Inline markdown (bold, italic, struck, underlined, links, locations), as a description's preview shows it. */
function InlineNodes({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.t) {
          case "text":
            return <Fragment key={i}>{n.text}</Fragment>;
          case "link":
            return (
              <a key={i} className="link" href={n.href} title={n.href} draggable={false} onMouseDown={(e) => e.stopPropagation()} onClick={openLink(n.href)}>
                {n.text}
              </a>
            );
          case "loc":
            return <LocationPill key={i} place={n.place} text={n.text} />;
          default: {
            const Tag = n.t;
            return (
              <Tag key={i}>
                <InlineNodes nodes={n.kids} />
              </Tag>
            );
          }
        }
      })}
    </>
  );
}

/** A place in a description: a pill with a pin that opens Google Maps there. */
export function LocationPill({ place, text }: { place: string; text: string }) {
  return (
    <a
      className="loc-pill"
      href={locationLink(place)}
      title={`Open “${place}” in Google Maps`}
      draggable={false}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={openLink(locationLink(place))}
    >
      <Icon name="place" size={12} />
      <span>{text}</span>
    </a>
  );
}

/**
 * Text with clickable URLs and [markdown](links). Clicking a link never selects the task.
 * `format`: also bold, italic, struck, underlined and locations (a description's line).
 */
export function Rich({ text, format = false }: { text: string; format?: boolean }) {
  if (format) return <InlineNodes nodes={parseInline(text)} />;
  return (
    <>
      {richParts(text).map((p, i) =>
        p.href ? (
          <a
            key={i}
            className="link"
            href={p.href}
            title={p.href}
            draggable={false}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void openExternal(p.href!);
            }}
          >
            {p.text}
          </a>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}

// ---------- Date and time picking ----------

export function MiniCalendar({
  value,
  onPick,
  min,
  range,
}: {
  value: string | null;
  onPick: (key: string) => void;
  /** Days before this cannot be picked (an end date before its start). */
  min?: string | null;
  /** Days of the task's span, tinted. */
  range?: [string, string] | null;
}) {
  const today = todayKey();
  const [month, setMonth] = useState(startOfMonth(value ?? today));
  const first = startOfWeek(month);
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const [y, m] = month.split("-").map(Number);
  return (
    <div className="mini-cal">
      <div className="mini-cal-head">
        <span className="mini-cal-title">
          {MONTHS_LONG[m - 1]} {y}
        </span>
        <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}>
          <span className="flip"><Icon name="chevron" size={14} /></span>
        </button>
        <button type="button" className="icon-btn" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}>
          <Icon name="chevron" size={14} />
        </button>
      </div>
      <div className="mini-cal-grid">
        {WEEKDAYS.map((w) => (
          <span key={w} className="mini-cal-dow">{w.slice(0, 2)}</span>
        ))}
        {days.map((d, i) => {
          // A span is one band: rounded where it starts and ends, and where a week row breaks it.
          const inRange = !!range && range[1] > range[0] && d >= range[0] && d <= range[1];
          const band = inRange ? `in-range ${d === range![0] || i % 7 === 0 ? "band-start" : ""} ${d === range![1] || i % 7 === 6 ? "band-end" : ""}` : "";
          return (
            <button
              type="button"
              key={d}
              className={`mini-cal-day ${d.slice(0, 7) !== month.slice(0, 7) ? "is-out" : ""} ${d === today ? "is-today" : ""} ${d === value ? "is-selected" : ""} ${band}`}
              disabled={!!min && d < min}
              onClick={() => onPick(d)}
            >
              <span>{+d.slice(8)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const MINUTES = [0, 15, 30, 45];

/** Hour and quarter-hour columns, styled like the rest of the app. */
function TimeColumns({ time, onPick, side }: { time: string | null; onPick: (t: string) => void; side: "right" | "left" | "below" }) {
  const [h, m] = time ? time.split(":").map(Number) : [null, null];
  const hours = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Start around the chosen hour, or the working morning.
    const el = hours.current;
    const row = (el?.firstElementChild as HTMLElement | null)?.offsetHeight ?? 28;
    if (el) el.scrollTop = Math.max(0, ((h ?? 9) - 2) * (row + 2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className={`time-cols is-${side}`}>
      <div className="time-col" ref={hours}>
        {Array.from({ length: 24 }, (_, i) => (
          <button type="button" key={i} className={`time-cell ${i === h ? "is-selected" : ""}`} onClick={() => onPick(`${pad(i)}:${pad(m ?? 0)}`)}>
            {pad(i)}
          </button>
        ))}
      </div>
      <div className="time-col time-col-min">
        {MINUTES.map((x) => (
          <button type="button" key={x} className={`time-cell ${x === m ? "is-selected" : ""}`} onClick={() => onPick(`${pad(h ?? 9)}:${pad(x)}`)}>
            :{pad(x)}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Quick picks, month grid and an optional time. Used by the date fields and
 * the right-click menu.
 */
export function DatePickerPanel({
  date,
  time,
  onChange,
  onDone,
  min,
  range,
  picks,
  repeat,
  onRepeat,
  horizon,
  onHorizon,
  clearLabel = "Clear",
}: {
  date: string | null;
  time: string | null;
  onChange: (date: string | null, time: string | null) => void;
  /** With `onHorizon`, the top offers This Week (a horizon instead of a day) in place of the quick picks. */
  horizon?: string | null;
  onHorizon?: (horizon: string | null) => void;
  /** The last pill in the footer, which takes the date away. */
  clearLabel?: string;
  /** Called after a day was picked or the value cleared. */
  onDone: () => void;
  min?: string | null;
  range?: [string, string] | null;
  /** Quick picks above the calendar (default: today, tomorrow, next week). */
  picks?: [string, string][];
  /** The task's repeat rule; with `onRepeat` the footer offers Repeat beside the time. */
  repeat?: string | null;
  onRepeat?: (repeat: string | null) => void;
}) {
  const today = todayKey();
  const [open, setOpen] = useState<{ what: "time" | "repeat"; side: "right" | "left" | "below" } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const pick = (d: string) => {
    onChange(d, time);
    onDone();
  };
  // The time columns and the repeat choices float beside the panel, on whichever side has room.
  const toggle = (what: "time" | "repeat") => {
    if (open?.what === what) return setOpen(null);
    const r = box.current?.getBoundingClientRect();
    const need = what === "time" ? 130 : 272;
    setOpen({ what, side: !r ? "below" : r.right + need <= innerWidth ? "right" : r.left - need >= 0 ? "left" : "below" });
  };
  const setRepeat = (r: string | null) => {
    const d = dateForRule(r, date);
    if (d !== date) onChange(d, time);
    onRepeat?.(r);
  };
  const quick = picks ?? [
    ["Today", today],
    ["Tomorrow", addDays(today, 1)],
    ["Next week", addDays(today, 7)],
  ];
  const week = thisWeek(today);
  return (
    <div className={`date-pop ${onRepeat ? "has-repeat" : ""}`} ref={box}>
      {onHorizon ? (
        <div className="quick-picks">
          <button
            type="button"
            className={`week-pick ${horizon === week && !date ? "is-active" : ""}`}
            onClick={() => {
              onHorizon(week);
              onDone();
            }}
          >
            <Icon name="horizon" size={15} />
            This week
          </button>
        </div>
      ) : (
        <div className="quick-picks">
          {quick.map(([label, d]) => (
            <button type="button" key={label} className="chip-btn" disabled={!!min && d < min} onClick={() => pick(d)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <MiniCalendar value={date} onPick={pick} min={min} range={range} />
      <div className="date-pop-foot">
        <span className={`foot-pill ${time ? "" : "is-empty"} ${open?.what === "time" ? "is-open" : ""}`}>
          <button type="button" className="time-trigger" onClick={() => toggle("time")}>
            <Icon name="clock" size={14} />
            {time ?? "Add time"}
          </button>
          {time && (
            <button type="button" className="pill-x" title="Remove the time" aria-label="Remove the time" onClick={() => onChange(date, null)}>
              <Icon name="x" size={10} />
            </button>
          )}
        </span>
        {onRepeat && (
          <span className={`foot-pill is-repeat ${repeat ? "" : "is-empty"} ${open?.what === "repeat" ? "is-open" : ""}`} title={repeat ? describeRepeat(repeat, date, true) : undefined}>
            <button type="button" className="repeat-trigger" onClick={() => toggle("repeat")}>
              <Icon name="repeat" size={14} />
              <span className="pill-text">{repeat ? describeRepeat(repeat, date) : "Repeat"}</span>
            </button>
            {repeat && (
              <button type="button" className="pill-x" title="Do not repeat" aria-label="Do not repeat" onClick={() => setRepeat(null)}>
                <Icon name="x" size={10} />
              </button>
            )}
          </span>
        )}
        <button
          type="button"
          className="foot-pill is-clear"
          disabled={!date && !horizonWeek(horizon)}
          onClick={() => {
            if (date) onChange(null, null);
            if (horizon) onHorizon?.(null);
            // No date, no series.
            if (repeat) onRepeat?.(null);
            onDone();
          }}
        >
          {clearLabel}
        </button>
      </div>
      {open?.what === "time" && <TimeColumns side={open.side} time={time} onPick={(t) => onChange(date ?? min ?? today, t)} />}
      {open?.what === "repeat" && <RepeatPanel side={open.side} value={repeat ?? null} base={date ?? today} onChange={setRepeat} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function DateField({
  date,
  time,
  onChange,
  placeholder,
  tone,
  icon = "calendar",
  align,
  ghost,
  className = "",
  repeat,
  onRepeat,
  horizon,
  onHorizon,
  clearLabel,
}: {
  date: string | null;
  time: string | null;
  onChange: (date: string | null, time: string | null) => void;
  clearLabel?: string;
  /** A horizon (This Week) the field shows while there is no date, and offers in its picker. */
  horizon?: string | null;
  onHorizon?: (horizon: string | null) => void;
  /** Offers the repeat choices beside the time; the trigger shows the repeat mark once set. */
  repeat?: string | null;
  onRepeat?: (repeat: string | null) => void;
  placeholder: string;
  tone?: "signal" | "overdue";
  icon?: string;
  align?: "left" | "right";
  /** Borderless text style, used in the editor header. */
  ghost?: boolean;
  className?: string;
}) {
  const today = todayKey();
  const weekSet = !date && !!horizonWeek(horizon);
  return (
    <Popover
      align={align}
      className={`date-field ${className}`}
      trigger={
        <span className={`date-trigger ${date || weekSet ? "" : "is-empty"} ${tone ? `tone-${tone}` : ""} ${ghost ? "is-ghost" : ""}`}>
          {icon && <Icon name={!date && weekSet ? "horizon" : icon} size={14} />}
          <span>{date ? formatDateTime(date, time, today) : weekSet ? horizonLabel(horizon, today) : placeholder}</span>
          {repeat && date && (
            <span className="repeat-mark" title={describeRepeat(repeat, date, true)}>
              <Icon name="repeat" size={12} />
            </span>
          )}
        </span>
      }
    >
      {(close) => <DatePickerPanel date={date} time={time} onChange={onChange} onDone={close} repeat={repeat} onRepeat={onRepeat} horizon={horizon} onHorizon={onHorizon} clearLabel={clearLabel} />}
    </Popover>
  );
}

/**
 * The hard deadline in an editor header: just the hourglass while unset; the
 * date and the days left in the signal colour once set.
 */
export function DeadlineField({
  date,
  time,
  open = true,
  onChange,
}: {
  date: string | null;
  time: string | null;
  /** The task is still open (shows the countdown). */
  open?: boolean;
  onChange: (date: string | null, time: string | null) => void;
}) {
  const today = todayKey();
  const over = open && date !== null && date < today;
  return (
    <Popover
      align="right"
      className="deadline-field"
      title={date ? `Deadline ${formatDateTime(date, time, today)}` : "Add deadline"}
      trigger={
        date ? (
          <span className={`dl-trigger ${over ? "is-over" : ""}`}>
            <Icon name="deadline" size={14} />
            <span>{formatDateTime(date, time, today)}</span>
            {open && <em>{deadlineCountdown(date, today)}</em>}
          </span>
        ) : (
          <span className="icon-btn dl-empty">
            <Icon name="deadline" size={16} />
          </span>
        )
      }
    >
      {(close) => (
        <>
          <span className="cm-label dl-label">Deadline</span>
          <DatePickerPanel date={date} time={time} onChange={onChange} onDone={close} />
        </>
      )}
    </Popover>
  );
}

/** Small inline text input that commits on Enter and cancels on Escape or blur. */
export function InlineInput({
  initial = "",
  placeholder,
  onCommit,
  onCancel,
  className = "",
}: {
  initial?: string;
  placeholder?: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
  className?: string;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = value.trim();
    if (commit && v) onCommit(v);
    else onCancel();
  };
  return (
    <input
      autoFocus
      className={`inline-input ${className}`}
      value={value}
      placeholder={placeholder}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") {
          e.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}

// ---------- Floating panel ----------

/**
 * A panel attached to a rectangle on screen (a card, a calendar entry, a
 * right-click position). Opens beside the anchor, flips to the other side when
 * there is no room, and closes on an outside press or Escape. While `closing`
 * it fades out and ignores input.
 */
export function FloatingPanel({
  anchor,
  onClose,
  children,
  className = "",
  placement = "side",
  closing = false,
}: {
  anchor: Anchor;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  placement?: "side" | "below";
  closing?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const place = () => {
    const el = ref.current;
    if (!el || closing) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const gap = 8;
    let left: number;
    let top: number;
    if (placement === "below") {
      left = anchor.x;
      top = anchor.y + anchor.h;
      if (top + h > innerHeight - gap) top = Math.max(gap, anchor.y - h);
    } else {
      left = anchor.x + anchor.w + gap;
      if (left + w > innerWidth - gap) left = anchor.x - w - gap;
      if (left < gap) left = Math.max(gap, Math.min(innerWidth - w - gap, anchor.x));
      top = anchor.y - 12;
    }
    // Never under the status bar (or a notch) or the home indicator.
    const safe = safeInsets();
    const minTop = Math.max(gap, safe.top + 6);
    const maxBottom = innerHeight - Math.max(gap, safe.bottom);
    if (placement === "below" && top + h > maxBottom) top = anchor.y - h;
    left = Math.max(gap, Math.min(innerWidth - w - gap, left));
    top = Math.max(minTop, Math.min(maxBottom - h, top));
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  };
  useLayoutEffect(place);
  useEffect(() => {
    const el = ref.current;
    if (!el || closing) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing, anchor.x, anchor.y]);
  useEffect(() => {
    if (closing) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      // Presses inside another floating layer (a menu opened from here) don't close this one.
      if (!ref.current?.contains(t) && !t.closest(".floating, .layer")) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose, closing]);
  return (
    <div
      ref={ref}
      className={`floating ${className} ${closing ? "is-closing" : ""}`}
      // Transparent, not hidden, for the first frame so fields inside can take focus.
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? undefined : 0 }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}

export { serverMarks };

/** Which server a list lives on, as a small mark (shown when there is more than one server). */
export function ServerMark({ id }: { id: string | undefined }) {
  const servers = useStore((s) => s.servers);
  const marks = useMemo(() => serverMarks(servers), [servers]);
  const server = servers.find((x) => x.id === id);
  if (servers.length < 2 || !server) return null;
  return (
    <i className="server-mark" title={`On ${server.name}`}>
      {marks.get(server.id)}
    </i>
  );
}
