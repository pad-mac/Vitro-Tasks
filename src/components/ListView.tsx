import { useState } from "react";
import { defaultsForView, type Group, type ViewRef } from "../lib/views";
import type { SortBy } from "../shared/schema";
import { useStore } from "../store";
import { AddBar, GhostRow, TaskRow, useReorderTarget } from "./tasks";
import { GroupSelect } from "./Select";
import { ModuleBlock } from "./Modules";
import { Icon, InlineInput, MenuItem, Popover } from "./ui";

function GroupBlock({ group, view, sectioned, sort, reorder }: { group: Group; view: ViewRef; sectioned: boolean; sort: SortBy; reorder: boolean }) {
  const [collapsed, setCollapsed] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const updateSection = useStore((s) => s.updateSection);
  const deleteSection = useStore((s) => s.deleteSection);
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
          {isSection && (
            <Popover className="hover-reveal" trigger={<Icon name="dots" size={14} />} title="Section options">
              {(close) => (
                <div className="menu">
                  <MenuItem onClick={() => { setRenaming(true); close(); }}>Rename section</MenuItem>
                  <MenuItem danger onClick={() => { void deleteSection(group.key); close(); }}>Delete section</MenuItem>
                </div>
              )}
            </Popover>
          )}
        </header>
      )}
      {!collapsed && group.tasks.map((t) => (t.ghostOf ? <GhostRow key={t.id} task={t} /> : <TaskRow key={t.id} task={t} showList={view.kind !== "list" || t.list_id !== view.id} />))}
      {!collapsed && group.label && !group.tasks.length && <div className="group-empty">No tasks</div>}
      {!collapsed && drop.line}
    </section>
  );
}

export function ListView({ view, groups, sectioned, sort }: { view: ViewRef; groups: Group[]; sectioned: boolean; sort: SortBy }) {
  const addSection = useStore((s) => s.addSection);
  const [adding, setAdding] = useState(false);
  const total = groups.reduce((n, g) => n + g.tasks.length, 0);
  
  const completedView = view.kind === "smart" && view.id === "completed";
  const selecting = useStore((s) => !!s.selecting);
  return (
    <div className="list-view">
      <div className="list-inner">
        {!completedView && !selecting && <AddBar base={defaultsForView(view)} />}
        {groups.map((g) =>
          g.module ? <ModuleBlock key={g.key} group={g} layout="wide" /> : <GroupBlock key={g.key} group={g} view={view} sectioned={sectioned} sort={sort} reorder={!completedView} />,
        )}
        {!total && !groups.some((g) => g.label) && (
          <div className="empty">
                        <p>{completedView ? "Nothing completed yet." : "Nothing here. Type above to add a task."}</p>
          </div>
        )}
        {sectioned && !selecting &&
          (adding ? (
            <div className="add-section">
              <InlineInput
                placeholder="Section name"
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
