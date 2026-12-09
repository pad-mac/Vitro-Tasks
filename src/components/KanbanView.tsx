import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { isMobile } from "../lib/platform";
import { SMART_VIEWS, computePrefs, defaultsForView, groupTasks, hiddenLists, orderedLists, subgroupTasks, subtasksOf, tasksForView, viewTitle, type Group, type Subgroup, type ViewRef } from "../lib/views";
import { orderKey, parseRanks } from "../lib/order";
import type { GroupBy, SortBy, Task } from "../shared/schema";
import { anchorOf, useStore, viewKey, type TaskViewRef } from "../store";
import { PaneKey, TaskMeta, ViewDot, dragProps, useCreateTask, useFold, useLeaving, useReorderTarget, useTaskMenu } from "./tasks";
import { SMART_ICONS } from "./Sidebar";
import { Check, Icon, InlineInput, MenuItem, Popover, Rich } from "./ui";
import { firstLineOf } from "../lib/markdown";
import { GroupSelect, SelectCircle, selectTap } from "./Select";
import { ModuleBlock } from "./Modules";

/** A subtask inside a card: check and title; a tap opens it. */
function CardSub({ task, parent }: { task: Task; parent: Task }) {
  const select = useStore((s) => s.select);
  const toggle = useStore((s) => s.toggleTask);
  const selecting = useStore((s) => s.selecting);
  const open = useStore((s) => s.selectedId === task.id);
  const picked = !!selecting?.includes(task.id);
  const leaving = useLeaving(task, parent);
  const showDetails = useStore((s) => s.showDetails);
  return (
    <div
      className={`card-sub ${task.status ? "is-done" : ""} ${leaving ? "is-leaving" : ""} ${picked ? "is-picked" : ""} ${open && !selecting ? "is-selected" : ""}`}
      data-sub={task.id}
      onClick={(e) => {
        e.stopPropagation();
        if (!selectTap(task.id)) select(task.id, anchorOf(e.currentTarget));
      }}
    >
      {selecting ? (
        <SelectCircle on={picked} />
      ) : (
        <Check done={task.status !== 0} wontDo={task.status === 2} priority={task.priority} onToggle={() => void toggle(task.id)} />
      )}
      <span className="task-title">{task.title ? <Rich text={task.title} /> : <span className="faint">Untitled</span>}</span>
      {!showDetails && task.notes?.trim() && (
        <span className="meta-notes card-sub-notes" title="Has a description">
          <Icon name="lines" size={12} />
        </span>
      )}
    </div>
  );
}

function Card({ task, showList }: { task: Task; showList: boolean }) {
  const isSelected = useStore((s) => s.selectedId === task.id);
  const select = useStore((s) => s.select);
  const toggle = useStore((s) => s.toggleTask);
  const showDetails = useStore((s) => s.showDetails);
  const showCompleted = useStore((s) => s.showCompleted);
  const tasks = useStore((s) => s.tasks);
  const lingering = useStore((s) => s.lingering);
  const [folded, toggleFold] = useFold(task.id);
  const selecting = useStore((s) => s.selecting);
  const onMenu = useTaskMenu(task.id);
  const subs = subtasksOf(tasks, task.id).filter((c) => showCompleted || c.status === 0 || (task.status !== 0 && !lingering[task.id]) || lingering[c.id]);
  const picked = !!selecting?.includes(task.id);
  const leaving = useLeaving(task);
  return (
    <article
      data-id={task.id}
      className={`card ${isSelected && !selecting ? "is-selected" : ""} ${task.status ? "is-done" : ""} ${leaving ? "is-leaving" : ""} ${picked ? "is-picked" : ""}`}
      onClick={(e) => selectTap(task.id) || select(task.id, anchorOf(e.currentTarget))}
      onContextMenu={selecting ? (e) => e.preventDefault() : onMenu}
      {...(selecting ? {} : dragProps(task.id))}
    >
      <div className="card-top">
        {selecting ? (
          <SelectCircle on={picked} />
        ) : (
          <Check done={task.status !== 0} wontDo={task.status === 2} priority={task.priority} onToggle={() => void toggle(task.id)} />
        )}
        <span className="task-title">{task.title ? <Rich text={task.title} /> : <span className="faint">Untitled</span>}</span>
        {subs.length > 0 && (
          <button
            type="button"
            className={`fold ${folded ? "" : "is-open"}`}
            aria-label={folded ? "Show subtasks" : "Hide subtasks"}
            onClick={(e) => {
              e.stopPropagation();
              toggleFold();
            }}
          >
            <Icon name="chevron" size={13} />
          </button>
        )}
      </div>
      {showDetails && task.notes && <p className="card-notes"><Rich text={firstLineOf(task.notes)} format /></p>}
      <div className="card-foot">
        <TaskMeta task={task} showList={showList} dotList />
      </div>
      {!folded && subs.length > 0 && (
        <div className="card-subs">
          {subs.map((c) => (
            <CardSub key={c.id} task={c} parent={task} />
          ))}
        </div>
      )}
    </article>
  );
}

function Lane({ sub, showListFor }: { sub: Subgroup; showListFor: (t: Task) => boolean }) {
  const [closed, setClosed] = useState(false);
  return (
    <div className="lane">
      {sub.label && (
        <button type="button" className={`lane-head ${sub.tone ? `tone-${sub.tone}` : ""}`} onClick={() => setClosed(!closed)}>
          <span className={`twist ${closed ? "" : "is-open"}`}><Icon name="chevron" size={12} /></span>
          {sub.tone === "pinned" && <Icon name="pin" size={13} />}
          <span className="lane-label">{sub.label}</span>
          <span className="count">{sub.tasks.length}</span>
        </button>
      )}
      {!closed && sub.tasks.map((t) => <Card key={t.id} task={t} showList={showListFor(t)} />)}
    </div>
  );
}

/** A board grouped by date and sorted by date too: its columns' own date sub-groups would only repeat the column. */
function sameAxis(groupBy: GroupBy | undefined, sort: SortBy) {
  return (groupBy === "date" && (sort === "date" || sort === "datedeadline")) || (groupBy === "deadline" && sort === "deadline");
}

function Column({ group, view, sort, sectioned, flat }: { group: Group; view: ViewRef; sort: SortBy; sectioned: boolean; flat: boolean }) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const updateSection = useStore((s) => s.updateSection);
  const deleteSection = useStore((s) => s.deleteSection);
  const dropTask = useStore((s) => s.dropTask);
  const create = useCreateTask();
  const drop = useReorderTarget(group.key, ".card[data-id]", (id, index) => void dropTask(view, sort, group, id, index));
  const subs = useMemo<Subgroup[]>(() => (flat ? [{ key: "all", label: "", tasks: group.tasks }] : subgroupTasks(group.tasks, sort)), [group.tasks, sort, flat]);
  const isSection = sectioned && group.key !== "nosection";
  return (
    <section className={`column ${drop.over ? "is-drop" : ""}`} {...drop.props}>
      <header className={`column-head ${group.tone === "overdue" ? "tone-overdue" : ""}`}>
        <GroupSelect tasks={group.tasks} />
        {renaming ? (
          <InlineInput
            initial={group.label}
            onCommit={(v) => {
              void updateSection(group.key, { name: v });
              setRenaming(false);
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <span className="group-label">
            {group.color && <i className="dot" style={{ background: group.color }} />}
            {group.label || "Tasks"}
          </span>
        )}
        <span className="count">{group.tasks.length}</span>
        <span className="push" />
        <button type="button" className="icon-btn" title="Add task to this column" onClick={() => setAdding(true)}>
          <Icon name="plus" size={16} />
        </button>
        {isSection && (
          <Popover align="right" title="Section options" trigger={<span className="icon-btn"><Icon name="dots" /></span>}>
            {(close) => (
              <div className="menu">
                <MenuItem onClick={() => { setRenaming(true); close(); }}><Icon name="edit" size={15} /> Rename</MenuItem>
                <MenuItem danger onClick={() => { void deleteSection(group.key); close(); }}><Icon name="trash" size={15} /> Delete</MenuItem>
              </div>
            )}
          </Popover>
        )}
      </header>
      <div className="column-body" onScroll={(e) => e.currentTarget.classList.toggle("is-scrolled", e.currentTarget.scrollTop > 0)}>
        {adding && (
          <div className="card card-new">
            <InlineInput
              placeholder="Task title"
              onCommit={(v) => {
                void create(v, { ...defaultsForView(view), ...group.patch });
                setAdding(false);
              }}
              onCancel={() => setAdding(false)}
            />
          </div>
        )}
        {subs.map((s) => (
          <Lane key={s.key} sub={s} showListFor={(t) => view.kind !== "list" || t.list_id !== view.id} />
        ))}
        {!group.tasks.length && !adding && <div className="column-empty">No tasks</div>}
      </div>
      {drop.line}
    </section>
  );
}

export function KanbanView({ view, groups, sectioned, sort, groupBy, side = false }: { view: ViewRef; groups: Group[]; sectioned: boolean; sort: SortBy; groupBy?: GroupBy; side?: boolean }) {
  const addSection = useStore((s) => s.addSection);
  const [adding, setAdding] = useState(false);
  const flat = sameAxis(groupBy, sort);
  // Next 7 Days (desktop): a list floats at the board's right, over the columns as they scroll under it;
  // the board ends with room for it, so its last column comes out from under it. Narrow boards go without.
  const wrap = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  const days = side && !isMobile && view.kind === "smart" && view.id === "next7";
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!days || !el) return;
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= 760));
    ro.observe(el);
    return () => ro.disconnect();
  }, [days]);
  const floating = days && wide;
  const board = (
    <div className="kanban">
      {groups.map((g) =>
        g.module ? <ModuleBlock key={g.key} group={g} layout="column" /> : <Column key={g.key} group={g} view={view} sort={sort} sectioned={sectioned} flat={flat} />,
      )}
      {sectioned && (
        <section className="column column-add">
          {adding ? (
            <InlineInput
              placeholder="Section name"
              onCommit={(v) => {
                void addSection((view as { id: string }).id, v);
                setAdding(false);
              }}
              onCancel={() => setAdding(false)}
            />
          ) : (
            <button type="button" className="ghost-btn" onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} /> Add section
            </button>
          )}
        </section>
      )}
    </div>
  );
  // Phone: the edge strip sits beside the board (not in it), so a swipe from the edge never pans the board.
  if (isMobile)
    return (
      <div className="kanban-wrap">
        {board}
        <EdgeCatch />
      </div>
    );
  if (!days) return board;
  return (
    <div className={`kanban-wrap ${floating ? "has-side" : ""}`} ref={wrap}>
      {board}
      {floating && <SideColumn />}
    </div>
  );
}

/** One group of the floating list (a section, Overdue, This Week …): its cards, and a drop target. */
function SideGroup({ group, view, sort }: { group: Group; view: TaskViewRef; sort: SortBy }) {
  const [closed, setClosed] = useState(false);
  const dropTask = useStore((s) => s.dropTask);
  const drop = useReorderTarget(group.key, ".card[data-id]", (id, index) => void dropTask(view, sort, group, id, closed ? group.tasks.length : index));
  return (
    <section className={`side-group ${drop.over ? "is-drop" : ""}`} {...drop.props}>
      {group.label && (
        <button type="button" className={`lane-head ${group.tone ? `tone-${group.tone}` : ""}`} onClick={() => setClosed(!closed)}>
          <span className={`twist ${closed ? "" : "is-open"}`}><Icon name="chevron" size={12} /></span>
          {group.color && <i className="dot" style={{ background: group.color }} />}
          <span className="lane-label">{group.label}</span>
          <span className="count">{group.tasks.length}</span>
        </button>
      )}
      {!closed && group.tasks.map((t) => <Card key={t.id} task={t} showList={view.kind !== "list" || t.list_id !== view.id} />)}
      {!closed && !group.tasks.length && <div className="column-empty">No tasks</div>}
      {drop.line}
    </section>
  );
}

/**
 * The list floating at the right of Next 7 Days' board: This Week to begin
 * with (with last weeks' left-overs), or any view or list (its title picks
 * one). Its groups are the view's own: a list's sections, This Week's
 * Overdue and This Week. Cards move between it and the days.
 */
function SideColumn() {
  const view = useStore((s) => s.boardSide);
  const setView = useStore((s) => s.setBoardSide);
  const lists = useStore((s) => s.lists);
  const sections = useStore((s) => s.sections);
  const tasks = useStore((s) => s.tasks);
  const settings = useStore((s) => s.settings);
  const lingering = useStore((s) => s.lingering);
  const showCompleted = useStore((s) => s.showCompleted);
  const create = useCreateTask();
  const [adding, setAdding] = useState(false);
  // A list that was deleted meanwhile: back to This Week.
  const live: TaskViewRef = view.kind === "list" && !lists.some((l) => l.id === view.id) ? { kind: "smart", id: "thisweek" } : view;
  const prefs = useMemo(() => computePrefs(live, lists, settings), [live, lists, settings]);
  const groups = useMemo(() => {
    const data = { lists, sections, tasks, hidden: hiddenLists(settings), lingering };
    // Its own grouping, as in its view; a board's columns become groups here.
    return groupTasks(tasksForView(live, data, showCompleted), { group_by: prefs.group_by, sort_by: prefs.sort_by }, live, data, undefined, parseRanks(settings[orderKey(viewKey(live), prefs.sort_by)]));
  }, [live, lists, sections, tasks, settings, prefs, lingering, showCompleted]);
  const count = groups.reduce((n, g) => n + g.tasks.length, 0);
  const same = (v: TaskViewRef) => v.kind === live.kind && v.id === live.id;
  return (
    <PaneKey.Provider value="side">
      <aside className="board-side" aria-label="List beside the days">
        <header className="board-side-head">
          <Popover
            className="board-side-pick"
            title="Show in this column"
            trigger={
              <span className="board-side-title">
                <ViewDot view={live} />
                <b>{viewTitle(live, lists)}</b>
                <Icon name="chevron" size={12} />
              </span>
            }
          >
            {(close) => (
              <div className="menu menu-scroll">
                {SMART_VIEWS.filter((v) => v.id !== "trash" && v.id !== "completed" && v.id !== "next7").map((v) => (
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
          <button type="button" className="icon-btn" title="Add a task here" onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} />
          </button>
        </header>
        <div className="board-side-body" onScroll={(e) => e.currentTarget.classList.toggle("is-scrolled", e.currentTarget.scrollTop > 0)}>
          {adding && (
            <div className="card card-new">
              <InlineInput
                placeholder="Task title"
                onCommit={(v) => {
                  void create(v, defaultsForView(live));
                  setAdding(false);
                }}
                onCancel={() => setAdding(false)}
              />
            </div>
          )}
          {groups.filter((g) => !g.module).map((g) => (
            <SideGroup key={g.key} group={g} view={live} sort={prefs.sort_by} />
          ))}
        </div>
      </aside>
    </PaneKey.Provider>
  );
}

/**
 * Phone: a thin strip over the board's left edge. A swipe in from the edge
 * starts on it instead of on the board, so the board does not scroll sideways
 * (nor along while the lists open); the edge swipe opens them. A tap on it
 * goes on to what lies under it.
 */
function EdgeCatch() {
  return (
    <div
      className="edge-catch"
      aria-hidden="true"
      onClick={(e) => {
        const strip = e.currentTarget;
        const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el !== strip && !strip.contains(el));
        under?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
      }}
    />
  );
}
