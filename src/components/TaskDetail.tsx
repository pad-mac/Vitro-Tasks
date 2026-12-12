import { useEffect, useRef, useState } from "react";
import { SubtaskList, useEditorScroll } from "./EditorParts";
import { NotesEditor } from "./NotesEditor";
import { ParsedChips } from "./ParsedChips";
import { formatDateTime, todayKey } from "../lib/dates";
import { horizonOverdue } from "../lib/horizon";
import { hasTokens, parseQuick, quickPatch } from "../lib/quickparse";
import { PRIORITY_LABELS, subtasksOf } from "../lib/views";
import type { Task } from "../shared/schema";
import { useStore } from "../store";
import { Check, DateField, DeadlineField, FadeText, Flag, FloatingPanel, Icon, ListChooser, MenuItem, Popover, Rich, usePresence } from "./ui";
import { hasLink } from "../lib/rich";

/**
 * Text field that edits locally and saves shortly after typing stops, or on blur.
 * A draft belongs to the task it was started for: it saves through `save(thatTaskId, text)`
 * and is never shown or saved for another task (switching tasks saves it to its own first).
 */
export function useDraft(
  value: string,
  taskId: string,
  save: (id: string, v: string) => void,
  /**
   * Called once writing ends (blur, Enter, leaving) with the text and the text writing
   * started from; may take it over (and save it itself) by returning the text to show instead.
   */
  commit?: (id: string, text: string, origin: string) => string | null,
) {
  // `base`: the task's text when the draft last matched it (a draft equal to it has nothing to save).
  // `origin`: the text when writing started.
  const [draft, setDraft] = useState({ id: taskId, text: value, base: value, origin: value });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(draft);
  latest.current = draft;
  const saveRef = useRef(save);
  saveRef.current = save;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const flush = () => {
    clearTimeout(timer.current);
    const d = latest.current;
    if (d.text === d.base) return;
    saveRef.current(d.id, d.text);
    latest.current = { ...d, base: d.text };
    setDraft((x) => (x.id === d.id ? { ...x, base: d.text } : x));
  };
  /** Writing ended: the commit step may take the text over, else it is saved as it is. */
  const finish = () => {
    const d = latest.current;
    const fn = commitRef.current;
    const taken = fn && d.text !== d.origin ? fn(d.id, d.text, d.origin) : null;
    if (taken === null) flush();
    else clearTimeout(timer.current);
    const text = taken ?? latest.current.text;
    const next = { ...latest.current, text, base: taken === null ? latest.current.base : text, origin: text };
    latest.current = next;
    setDraft((x) => (x.id === d.id ? next : x));
  };
  // Another task: what was typed goes to the task it was typed for, then the new text loads.
  useEffect(() => {
    if (latest.current.id === taskId) return;
    finish();
    const next = { id: taskId, text: value, base: value, origin: value };
    latest.current = next;
    setDraft(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);
  // Leaving: what was typed is kept.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => finish(), []);
  // Pick up changes made elsewhere (sync, quick add) while not typing.
  useEffect(() => {
    if (latest.current.id !== taskId || document.activeElement?.getAttribute("data-draft") === taskId) return;
    const next = { id: taskId, text: value, base: value, origin: value };
    latest.current = next;
    setDraft(next);
  }, [value, taskId]);
  const mine = draft.id === taskId;
  return {
    // Never another task's text, not even for the one render before the switch above.
    value: mine ? draft.text : value,
    "data-draft": taskId,
    onChange: (e: { target: { value: string } }) => {
      const cur = latest.current.id === taskId ? latest.current : { id: taskId, text: value, base: value, origin: value };
      const next = { ...cur, text: e.target.value };
      latest.current = next;
      setDraft(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 500);
    },
    onBlur: finish,
  };
}

/** Words that lead into a date, time or repeat: typed after them, they are read together. */
const LEADS = new Set([
  "at", "on", "am", "um", "by", "due", "bis", "in", "next", "this", "for", "für", "every", "jeden", "jede", "jedes", "alle",
  "from", "von", "to", "-", "–", "nächsten", "nächste", "nächster", "diese", "diesen", "kommenden", "kommende", "the", "of", "der", "dieser", "fällig", "gegen", "ab", "until",
]);

/**
 * What was typed into a title since writing started: the words between the
 * ones it shares with `origin` at the start and at the end (with the leading
 * words in front that belong to a date: "at", "next", …).
 */
export function typedPart(origin: string, text: string): { before: string; typed: string; after: string } | null {
  const a = origin.trim().split(/\s+/).filter(Boolean);
  const b = text.trim().split(/\s+/).filter(Boolean);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let post = 0;
  while (post < a.length - pre && post < b.length - pre && a[a.length - 1 - post] === b[b.length - 1 - post]) post++;
  if (pre + post >= b.length) return null;
  while (pre > 0 && LEADS.has(b[pre - 1].toLowerCase())) pre--;
  return { before: b.slice(0, pre).join(" "), typed: b.slice(pre, b.length - post).join(" "), after: b.slice(b.length - post).join(" ") };
}

/**
 * The editor's title, once writing ends: what was typed into it is read as in
 * the quick add (dates, times, ^deadline, !priority, #list, at place, repeats).
 * Words already in the title before stay as they are. Returns the title without
 * the recognised words, or null when there were none.
 */
export function commitTitle(id: string, text: string, origin: string): string | null {
  const st = useStore.getState();
  const t = st.tasks.find((x) => x.id === id);
  const part = t && typedPart(origin, text);
  if (!t || !part) return null;
  const p = parseQuick(part.typed);
  if (!hasTokens(p)) return null;
  const title = [part.before, p.title, part.after].filter(Boolean).join(" ");
  if (!title) return null;
  const next = quickPatch({ ...p, title }, t, st.lists, st.sections) as Record<string, unknown>;
  // A subtask goes with its parent: no list or section of its own.
  if (t.parent_id) {
    delete next.list_id;
    delete next.section_id;
  }
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) if (k !== "id" && v !== (t as unknown as Record<string, unknown>)[k]) patch[k] = v;
  void st.updateTask(id, patch as Partial<Task>);
  return title;
}

function autoGrow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

type Draft = ReturnType<typeof useDraft>;


/**
 * A text field that shows its links as clickable links while not being edited.
 * Clicking anywhere else in the text switches to editing.
 */
function RichField({
  draft,
  className,
  placeholder,
  rows,
  singleLine,
}: {
  draft: Draft;
  className: string;
  placeholder: string;
  rows: number;
  singleLine?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => autoGrow(ref.current), [draft.value, editing]);
  useEffect(() => {
    if (!editing) return;
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);
  if (!editing && draft.value && hasLink(draft.value)) {
    return (
      <div
        className={`${className} rich-view`}
        role="textbox"
        tabIndex={0}
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest("a")) return;
          e.preventDefault();
          setEditing(true);
        }}
        onFocus={() => setEditing(true)}
      >
        <Rich text={draft.value} />
      </div>
    );
  }
  return (
    <textarea
      ref={ref}
      className={className}
      rows={rows}
      placeholder={placeholder}
      {...draft}
      onBlur={() => {
        draft.onBlur();
        setEditing(false);
      }}
      onKeyDown={(e) => {
        if (singleLine && e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
    />
  );
}

function ListPicker({ listId, onPick, prefer = "above" }: { listId: string | null; onPick: (id: string | null) => void; prefer?: "above" | "below" }) {
  const lists = useStore((s) => s.lists);
  const list = lists.find((l) => l.id === listId);
  return (
    <Popover
      prefer={prefer}
      trigger={
        <span className="foot-trigger">
          {list ? <i className="dot" style={{ background: list.color }} /> : <Icon name="inbox" size={14} />}
          <FadeText floor={44}>{list?.name ?? "Inbox"}</FadeText>
        </span>
      }
    >
      {(close) => (
        <ListChooser
          current={listId}
          onPick={(id) => {
            onPick(id);
            close();
          }}
        />
      )}
    </Popover>
  );
}

function PriorityPicker({ priority, onPick }: { priority: number; onPick: (p: number) => void }) {
  return (
    <Popover align="right" title={`Priority: ${PRIORITY_LABELS[priority]}`} trigger={<span className="icon-btn"><Flag priority={priority} /></span>}>
      {(close) => (
        <div className="menu">
          {[3, 2, 1, 0].map((p) => (
            <MenuItem key={p} active={p === priority} onClick={() => { onPick(p); close(); }}>
              <Flag priority={p} size={15} /> {PRIORITY_LABELS[p]}
            </MenuItem>
          ))}
        </div>
      )}
    </Popover>
  );
}

/**
 * The task editor. `sheet`: the phone's sheet (`full`: pulled up to full
 * screen), with the list, deadline, priority and more in a row of their own
 * under the date, so long dates get the whole first row.
 */
export function TaskDetail({ task, variant, full = false }: { task: Task; variant: "pane" | "popup" | "sheet"; full?: boolean }) {
  // The frame lasts (no replayed slide-in); everything inside is the task's own and starts afresh
  // for another task, so nothing typed, picked or open for one can reach the next.
  return (
    <aside className={`detail detail-${variant === "sheet" ? "pane detail-sheet" : variant}`}>
      <TaskEditor key={task.id} task={task} variant={variant} full={full} />
    </aside>
  );
}

function TaskEditor({ task, variant, full }: { task: Task; variant: "pane" | "popup" | "sheet"; full: boolean }) {
  const anchor = useStore((s) => s.anchor);
  const sections = useStore((s) => s.sections);
  const tasks = useStore((s) => s.tasks);
  const update = useStore((s) => s.updateTask);
  const toggle = useStore((s) => s.toggleTask);
  const del = useStore((s) => s.requestDelete);
  const duplicate = useStore((s) => s.duplicateTask);
  const wontDo = useStore((s) => s.setWontDo);
  const select = useStore((s) => s.select);
  const paneOnce = useStore((s) => s.paneOnce);
  const openInPane = useStore((s) => s.openInPane);
  const showDetails = useStore((s) => s.showDetails);
  const setShowDetails = useStore((s) => s.setShowDetails);
  const today = todayKey();

  // Each saves to the task its draft was made for (the id comes with the draft, not from this render).
  const title = useDraft(task.title, task.id, (id, v) => void update(id, { title: v }), commitTitle);
  const notes = useDraft(task.notes, task.id, (id, v) => void update(id, { notes: v }));
  const bodyRef = useRef<HTMLDivElement>(null);
  useEditorScroll(bodyRef);

  const listSections = sections.filter((s) => s.list_id === task.list_id && !s.kind).sort((a, b) => a.position - b.position);
  const section = listSections.find((s) => s.id === task.section_id);
  const subs = subtasksOf(tasks, task.id);
  const parent = task.parent_id ? tasks.find((t) => t.id === task.parent_id) : null;
  const open = task.status === 0;

  const back = (
    <button type="button" className="icon-btn pane-back" title="Back" onClick={() => select(null)}>
      <Icon name="back" size={16} />
    </button>
  );
  const dates = (
    <>
      <DateField
        ghost
        date={task.start_date}
        time={task.start_time}
        placeholder="Date"
        tone={open && ((task.start_date !== null && task.start_date < today) || (!task.start_date && horizonOverdue(task.horizon, today))) ? "overdue" : undefined}
        horizon={task.horizon}
        onHorizon={task.repeat ? undefined : (h) => void update(task.id, { horizon: h })}
        repeat={task.parent_id ? undefined : task.repeat}
        onRepeat={task.parent_id ? undefined : (r) => void update(task.id, { repeat: r })}
        onChange={(d, t) =>
          void update(task.id, {
            start_date: d,
            start_time: d ? t : null,
            ...(d && task.end_date && task.end_date >= d ? {} : { end_date: null, end_time: null }),
          })
        }
      />
      {task.start_date && (
        <>
          <span className="arrow">–</span>
          <DateField
            ghost
            icon=""
            className="is-end"
            date={task.end_date ?? (task.end_time ? task.start_date : null)}
            time={task.end_time}
            placeholder="End"
            onChange={(d, t) => {
              const ok = d !== null && d >= task.start_date!;
              void update(task.id, { end_date: ok && d > task.start_date! ? d : null, end_time: ok ? t : null });
            }}
          />
        </>
      )}
    </>
  );
  const deadline = (
    <DeadlineField
      date={task.deadline_date}
      time={task.deadline_time}
      open={open}
      onChange={(d, t) => void update(task.id, { deadline_date: d, deadline_time: d ? t : null })}
    />
  );
  const priority = <PriorityPicker priority={task.priority} onPick={(p) => void update(task.id, { priority: p })} />;
  const listPart = (
    <>
      {!task.parent_id && <ListPicker prefer="above" listId={task.list_id} onPick={(id) => void update(task.id, { list_id: id })} />}
      {!task.parent_id && listSections.length > 0 && (
        <Popover prefer="above" trigger={<span className="foot-trigger is-quiet"><FadeText floor={44}>{section?.name ?? "No section"}</FadeText></span>}>
          {(close) => (
            <div className="menu menu-scroll">
              <MenuItem active={!section} onClick={() => { void update(task.id, { section_id: null }); close(); }}>No section</MenuItem>
              {listSections.map((s) => (
                <MenuItem key={s.id} active={s.id === task.section_id} onClick={() => { void update(task.id, { section_id: s.id }); close(); }}>
                  {s.name}
                </MenuItem>
              ))}
            </div>
          )}
        </Popover>
      )}
    </>
  );
  const more = (
    <Popover prefer="above" align="right" title="More" trigger={<span className="icon-btn"><Icon name="dots" /></span>}>
      {(close) => (
        <div className="menu">
          <MenuItem onClick={() => { void update(task.id, { pinned: task.pinned ? 0 : 1 }); close(); }}>
            <Icon name="pin" size={15} /> {task.pinned ? "Unpin" : "Pin"}
          </MenuItem>
          <MenuItem onClick={() => { void duplicate(task.id); close(); }}>
            <Icon name="copy" size={15} /> Duplicate
          </MenuItem>
          <MenuItem onClick={() => { void setShowDetails(!showDetails); close(); }}>
            <Icon name="notes" size={15} /> {showDetails ? "Hide Details" : "Show Details"}
          </MenuItem>
          {open && (
            <MenuItem onClick={() => { void wontDo(task.id); close(); }}>
              <Icon name="ban" size={15} /> Won't Do
            </MenuItem>
          )}
          <MenuItem danger onClick={() => { del(task.id); close(); }}>
            <Icon name="trash" size={15} /> Delete
          </MenuItem>
        </div>
      )}
    </Popover>
  );

  return (
    <>
      <header className="detail-head">
        {variant === "pane" && back}
        <Check done={!open} wontDo={task.status === 2} priority={task.priority} onToggle={() => void toggle(task.id)} />
        <i className="vr" />
        {dates}
        {variant !== "sheet" && (
          <>
            <span className="push" />
            {deadline}
            {priority}
          </>
        )}
        {variant === "pane" && (
          <button type="button" className="icon-btn pane-close" title="Close" onClick={() => select(null)}>
            <Icon name="x" size={14} />
          </button>
        )}
      </header>
      <div className="detail-body" ref={bodyRef}>
        {parent && (
          <button type="button" className="crumb" onClick={() => (paneOnce ? openInPane(parent.id) : select(parent.id, anchor))}>
            <span className="flip"><Icon name="chevron" size={12} /></span> {parent.title}
          </button>
        )}
        <RichField draft={title} className="detail-title" rows={1} placeholder="What would you like to do?" singleLine />
        <NotesEditor draft={notes} className="detail-notes" placeholder="Description" />
        {!task.parent_id && <SubtaskList parent={task} subs={subs} onOpen={(id) => (paneOnce ? openInPane(id) : select(id, anchor))} />}
      </div>

      {variant === "sheet" && (
        <div className="detail-bar">
          {full && back}
          {listPart}
          <span className="push" />
          {deadline}
          {priority}
          {more}
        </div>
      )}
      {variant !== "sheet" && (
        <footer className="detail-foot">
          {listPart}
          <span className="push" />
          {variant === "popup" && (
            <button type="button" className="icon-btn" title="Open in the side pane" aria-label="Open in the side pane" onClick={() => openInPane(task.id)}>
              <Icon name="expand" size={15} />
            </button>
          )}
          {more}
        </footer>
      )}
    </>
  );
}

/** The editor as a floating card next to whatever was clicked (board, timeline, calendar). */
export function TaskPopup({ task }: { task: Task | null }) {
  const anchor = useStore((s) => s.anchor);
  const select = useStore((s) => s.select);
  // Without a clicked element (a shortcut, a menu), open in the middle of the window.
  const at = anchor ?? { x: innerWidth / 2 - 210, y: 90, w: 0, h: 0 };
  const [shown, closing] = usePresence(task ? { task, at } : null);
  if (!shown) return null;
  return (
    <FloatingPanel anchor={shown.at} onClose={() => select(null)} className="task-popup" closing={closing}>
      <TaskDetail task={shown.task} variant="popup" />
    </FloatingPanel>
  );
}

/** New-task card: opens after dragging over days or hours in the calendar. */
export function Composer() {
  const composer = useStore((s) => s.composer);
  const close = useStore((s) => s.closeComposer);
  const addTask = useStore((s) => s.addTask);
  const lists = useStore((s) => s.lists);
  const sections = useStore((s) => s.sections);
  const [draft, setDraft] = useState<Partial<Task>>({});
  const [title, setTitle] = useState("");
  useEffect(() => {
    if (!composer) return;
    setDraft(composer.base);
    setTitle("");
  }, [composer]);
  const [shown, closing] = usePresence(composer);
  if (!shown) return null;
  const today = todayKey();
  // What the title says (a time, a day, a priority …) shows at once in the card and wins over what was dragged.
  const parsed = parseQuick(title);
  const d = quickPatch(parsed, { ...shown.base, ...draft }, lists, sections, today);
  const create = () => {
    if (!parsed.title) return close();
    void addTask(d);
    close();
  };
  const range =
    d.start_date &&
    `${formatDateTime(d.start_date, d.start_time ?? null, today)}${
      d.end_date ? ` – ${formatDateTime(d.end_date, d.end_time ?? null, today)}` : d.end_time ? ` – ${d.end_time}` : ""
    }`;
  return (
    <FloatingPanel anchor={shown.anchor} onClose={close} className="task-popup composer" closing={closing}>
      <div className="detail detail-popup">
        <header className="detail-head">
          <span className="composer-date accent-text">
            <Icon name="calendar" size={14} /> {range || "No date"}
          </span>
          <span className="push" />
          <DeadlineField
            date={d.deadline_date ?? null}
            time={d.deadline_time ?? null}
            onChange={(date, time) => setDraft({ ...draft, deadline_date: date, deadline_time: date ? time : null })}
          />
          <PriorityPicker priority={d.priority ?? 0} onPick={(p) => setDraft({ ...draft, priority: p })} />
        </header>
        <div className="detail-body">
          <input
            autoFocus
            className="detail-title"
            placeholder="What would you like to do?"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") create();
            }}
          />
          {(parsed.repeat || parsed.location || parsed.sectionQuery) && (
            <div className="composer-chips">
              <ParsedChips value={title} extrasOnly />
            </div>
          )}
        </div>
        <footer className="detail-foot">
          <ListPicker listId={d.list_id ?? null} onPick={(id) => setDraft({ ...draft, list_id: id })} />
          <span className="push" />
          <button type="button" className="btn is-primary" disabled={!title.trim()} onClick={create}>
            Add
          </button>
        </footer>
      </div>
    </FloatingPanel>
  );
}
