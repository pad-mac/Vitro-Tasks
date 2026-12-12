import { useMemo, useRef, useState } from "react";
import { todayKey } from "../lib/dates";
import { isMobile } from "../lib/platform";
import { defaultsForView, type Group, type ViewRef } from "../lib/views";
import type { SortBy, Task } from "../shared/schema";
import { useStore } from "../store";
import { openAddSheet } from "./Mobile";
import { AddBar, GhostRow, TaskRow, useCreateTask, useReorderTarget } from "./tasks";
import { GroupSelect } from "./Select";
import { ModuleBlock } from "./Modules";
import { Icon, InlineInput } from "./ui";

/** A new task typed in place at the end of a section (the phone opens its add sheet instead). Enter adds it and starts the next. */
function AddRow({ base, onDone }: { base: Partial<Task>; onDone: () => void }) {
  const [value, setValue] = useState("");
  const create = useCreateTask();
  // Escape ends it without adding (and a blur after that adds nothing either).
  const ended = useRef(false);
  const end = (add: boolean) => {
    if (ended.current) return;
    ended.current = true;
    if (add && value.trim()) void create(value, base);
    onDone();
  };
  return (
    <div className="task-row add-row">
      <span className="check" />
      <div className="task-main">
        <div className="task-line">
          <input
            autoFocus
            className="inline-input inline-bare"
            value={value}
            placeholder="New task"
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (!value.trim()) return end(false);
                void create(value, base);
                setValue("");
              } else if (e.key === "Escape") end(false);
            }}
            onBlur={() => end(true)}
          />
        </div>
      </div>
    </div>
  );
}

function GroupBlock({ group, view, sectioned, sort, reorder, canAdd }: { group: Group; view: ViewRef; sectioned: boolean; sort: SortBy; reorder: boolean; canAdd: boolean }) {
  const [collapsed, setCollapsed] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const updateSection = useStore((s) => s.updateSection);
  const dropTask = useStore((s) => s.dropTask);
  // Dropping anywhere on a collapsed group puts the task at its end.
  const drop = useReorderTarget(group.key, '.task-row[data-depth="0"]', (id, index) => void dropTask(view, sort, group, id, collapsed ? group.tasks.length : index), reorder);
  const isSection = sectioned && group.key !== "nosection";
  return (
    <section className={`group ${drop.over ? "is-drop" : ""}`} {...drop.props}>
      {group.label && (
        <header className={`group-head ${group.tone === "overdue" ? "tone-overdue" : ""}`}>
          <GroupSelect tasks={group.tasks} />
          <button type="button" className={`twist ${collapsed ? "" : "is-open"}`} onClick={() => setCollapsed(!collapsed)} aria-label="Collapse group">
            <Icon name="chevron" size={12} />
          </button>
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
            <span className="group-label" onDoubleClick={() => isSection && setRenaming(true)}>
              {group.color && <i className="dot" style={{ background: group.color }} />}
              {group.label}
            </span>
          )}
          <span className="count">{group.tasks.length}</span>
          {/* A section's own add: a task typed in at its end (the phone: the add sheet, set to this section). */}
          {isSection && canAdd && (
            <button
              type="button"
              className="icon-btn hover-reveal group-add"
              title="Add task to this section"
              onClick={() => {
                const base = { ...defaultsForView(view), ...group.patch };
                if (isMobile) return openAddSheet(base);
                setCollapsed(false);
                setAdding(true);
              }}
            >
              <Icon name="plus" size={isMobile ? 18 : 14} />
            </button>
          )}
        </header>
      )}
      {!collapsed && group.tasks.map((t) => (t.ghostOf ? <GhostRow key={t.id} task={t} /> : <TaskRow key={t.id} task={t} showList={view.kind !== "list" || t.list_id !== view.id} />))}
      {!collapsed && adding && <AddRow base={{ ...defaultsForView(view), ...group.patch }} onDone={() => setAdding(false)} />}
      {!collapsed && group.label && !group.tasks.length && !adding && <div className="group-empty">No tasks</div>}
      {!collapsed && drop.line}
    </section>
  );
}

/** Today's timed tasks, by time, in a compact block above the rest. */
function TimedBlock({ tasks, view }: { tasks: Task[]; view: ViewRef }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <section className={`group timed-block ${tasks.some((t) => t.end_time && !t.end_date) ? "has-ends" : ""}`}>
      <header className="group-head">
        <GroupSelect tasks={tasks} />
        <button type="button" className={`twist ${collapsed ? "" : "is-open"}`} onClick={() => setCollapsed(!collapsed)} aria-label="Collapse group">
          <Icon name="chevron" size={12} />
        </button>
        <span className="group-label">Scheduled</span>
        <span className="count">{tasks.length}</span>
      </header>
      {!collapsed && (
        <div className="timed-list">
          {tasks.map((t) => (
            <TaskRow key={t.id} task={t} timed showList={view.kind !== "list" || t.list_id !== view.id} />
          ))}
        </div>
      )}
    </section>
  );
}

export function ListView({ view, groups: all, sectioned, sort, timedTop }: { view: ViewRef; groups: Group[]; sectioned: boolean; sort: SortBy; timedTop?: boolean }) {
  const addSection = useStore((s) => s.addSection);
  const [adding, setAdding] = useState(false);
  // Today with its timed tasks on top: they leave their groups for the block (a group they emptied goes too).
  const [timed, groups] = useMemo(() => {
    if (!timedTop || view.kind !== "smart" || view.id !== "today") return [[] as Task[], all];
    const today = todayKey();
    const timed = all
      .flatMap((g) => g.tasks)
      .filter((t) => !t.ghostOf && t.status === 0 && t.start_time && t.start_date === today)
      .sort((a, b) => (a.start_time! < b.start_time! ? -1 : a.start_time! > b.start_time! ? 1 : 0));
    if (!timed.length) return [timed, all];
    const ids = new Set(timed.map((t) => t.id));
    const rest = all
      .map((g) => (g.tasks.some((t) => ids.has(t.id)) ? { ...g, tasks: g.tasks.filter((t) => !ids.has(t.id)) } : g))
      .filter((g, i) => g.tasks.length || !all[i].tasks.length);
    return [timed, rest];
  }, [all, timedTop, view]);
  const total = groups.reduce((n, g) => n + g.tasks.length, 0) + timed.length;
  
  const completedView = view.kind === "smart" && view.id === "completed";
  const selecting = useStore((s) => !!s.selecting);
  return (
    <div className="list-view">
      <div className="list-inner">
        {!completedView && !selecting && <AddBar base={defaultsForView(view)} />}
        {timed.length > 0 && <TimedBlock tasks={timed} view={view} />}
        {groups.map((g) =>
          g.module ? <ModuleBlock key={g.key} group={g} layout="wide" /> : <GroupBlock key={g.key} group={g} view={view} sectioned={sectioned} sort={sort} reorder={!completedView} canAdd={!completedView && !selecting} />,
        )}
        {!total && !groups.some((g) => g.label) && (
          <div className="empty">
                        <p>{completedView ? "Nothing completed yet." : "Nothing here. Type above to add a task."}</p>
          </div>
        )}
        {sectioned && !selecting &&
          (adding ? (
            // A new section: its header, its name being typed.
            <div className="group-head add-section-head">
              <span className="twist-spacer" />
              <InlineInput
                className="inline-bare group-label"
                placeholder="New section"
                onCommit={(v) => {
                  void addSection((view as { id: string }).id, v);
                  setAdding(false);
                }}
                onCancel={() => setAdding(false)}
              />
            </div>
          ) : (
            <button type="button" className="ghost-btn add-section" onClick={() => setAdding(true)}>
              <Icon name="plus" size={14} /> Add section
            </button>
          ))}
      </div>
    </div>
  );
}
