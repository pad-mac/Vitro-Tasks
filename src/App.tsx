import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as RMouseEvent } from "react";
import { CalendarView, EditModeToggle } from "./components/CalendarView";
import { ContextMenu } from "./components/ContextMenu";
import { HoldMenu } from "./components/HoldMenu";
import { DeleteAsk } from "./components/DeleteAsk";
import { IcsAsk } from "./components/IcsAsk";
import { ModuleSetup, SectionsButton } from "./components/Modules";
import { KanbanView } from "./components/KanbanView";
import { ListView } from "./components/ListView";
import { ListBubble, MobileAdd, MobileBar, MobileTaskSheet, useEdgeSwipe, useTouchGestures } from "./components/Mobile";
import { SelectBar, SelectHead, UndoButton } from "./components/Select";
import { PaneKey, ViewDot, usePaneDrop } from "./components/tasks";
import { setBackdrop } from "./lib/backdrop";
import { watchPress } from "./lib/press";
import { Settings } from "./components/Settings";
import { SMART_ICONS, Sidebar } from "./components/Sidebar";
import { Composer, TaskDetail, TaskPopup } from "./components/TaskDetail";
import { TimelineView } from "./components/TimelineView";
import { EmptyTrashButton, TrashView } from "./components/TrashView";
import { Icon, MenuItem, Popover, usePresence } from "./components/ui";
import { isMobile, isTauri, onOpenTask, windowAction, windowLabel } from "./lib/platform";
import { TASK_ACTIONS, comboFromEvent, hasModifier, isTyping, shortcutRecording, showGlobalCombo, type ActionId } from "./lib/shortcuts";
import { orderKey, parseRanks } from "./lib/order";
import { SMART_VIEWS, groupTasks, hiddenLists, orderedLists, tasksForView, viewTitle, type Group, type ViewRef } from "./lib/views";
import type { GroupBy, SortBy, Task, ViewMode } from "./shared/schema";
import { anchorOf, computePrefs, useStore, viewKey, type TaskViewRef } from "./store";

/** Windows narrower than this get the drawer sidebar and a full-width side pane. */
const NARROW = 720;

function useNarrow() {
  // Phones always get the narrow layout (tablets too, for the touch-sized parts).
  const [narrow, setNarrow] = useState(() => isMobile || innerWidth < NARROW);
  useEffect(() => {
    const onResize = () => setNarrow(isMobile || innerWidth < NARROW);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return narrow;
}


const MODES: { value: ViewMode; label: string; icon: string }[] = [
  { value: "list", label: "List", icon: "list" },
  { value: "kanban", label: "Kanban", icon: "board" },
  { value: "timeline", label: "Timeline", icon: "timeline" },
];

const SORTS: { value: SortBy; label: string }[] = [
  { value: "date", label: "Date" },
  { value: "deadline", label: "Deadline" },
  { value: "datedeadline", label: "Date & Deadline" },
  { value: "priority", label: "Priority" },
  { value: "title", label: "Title" },
  { value: "created", label: "Created time" },
  { value: "manual", label: "Custom" },
];

function groupOptions(view: ViewRef): { value: GroupBy; label: string }[] {
  const all: { value: GroupBy; label: string }[] = [
    { value: "section", label: "Section" },
    { value: "list", label: "List" },
    { value: "date", label: "Date" },
    { value: "deadline", label: "Deadline" },
    { value: "priority", label: "Priority" },
    { value: "none", label: "None" },
  ];
  return all.filter((o) => (o.value === "section" ? view.kind === "list" : true));
}

// Memoised: App re-renders for the sheet, the drawer, the quick add and the keyboard; the lists under them need not.
/** The split's divider: drag it to share the width between the two panes differently. */
function SplitHandle() {
  const setRatio = useStore((s) => s.setSplitRatio);
  const layer = useStore((s) => (s.view.kind === "calendar" ? "calendar" : "tasks"));
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={`split-handle ${dragging ? "is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the split"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const split = (e.currentTarget as HTMLElement).parentElement!;
        const main = split.parentElement!.querySelector<HTMLElement>(":scope > .main:not(.split-pane)");
        if (!main) return;
        const a = main.getBoundingClientRect();
        const b = split.getBoundingClientRect();
        // Between the two panes' outer edges, less the side pane if it sits in the middle.
        const total = a.width + b.width;
        const right = b.right;
        const min = Math.min(0.45, 320 / total);
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setDragging(true);
        const move = (ev: PointerEvent) => {
          const r = (right - ev.clientX) / total;
          const st = useStore.getState();
          useStore.setState({ splitRatio: { ...st.splitRatio, [layer]: Math.max(Math.max(0.2, min), Math.min(Math.min(0.8, 1 - min), r)) } });
        };
        const up = () => {
          setDragging(false);
          setRatio(layer, useStore.getState().splitRatio[layer]);
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      }}
      onDoubleClick={() => setRatio(layer, 0.5)}
    />
  );
}

/** A split's second tasks pane: its title picks what it shows, the × closes the split. */
function SplitLead({ view, title }: { view: TaskViewRef; title: string }) {
  const lists = useStore((s) => s.lists);
  const setSplitView = useStore((s) => s.setSplitView);
  const same = (v: TaskViewRef) => v.kind === view.kind && v.id === view.id;
  return (
    <Popover
      className="split-pick"
      title="Show in this pane"
      trigger={
        <span className="split-title">
          <h1>
            <ViewDot view={view} />
            {title}
          </h1>
          <Icon name="chevron" size={13} />
        </span>
      }
    >
      {(close) => (
        <div className="menu menu-scroll">
          {SMART_VIEWS.filter((v) => v.id !== "trash").map((v) => (
            <MenuItem key={v.id} active={same({ kind: "smart", id: v.id })} onClick={() => { setSplitView({ kind: "smart", id: v.id }); close(); }}>
              <Icon name={SMART_ICONS[v.id]} size={15} /> {v.name}
            </MenuItem>
          ))}
          {lists.length > 0 && <div className="cm-sep" />}
          {orderedLists(lists).map((l) => (
            <MenuItem key={l.id} active={same({ kind: "list", id: l.id })} onClick={() => { setSplitView({ kind: "list", id: l.id }); close(); }}>
              <span style={{ paddingLeft: l.depth * 14 }} className="menu-label">
                <i className="dot" style={{ background: l.color }} /> {l.name}
              </span>
            </MenuItem>
          ))}
        </div>
      )}
    </Popover>
  );
}

function CloseSplit() {
  const layer = useStore((s) => (s.view.kind === "calendar" ? "calendar" : "tasks"));
  const setSplit = useStore((s) => s.setSplit);
  return (
    <button type="button" className="icon-btn icon-btn-lg" title="Close the split view" onClick={() => setSplit(layer, null)}>
      <Icon name="x" size={16} />
    </button>
  );
}

const TaskViews = memo(function TaskViews({ view, split = false }: { view: TaskViewRef; split?: boolean }) {
  const lists = useStore((s) => s.lists);
  const sections = useStore((s) => s.sections);
  const tasks = useStore((s) => s.tasks);
  const settings = useStore((s) => s.settings);
  const showCompleted = useStore((s) => s.showCompleted);
  const lingering = useStore((s) => s.lingering);
  const setShowCompleted = useStore((s) => s.setShowCompleted);
  const showDetails = useStore((s) => s.showDetails);
  const setShowDetails = useStore((s) => s.setShowDetails);
  const setPrefs = useStore((s) => s.setPrefs);
  const addSection = useStore((s) => s.addSection);
  const detached = useStore((s) => s.detached);
  const selecting = useStore((s) => s.selecting);
  const setSelecting = useStore((s) => s.setSelecting);
  const toggleSidebar = useToggleSidebar();

  const prefs = useMemo(() => computePrefs(view, lists, settings), [view, lists, settings]);
  const completedView = view.kind === "smart" && view.id === "completed";
  // A day's overview is a list in two fixed parts.
  const dayView = view.kind === "day";
  const mode: ViewMode = completedView || dayView ? "list" : prefs.view_mode;
  const groups = useMemo(() => {
    const data = { lists, sections, tasks, hidden: hiddenLists(settings), lingering };
    // Next 7 Days by date goes on past its seven days (This Month, Next Month, Later).
    const wide = view.kind === "smart" && view.id === "next7" && prefs.group_by === "date";
    const visible = tasksForView(view, data, showCompleted, undefined, wide);
    if (completedView) return groupTasks(visible, { group_by: "none", sort_by: "created" }, view, data);
    return groupTasks(visible, prefs, view, data, undefined, parseRanks(settings[orderKey(viewKey(view), prefs.sort_by)]));
  }, [view, lists, sections, tasks, settings, showCompleted, prefs, completedView, lingering]);
  const customOrder = !completedView && prefs.sort_by !== "manual" && !!settings[orderKey(viewKey(view), prefs.sort_by)];
  const clearCustomOrder = useStore((s) => s.clearCustomOrder);

  const title = viewTitle(view, lists);
  const sectioned = view.kind === "list" && prefs.group_by === "section";
  const effectiveGroup: GroupBy = prefs.group_by === "section" && view.kind !== "list" ? "none" : prefs.group_by;
  const lead = split ? (
    <SplitLead view={view} title={title} />
  ) : (
    <>
      <button type="button" className="icon-btn icon-btn-lg" title="Show or hide the lists" onClick={toggleSidebar}>
        <Icon name="sidebar" size={20} />
      </button>
      <h1 data-tauri-drag-region={detached ? true : undefined}>
        <ViewDot view={view} />
        {title}
      </h1>
    </>
  );

  if (view.kind === "smart" && view.id === "trash")
    return (
      <>
        <header className="view-head" data-tauri-drag-region={detached ? true : undefined}>
          {lead}
          <div className="head-tools">
            <EmptyTrashButton />
            {split && <CloseSplit />}
          </div>
        </header>
        <TrashView />
      </>
    );

  // Selecting works in the main pane (one selection bar).
  const canSelect = !split && !completedView && (mode === "list" || mode === "kanban");
  if (selecting && canSelect)
    return (
      <>
        <SelectHead title={title} groups={groups} />
        {mode === "list" && <ListView view={view} groups={groups} sectioned={sectioned} sort={prefs.sort_by} timedTop={prefs.timed_top} />}
        {mode === "kanban" && <KanbanView view={view} groups={groups} sectioned={sectioned} sort={prefs.sort_by} groupBy={effectiveGroup} />}
        <SelectBar view={view} />
      </>
    );

  return (
    <>
      <header className="view-head" data-tauri-drag-region={detached ? true : undefined}>
        {lead}
        {completedView && (
          <div className="head-tools">
            <FoldAllButton groups={groups} completed />
            {split && <CloseSplit />}
          </div>
        )}
        {!completedView && (
          <div className="head-tools">
            {!split && <EditModeToggle view={view} />}
            <Popover align="right" title="Group and sort" trigger={<span className="icon-btn icon-btn-lg"><Icon name="sort" size={18} /></span>}>
              {() => (
                <div className={`menu ${dayView ? "" : "menu-two"}`}>
                  {!dayView && (
                    <div>
                      <span className="cm-label">Group by</span>
                      {groupOptions(view).map((o) => (
                        <MenuItem key={o.value} active={o.value === effectiveGroup} onClick={() => void setPrefs(view, { group_by: o.value })}>
                          {o.label}
                        </MenuItem>
                      ))}
                    </div>
                  )}
                  <div>
                    <span className="cm-label">Sort by</span>
                    {SORTS.map((o) => (
                      <MenuItem key={o.value} active={o.value === prefs.sort_by} onClick={() => void setPrefs(view, { sort_by: o.value })}>
                        {o.label}
                      </MenuItem>
                    ))}
                    {customOrder && (
                      <>
                        <div className="cm-sep" />
                        <MenuItem onClick={() => void clearCustomOrder(view, prefs.sort_by)}>
                          <Icon name="undo" size={14} /> Restore default order
                        </MenuItem>
                      </>
                    )}
                  </div>
                </div>
              )}
            </Popover>
            {mode !== "timeline" && <FoldAllButton groups={groups} completed={false} />}
            {view.kind === "list" && <SectionsButton listId={view.id} />}
            <Popover align="right" title="View" trigger={<span className="icon-btn icon-btn-lg"><Icon name="dots" size={18} /></span>}>
              {(close) => (
                <div className="menu cm">
                  {!dayView && (
                    <>
                  <span className="cm-label">View</span>
                  <div className="view-switch" role="tablist" aria-label="View mode">
                    {MODES.map((m) => (
                      <button
                        type="button"
                        key={m.value}
                        role="tab"
                        aria-selected={mode === m.value}
                        title={m.label}
                        className={mode === m.value ? "is-active" : ""}
                        onClick={() => {
                          void setPrefs(view, { view_mode: m.value });
                          close();
                        }}
                      >
                        <Icon name={m.icon} size={20} />
                        <span>{m.label}</span>
                      </button>
                    ))}
                  </div>
                  <div className="cm-sep" />
                    </>
                  )}
                  <MenuItem onClick={() => { setShowCompleted(!showCompleted); close(); }}>
                    <Icon name="done" size={15} /> {showCompleted ? "Hide Completed" : "Show Completed"}
                  </MenuItem>
                  <MenuItem onClick={() => { void setShowDetails(!showDetails); close(); }}>
                    <Icon name="notes" size={15} /> {showDetails ? "Hide Details" : "Show Details"}
                  </MenuItem>
                  {view.kind === "smart" && view.id === "today" && mode === "list" && (
                    <MenuItem onClick={() => { void setPrefs(view, { timed_top: !prefs.timed_top }); close(); }}>
                      <Icon name="clock" size={15} /> {prefs.timed_top ? "Timed Tasks in the List" : "Timed Tasks on Top"}
                    </MenuItem>
                  )}
                  {canSelect && (
                    <MenuItem onClick={() => { setSelecting([]); close(); }}>
                      <Icon name="select" size={15} /> Select
                    </MenuItem>
                  )}
                  {view.kind === "list" && (
                    <MenuItem
                      onClick={() => {
                        void setPrefs(view, { group_by: "section" });
                        void addSection(view.id, "New section");
                        close();
                      }}
                    >
                      <Icon name="plus" size={15} /> Add Section
                    </MenuItem>
                  )}
                </div>
              )}
            </Popover>
            {split && <CloseSplit />}
          </div>
        )}
      </header>
      {mode === "list" && <ListView view={view} groups={groups} sectioned={sectioned} sort={completedView ? "created" : prefs.sort_by} timedTop={prefs.timed_top} />}
      {mode === "kanban" && <KanbanView view={view} groups={groups} sectioned={sectioned} sort={prefs.sort_by} groupBy={effectiveGroup} side={!split} />}
      {mode === "timeline" && <TimelineView view={view} groups={groups} sectioned={sectioned} />}
    </>
  );
});

/**
 * Folds or unfolds the subtasks of every task in the view at once (list and
 * board). Shows "unfold" when everything is folded, else "fold".
 */
function FoldAllButton({ groups, completed }: { groups: Group[]; completed: boolean }) {
  const tasks = useStore((s) => s.tasks);
  const folded = useStore((s) => s.folded);
  const setFolds = useStore((s) => s.setFolds);
  const parents = useMemo(() => {
    const withKids = new Set(tasks.filter((t) => t.parent_id).map((t) => t.parent_id!));
    return groups.flatMap((g) => g.tasks).filter((t) => withKids.has(t.id)).map((t) => t.id);
  }, [groups, tasks]);
  if (!parents.length) return null;
  // The Completed view starts folded: there an entry means "opened".
  const isFolded = (id: string) => (completed ? !folded[`open:${id}`] : !!folded[id]);
  const all = parents.every(isFolded);
  const keys = completed ? parents.map((id) => `open:${id}`) : parents;
  return (
    <button type="button" className="icon-btn icon-btn-lg" title={all ? "Unfold all subtasks" : "Fold all subtasks"} onClick={() => setFolds(keys, completed ? all : !all)}>
      <Icon name={all ? "unfoldall" : "foldall"} size={18} />
    </button>
  );
}

/** Sidebar button: in narrow windows it slides the lists over the content. */
function useToggleSidebar() {
  const narrow = useNarrow();
  return () => {
    const s = useStore.getState();
    if (narrow) s.setDrawerOpen(!s.drawerOpen);
    else s.setSidebarOpen(!s.sidebarOpen);
  };
}

/** The sync servers in the title bar: a click switches one on or off (off: its lists are hidden everywhere). */
function TitlebarServers() {
  const servers = useStore((s) => s.servers);
  const states = useStore((s) => s.serverSync);
  const updateServer = useStore((s) => s.updateServer);
  if (!servers.length) return null;
  return (
    <div className="tb-servers" role="group" aria-label="Sync servers">
      {servers.map((x) => {
        const st = x.enabled ? (states[x.id]?.status ?? "idle") : "off";
        const what = !x.enabled
          ? "off: its lists are hidden"
          : st === "error"
            ? `sync failed: ${states[x.id]?.message ?? ""}`
            : st === "syncing"
              ? "syncing…"
              : states[x.id]?.last
                ? `synced at ${new Date(states[x.id]!.last!).toLocaleTimeString()}`
                : "on";
        return (
          <button
            type="button"
            key={x.id}
            className={`tb-server sync-${st} ${x.enabled ? "is-on" : ""}`}
            aria-pressed={x.enabled}
            title={`${x.name}: ${what}. Click to ${x.enabled ? "hide" : "show"} its lists.`}
            onClick={() => void updateServer(x.id, { enabled: !x.enabled })}
          >
            <i className="sync-dot" />
            {x.name}
          </button>
        );
      })}
    </div>
  );
}

function Titlebar({ onSettings }: { onSettings: () => void }) {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const lastTaskView = useStore((s) => s.lastTaskView);
  const openMenu = useStore((s) => s.openMenu);
  // What the current layer shows beside it (outlined in the bar).
  const split = useStore((s) => s.splits[s.view.kind === "calendar" ? "calendar" : "tasks"]);
  // A window too narrow for two panes shows one (the split comes back when it is wider).
  const side = useNarrow() ? null : split;
  const layerMenu = (layer: "tasks" | "calendar") => (e: RMouseEvent) => {
    e.preventDefault();
    openMenu({ kind: "layer", id: layer, x: e.clientX, y: e.clientY });
  };
  const sync = useStore((s) => s.sync);
  const syncNow = useStore((s) => s.syncNow);
  const update = useStore((s) => s.update);
  const installUpdate = useStore((s) => s.installUpdate);
  const syncTitle =
    sync.status === "off"
      ? "Sync is not set up"
      : sync.status === "error"
        ? `Sync failed: ${sync.message}`
        : sync.status === "syncing"
          ? "Syncing…"
          : sync.oldServers?.length
            ? `${sync.oldServers.join(", ")}: the server needs an update (not everything reaches your other devices). Click for Settings.`
            : `Synced${sync.last ? ` at ${new Date(sync.last).toLocaleTimeString()}` : ""}`;
  const syncClass = sync.status === "idle" && sync.oldServers?.length ? "outdated" : sync.status;
  return (
    <header className="titlebar" data-tauri-drag-region>
      <nav className="tb-nav">
        <button type="button" className={`tb-btn ${view.kind !== "calendar" ? "is-active" : ""} ${side === "tasks" ? "is-split" : ""}`} title="Tasks (right-click: split view or a new window)" onClick={() => setView(lastTaskView)} onContextMenu={layerMenu("tasks")}>
          <Icon name="tasks" size={17} /> <span>Tasks</span>
        </button>
        <button type="button" className={`tb-btn ${view.kind === "calendar" ? "is-active" : ""} ${side === "calendar" ? "is-split" : ""}`} title="Calendar (right-click: split view or a new window)" onClick={() => setView({ kind: "calendar" })} onContextMenu={layerMenu("calendar")}>
          <Icon name="calendar" size={17} /> <span>Calendar</span>
        </button>
      </nav>
      <TitlebarServers />
      <div className="tb-drag" data-tauri-drag-region />
      {(update.status === "available" || update.status === "installing") && (
        <button type="button" className="tb-update" disabled={update.status === "installing"} onClick={() => void installUpdate()}>
          <Icon name="download" size={14} />
          {update.status === "installing" ? `Updating… ${Math.round((update.progress ?? 0) * 100)}%` : `Update to ${update.version}`}
        </button>
      )}
      <button type="button" className={`tb-btn tb-icon sync-${syncClass}`} title={syncTitle} onClick={() => (sync.status === "off" || syncClass === "outdated" ? onSettings() : void syncNow())}>
        <Icon name="sync" size={17} />
        <i className="sync-dot" />
      </button>
      <button type="button" className="tb-btn tb-icon" title="Settings" onClick={onSettings}>
        <Icon name="settings" size={17} />
      </button>
      {isTauri() && (
        <div className="win-controls">
          <button type="button" aria-label="Minimize" onClick={() => void windowAction("minimize")}><Icon name="winmin" /></button>
          <button type="button" aria-label="Maximize" onClick={() => void windowAction("toggleMaximize")}><Icon name="winmax" /></button>
          <button type="button" aria-label="Close" className="win-close" onClick={() => void windowAction("close")}><Icon name="x" /></button>
        </div>
      )}
    </header>
  );
}

/** Runs a shortcut action. Returns false when it does not apply here. */
function runAction(id: ActionId, narrow: boolean): boolean {
  const s = useStore.getState();
  const inCalendar = s.view.kind === "calendar";
  switch (id) {
    case "switchLayer":
      if (s.detached) return false;
      s.setView(inCalendar ? s.lastTaskView : { kind: "calendar" });
      return true;
    case "goTasks":
      if (s.detached) return false;
      s.setView(s.lastTaskView);
      return true;
    case "goCalendar":
      if (s.detached) return false;
      s.setView({ kind: "calendar" });
      return true;
    case "addTask": {
      const input = document.querySelector<HTMLInputElement>(".add-bar input");
      if (!input) return false;
      input.focus();
      return true;
    }
    case "calWeek":
      if (!inCalendar) return false;
      s.setCalMode("week");
      return true;
    case "calMonth":
      // M goes to whichever of Month and Multi-Week was used last.
      if (!inCalendar) return false;
      s.setCalMode(s.calMonthLike);
      return true;
    case "calToday":
      if (!inCalendar) return false;
      s.goCalToday();
      return true;
    case "toggleSidebar":
      if (inCalendar) return false;
      if (narrow) s.setDrawerOpen(!s.drawerOpen);
      else s.setSidebarOpen(!s.sidebarOpen);
      return true;
    case "toggleEditMode":
      void s.setEditMode(s.view, s.editMode(s.view) === "popup" ? "pane" : "popup");
      return true;
    case "deleteTask":
      if (!s.selectedId) return false;
      s.requestDelete(s.selectedId);
      return true;
    case "duplicateTask":
      if (!s.selectedId) return false;
      void s.duplicateTask(s.selectedId);
      return true;
    case "nextTask":
    case "prevTask": {
      // The tasks of the main pane as shown (a calendar's entries are not in a row to step through).
      if (inCalendar) return false;
      const rows = [...document.querySelectorAll<HTMLElement>(".main:not(.split-pane) :is(.task-row, .card)[data-id]")].filter((el) => el.offsetParent !== null);
      if (!rows.length) return false;
      const at = rows.findIndex((el) => el.dataset.id === s.selectedId);
      const next = at === -1 ? (id === "nextTask" ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + (id === "nextTask" ? 1 : -1)));
      const el = rows[next];
      el.scrollIntoView({ block: "nearest" });
      s.select(el.dataset.id!, s.editMode(s.view) === "popup" ? anchorOf(el) : null);
      return true;
    }
  }
}

/** Presses on empty space close the side pane, as an outside click closes the popup. */
const KEEPS_SELECTION =
  ".task-row, .card, .cal-chip, .week-event, .tl-item, .tl-chip, .tl-title, .layer, .floating, button, input, textarea, a, .add-bar, .rich-view, .split-handle, .fmt-bar";

/**
 * Whether a text field has the focus (on the phone: the keyboard is up).
 * Only a field that is still on the page and shown counts: iOS sends no blur
 * when a focused field is removed, and a hidden one (the closed quick add)
 * can keep the focus when a script may not move it. While typing, the check
 * repeats itself, so a missed event cannot leave the bar hidden.
 */
function useTyping() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!isMobile) return;
    const check = () => {
      const el = document.activeElement as HTMLElement | null;
      const shown = !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest("[aria-hidden='true']");
      setTyping(isTyping(el) && shown);
    };
    const onOut = () => setTimeout(check, 0);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", onOut);
    const timer = setInterval(check, 700);
    return () => {
      clearInterval(timer);
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", onOut);
    };
  }, []);
  return typing;
}

/**
 * The closed sidebar comes out, narrower, when the pointer reaches the
 * window's left edge, and goes back once it leaves (not while one of its menus is open).
 */
function SidebarPeek() {
  const [open, setOpen] = useState(false);
  const [shown, closing] = usePresence(open ? true : null, 120);
  const timer = useRef(0);
  const later = (f: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(f, ms);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const leave = () => {
    const tryClose = () => {
      if (useStore.getState().menu || document.querySelector(".floating")) return later(tryClose, 250);
      setOpen(false);
    };
    later(tryClose, 220);
  };
  // The pointer can also leave the window across its left edge (a window that is not at the
  // screen's edge, or the frame's resize border, which the page never sees): that opens it too.
  // Back in the window anywhere but over it, it goes again.
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const out = (e: MouseEvent) => {
      if (!e.relatedTarget && e.clientX <= 16 && e.clientY > 30) later(() => setOpen(true), 40);
    };
    const over = (e: MouseEvent) => {
      if (openRef.current && !(e.target as HTMLElement).closest?.(".sidebar-peek, .sidebar-edge")) leave();
    };
    document.addEventListener("mouseout", out);
    document.addEventListener("mouseover", over);
    return () => {
      document.removeEventListener("mouseout", out);
      document.removeEventListener("mouseover", over);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <>
      <div className="sidebar-edge" onMouseEnter={() => later(() => setOpen(true), 60)} onMouseLeave={() => !open && clearTimeout(timer.current)} />
      {shown && (
        <div className="sidebar-peek" onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={leave}>
          <Sidebar drawer peek closing={closing} />
        </div>
      )}
    </>
  );
}

export function App() {
  const ready = useStore((s) => s.ready);
  const fatal = useStore((s) => s.fatal);
  const view = useStore((s) => s.view);
  const selected = useStore((s) => s.tasks.find((t) => t.id === s.selectedId) ?? null);
  const select = useStore((s) => s.select);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const drawerOpen = useStore((s) => s.drawerOpen);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const detached = useStore((s) => s.detached);
  const splits = useStore((s) => s.splits);
  const splitView = useStore((s) => s.splitView);
  // Each layer keeps its own split width.
  const splitRatio = useStore((s) => s.splitRatio[s.view.kind === "calendar" ? "calendar" : "tasks"]);
  // A task dragged over from the other pane lands anywhere on a pane of tasks, not only in its groups.
  const mainDrop = usePaneDrop(view.kind === "calendar" ? null : view);
  const splitDrop = usePaneDrop(splits[view.kind === "calendar" ? "calendar" : "tasks"] === "tasks" ? splitView : null);
  // Which pane the pointer went down in (a task picked in the second one opens in a popup).
  useEffect(() => {
    if (isMobile) return;
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      const where = t.closest?.(".split-pane") ? "split" : t.closest?.(".main") ? "main" : null;
      if (where && useStore.getState().pointerIn !== where) useStore.setState({ pointerIn: where });
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, []);
  // Phones always open a task full screen. A task picked in a split's second pane opens in a popup;
  // one opened from its popup in the side pane stays there until it closes.
  const editMode = useStore((s) => (isMobile || s.paneOnce ? "pane" : s.pointerIn === "split" && s.splits[s.view.kind === "calendar" ? "calendar" : "tasks"] ? "popup" : s.editMode(s.view)));
  const shortcut = useStore((s) => s.shortcut);
  const shortcutError = useStore((s) => s.shortcutError);
  const shortcutFailed = useStore((s) => s.shortcutFailed);
  const narrow = useNarrow();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addPreset, setAddPreset] = useState<Partial<Task> | null>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const openAdd = useCallback((preset: Partial<Task> | null) => {
    setAddPreset(preset);
    setAddOpen(true);
    addInput.current?.focus();
  }, []);
  useEffect(() => {
    useStore.setState({ addPending: addOpen ? addPreset : null });
  }, [addOpen, addPreset]);
  useTouchGestures();
  useEdgeSwipe();
  // The phone's bar steps aside for sheets, menus and the keyboard.
  const menu = useStore((s) => s.menu);
  const selecting = useStore((s) => s.selecting);
  const composer = useStore((s) => s.composer);
  const typing = useTyping();
  // iOS: the colour behind the web view is whatever sits at the bottom of the
  // page (a sheet, the quick add, the page), so the keyboard's rounded corners match it.
  const theme = useStore((s) => s.theme);
  // The edge swipe on the settings page goes back.
  useEffect(() => {
    const back = () => setSettingsOpen(false);
    window.addEventListener("vitro:back", back);
    return () => window.removeEventListener("vitro:back", back);
  }, []);
  // A widget's link (lib/widgetBridge): settings and the quick add give way; its + opens the quick add.
  useEffect(() => {
    const onLink = (e: Event) => {
      setSettingsOpen(false);
      if ((e as CustomEvent<{ add: boolean }>).detail?.add) openAdd(null);
      else setAddOpen(false);
    };
    window.addEventListener("vitro:link", onLink);
    return () => window.removeEventListener("vitro:link", onLink);
  }, [openAdd]);
  const pressWatched = useRef(false);
  useEffect(() => {
    if (!isMobile || pressWatched.current) return;
    pressWatched.current = true;
    watchPress();
  }, []);
  // What the keyboard's corners show: known from what is open (no measuring); the app hears only of a change.
  // The quick add floats above the keyboard: the dimmed page shows around it (and at the keyboard's corners).
  const sheetUp = !!selected || !!composer;
  useEffect(() => {
    if (isMobile) setBackdrop(settingsOpen ? "modal" : sheetUp ? "sheet" : addOpen ? "scrim" : "page");
  }, [settingsOpen, sheetUp, addOpen, theme]);

  // Quick add's Ctrl+Enter: show the new task inside its list (or the Inbox).
  useEffect(() => {
    if (windowLabel() !== "main") return;
    let off = () => {};
    void onOpenTask(async ({ taskId, listId }) => {
      const st = useStore.getState();
      await st.reload();
      st.setView(listId ? { kind: "list", id: listId } : { kind: "smart", id: "inbox" });
      useStore.getState().select(taskId, null);
    }).then((fn) => (off = fn));
    return () => off();
  }, []);

  useEffect(() => {
    // The app has its own menus; the webview's default one only stays for text fields.
    const onContext = (e: MouseEvent) => {
      if (!/^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (shortcutRecording.active) return;
      const typing = isTyping(e.target);
      if (e.key === "Escape" && !typing) {
        const st = useStore.getState();
        if (settingsOpen) setSettingsOpen(false);
        else if (st.selecting && !document.querySelector(".pop-panel:not(.is-closing)")) st.setSelecting(null);
        else if (st.drawerOpen) st.setDrawerOpen(false);
        else if (!st.anchor || st.editMode(st.view) === "pane") select(null);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      const { shortcuts, askDelete, icsFile } = useStore.getState();
      if (askDelete || icsFile) return;
      const action = (Object.keys(shortcuts) as ActionId[]).find((k) => shortcuts[k] === combo);
      // Menus and popups keep the keyboard, apart from shortcuts with a modifier, and the
      // selected task's own actions while its popup is all that is open.
      const blocking = settingsOpen || document.querySelector(".floating:not(.is-closing):not(.task-popup), .pop-panel:not(.is-closing)");
      const popup = !!document.querySelector(".floating.task-popup:not(.is-closing)");
      if ((blocking || popup) && !(e.ctrlKey || e.altKey || e.metaKey) && !(!blocking && action && TASK_ACTIONS.includes(action))) return;
      // Single keys only act while nothing is being typed.
      if (typing && !hasModifier(combo)) return;
      if (action && runAction(action, narrow)) e.preventDefault();
    };
    window.addEventListener("contextmenu", onContext);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("contextmenu", onContext);
      window.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen, select, narrow]);

  if (fatal) {
    return (
      <div className="boot">
        <b>Vitro Tasks could not open its database.</b>
        <code>{fatal}</code>
      </div>
    );
  }
  if (!ready) return <div className="boot"><span className="micro">loading</span></div>;

  const taskLayer = view.kind !== "calendar";
  // Desktop main window: each layer may show the other one (or itself again) beside it.
  const side = !isMobile && !detached && !narrow ? splits[taskLayer ? "tasks" : "calendar"] : null;
  // On the phone a task opens in a sheet instead of the side pane.
  const pane = selected && editMode === "pane" && !isMobile ? selected : null;
  const popup = selected && editMode === "popup" ? selected : null;
  const onWorkspaceDown = (e: RMouseEvent) => {
    if (!pane || e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (t.closest(".detail-pane, .sidebar") || t.closest(KEEPS_SELECTION)) return;
    select(null);
  };
  return (
    <div className={`app ${narrow ? "is-narrow" : ""} ${detached ? "is-detached" : ""}`}>
      {isMobile ? null : detached ? (
        <div
          className="drag-strip"
          data-tauri-drag-region
          onContextMenu={(e) => {
            e.preventDefault();
            useStore.getState().openMenu({ kind: "window", id: "window", x: e.clientX, y: e.clientY });
          }}
        />
      ) : (
        <Titlebar onSettings={() => setSettingsOpen(true)} />
      )}
      {shortcutError && shortcutFailed === shortcut && !detached && (
        <button type="button" className="banner" onClick={() => setSettingsOpen(true)}>
          Quick add shortcut {showGlobalCombo(shortcut)} could not be registered ({shortcutError}). Click to choose another one.
        </button>
      )}
      <div className="workspace" onMouseDown={onWorkspaceDown}>
        {taskLayer && !narrow && sidebarOpen && <Sidebar />}
        {taskLayer && !narrow && !sidebarOpen && !detached && <SidebarPeek />}
        <main className={`main ${side ? "is-split" : ""} ${mainDrop.over ? "is-drop-pane" : ""}`} style={side ? { flexGrow: 1 - splitRatio } : undefined} {...mainDrop.props}>
          {view.kind === "calendar" ? <CalendarView /> : <TaskViews view={view} />}
          <UndoButton />
        </main>
        {/* With a split, the side pane sits between the two panes. */}
        {pane && <TaskDetail key="pane" task={pane} variant="pane" />}
        {side && (
          <section className={`main split-pane ${splitDrop.over ? "is-drop-pane" : ""}`} style={{ flexGrow: splitRatio }} aria-label={side === "calendar" ? "Calendar, split" : "Tasks, split"} {...splitDrop.props}>
            <SplitHandle />
            <PaneKey.Provider value="split">{side === "calendar" ? <CalendarView key="split-cal" split /> : <TaskViews view={splitView} split />}</PaneKey.Provider>
          </section>
        )}
        {(taskLayer || isMobile) && narrow && drawerOpen && (
          <>
            <div className="drawer-scrim" onMouseDown={() => setDrawerOpen(false)} />
            <Sidebar
              drawer
              onSettings={
                isMobile
                  ? () => {
                      setDrawerOpen(false);
                      setSettingsOpen(true);
                    }
                  : undefined
              }
            />
          </>
        )}
      </div>
      <TaskPopup task={popup} />
      <Composer />
      <ContextMenu />
      <DeleteAsk />
      <IcsAsk />
      <ModuleSetup />
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
      {isMobile && (
        <>
          <MobileBar
            settingsOpen={settingsOpen}
            hidden={drawerOpen || addOpen || !!selected || !!menu || !!composer || typing || !!selecting}
            onCloseSettings={() => setSettingsOpen(false)}
            onAdd={() => openAdd(null)}
          />
          <ListBubble hidden={settingsOpen || drawerOpen || addOpen || !!selected || !!composer || typing || !!selecting} />
          <MobileTaskSheet task={selected} />
          <MobileAdd open={addOpen} onClose={() => setAddOpen(false)} inputRef={addInput} onOpen={openAdd} preset={addPreset} />
          <HoldMenu />
        </>
      )}
    </div>
  );
}
