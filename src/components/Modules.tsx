// Modules: blocks in a list that take a section's place (lib/modules). In list
// mode a module spreads across the width; on a board it is a column. The
// rotation: jobs that come round every so often, done in turns (its tiles in a
// grid, stacked in a column). The description: a text written in place. A
// list's Sections button orders and renames its sections and modules, and adds
// new ones.
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { formatDate, todayKey } from "../lib/dates";
import { descriptionConfig, descriptionText, doneToday, dueState, dutiesOf, intervalText, MODULE_KINDS, nextMember, rotationConfig, switchUnit, turnOf } from "../lib/modules";
import { haptic, isMobile } from "../lib/platform";
import type { Group } from "../lib/views";
import type { Duty, DutyUnit, Section } from "../shared/schema";
import { accountKey, useStore } from "../store";
import { NotesEditor } from "./NotesEditor";
import { useDraft } from "./TaskDetail";
import { DateField, Icon, InlineInput, MenuItem, Popover, usePresence } from "./ui";

type Layout = "wide" | "column";

/** A module in a list (`layout` "wide") or as a board's column ("column"). */
export function ModuleBlock({ group, layout }: { group: Group; layout: Layout }) {
  const mod = group.module!;
  if (mod.kind === "rotation") return <RotationModule mod={mod} layout={layout} />;
  if (mod.kind === "description") return <DescriptionModule mod={mod} layout={layout} />;
  // A kind this app does not know yet (from a newer one): its name, and nothing to break.
  return layout === "wide" ? (
    <section className="group module">
      <header className="group-head">
        <span className="group-label">{mod.name}</span>
      </header>
      <div className="group-empty">This module needs a newer version of Vitro Tasks.</div>
    </section>
  ) : (
    <section className="column module-column">
      <header className="column-head">
        <span className="group-label">{mod.name}</span>
      </header>
      <div className="column-empty">This module needs a newer version of Vitro Tasks.</div>
    </section>
  );
}

/** What every module has: its head (name to rename, a count, its tools) over its body, as a list's block or a board's column. */
function ModuleFrame({ mod, layout, count, jobs = 0, children }: { mod: Section; layout: Layout; count?: string; jobs?: number; children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const updateSection = useStore((s) => s.updateSection);
  const openSetup = useStore((s) => s.openModuleSetup);
  const reveal = layout === "wide" ? "hover-reveal" : "";
  const name = renaming ? (
    <InlineInput
      initial={mod.name}
      onCommit={(v) => {
        void updateSection(mod.id, { name: v });
        setRenaming(false);
      }}
      onCancel={() => setRenaming(false)}
    />
  ) : (
    <span className="group-label" onDoubleClick={() => setRenaming(true)}>
      {mod.name}
    </span>
  );
  const tools = (
    <>
      {mod.kind === "rotation" && (
        <button type="button" className={`icon-btn ${reveal}`} title="Set up" onClick={() => openSetup(mod.id)}>
          <Icon name="settings" size={14} />
        </button>
      )}
      <ModuleMenu mod={mod} jobs={jobs} onRename={() => setRenaming(true)} className={reveal} />
    </>
  );
  if (layout === "column")
    return (
      <section className="column module-column" data-module={mod.id}>
        <header className="column-head">
          {name}
          {count && <span className="count">{count}</span>}
          <span className="push" />
          {tools}
        </header>
        <div className="column-body">{children}</div>
      </section>
    );
  return (
    <section className="group module" data-module={mod.id}>
      <header className="group-head">
        <button type="button" className={`twist ${collapsed ? "" : "is-open"}`} onClick={() => setCollapsed(!collapsed)} aria-label="Collapse module">
          <Icon name="chevron" size={12} />
        </button>
        {name}
        <span className="count">{count}</span>
        <span className="push" />
        {tools}
      </header>
      {!collapsed && children}
    </section>
  );
}

function RotationModule({ mod, layout }: { mod: Section; layout: Layout }) {
  const all = useStore((s) => s.duties);
  const duties = useMemo(() => dutiesOf(all, mod.id), [all, mod.id]);
  const members = useMemo(() => rotationConfig(mod).members, [mod]);
  const openSetup = useStore((s) => s.openModuleSetup);
  const today = todayKey();
  // How many are due (today or overdue): the count beside the name.
  const due = duties.filter((d) => d.due && d.due <= today && !doneToday(d, today)).length;
  const count = due > 0 ? `${due} due` : layout === "wide" && duties.length ? String(duties.length) : "";
  return (
    <ModuleFrame mod={mod} layout={layout} count={count} jobs={duties.length}>
      {duties.length ? (
        <div className={`duty-grid ${layout === "column" ? "is-stacked" : ""}`}>
          {duties.map((d) => (
            <DutyTile key={d.id} duty={d} members={members} today={today} />
          ))}
        </div>
      ) : (
        <button type="button" className="module-empty" onClick={() => openSetup(mod.id)}>
          <Icon name="repeat" size={16} />
          <span>
            <b>Set up {mod.name}</b>
            <em>Jobs that come round every so often, done in turns.</em>
          </span>
        </button>
      )}
    </ModuleFrame>
  );
}

/** A text written in place, like a task's description (saved shortly after typing stops). */
function DescriptionModule({ mod, layout }: { mod: Section; layout: Layout }) {
  const updateSection = useStore((s) => s.updateSection);
  const draft = useDraft(descriptionText(mod), mod.id, (id, v) => void updateSection(id, { config: descriptionConfig(v) }));
  return (
    <ModuleFrame mod={mod} layout={layout}>
      <div className="module-text">
        <NotesEditor draft={draft} className="module-notes" placeholder="Write here" />
      </div>
    </ModuleFrame>
  );
}

function ModuleMenu({ mod, jobs, onRename, className }: { mod: Section; jobs: number; onRename: () => void; className: string }) {
  const openSetup = useStore((s) => s.openModuleSetup);
  const deleteSection = useStore((s) => s.deleteSection);
  const [sure, setSure] = useState(false);
  return (
    <Popover align="right" className={className} title="Module options" trigger={<span className="icon-btn"><Icon name="dots" size={14} /></span>}>
      {(close) => (
        <div className="menu">
          {mod.kind === "rotation" && <MenuItem onClick={() => { openSetup(mod.id); close(); }}><Icon name="settings" size={15} /> Set up</MenuItem>}
          <MenuItem onClick={() => { onRename(); close(); }}><Icon name="edit" size={15} /> Rename</MenuItem>
          <div className="cm-sep" />
          {sure ? (
            <MenuItem danger onClick={() => { void deleteSection(mod.id); close(); }}>
              <Icon name="trash" size={15} /> {jobs ? `Delete with its ${jobs} job${jobs === 1 ? "" : "s"}` : "Delete for good"}
            </MenuItem>
          ) : (
            <MenuItem danger onClick={() => setSure(true)}><Icon name="trash" size={15} /> Delete module</MenuItem>
          )}
        </div>
      )}
    </Popover>
  );
}

/** A member's mark: the first letter. */
const initials = (name: string) => (name.trim()[0] ?? "?").toUpperCase();

function DutyTile({ duty, members, today }: { duty: Duty; members: string[]; today: string }) {
  const markDuty = useStore((s) => s.markDuty);
  const undoDuty = useStore((s) => s.undoDuty);
  const updateDuty = useStore((s) => s.updateDuty);
  const done = doneToday(duty, today);
  const turn = turnOf(duty, members);
  const state = dueState(duty, today);
  const toggle = () => {
    if (done) {
      haptic("light");
      void undoDuty(duty.id);
    } else {
      haptic("success");
      void markDuty(duty.id, turn);
    }
  };
  const next = nextMember(members, turn);
  const status = done ? `Done${duty.last_by ? ` by ${duty.last_by}` : ""}` : state.text;
  // Done today: when it comes round again instead of how often.
  const after = done ? `next ${duty.due ? formatDate(duty.due, today) : "not planned"}` : intervalText(duty.every, duty.unit).toLowerCase();
  const tone = done ? "done" : state.kind;
  return (
    <div className={`duty-tile tone-${tone}`}>
      <div className="duty-text">
        <span className="duty-title">{duty.title || "Untitled"}</span>
        <span className="duty-due">
          {status}
          <i className="duty-every"> · {after}</i>
        </span>
      </div>
      {/* Whose turn: in the middle of the room between the text and the check. */}
      <div className="duty-mid">
        {members.length > 0 && (
          <Popover
            className="duty-who-pop"
            title="Whose turn"
            trigger={
              <span className="duty-who">
                <span className="duty-who-mark"><i className="member-avatar">{initials(turn)}</i></span>
                <span className="duty-who-name">{done ? `${turn} next` : turn}</span>
                <span className="duty-who-fade" aria-hidden="true"><span>{done ? `${turn} next` : turn}</span></span>
              </span>
            }
          >
            {(close) => (
              <div className="menu">
                <span className="cm-label">Done today by</span>
                {members.map((m) => (
                  <MenuItem
                    key={m}
                    active={done && duty.last_by === m}
                    onClick={() => {
                      haptic("success");
                      // Done again by someone else today: the first "done" is taken back first.
                      void (async () => {
                        if (done) await undoDuty(duty.id);
                        await markDuty(duty.id, m);
                      })();
                      close();
                    }}
                  >
                    <i className="member-avatar">{initials(m)}</i> {m}
                    {!done && m === turn && <em className="menu-hint">turn</em>}
                  </MenuItem>
                ))}
                {members.length > 1 && (
                  <>
                    <div className="cm-sep" />
                    <MenuItem onClick={() => { void updateDuty(duty.id, { turn: next }); close(); }}>
                      <Icon name="repeat" size={15} /> Hand over to {next}
                    </MenuItem>
                  </>
                )}
                {duty.undo && (
                  <MenuItem onClick={() => { void undoDuty(duty.id); close(); }}>
                    <Icon name="undo" size={15} /> Take back the last done
                  </MenuItem>
                )}
              </div>
            )}
          </Popover>
        )}
      </div>
      <button type="button" className={`duty-check ${done ? "is-done" : ""}`} aria-label={done ? "Take back" : `Done${turn ? ` by ${turn}` : ""}`} title={done ? "Take back" : `Done${turn ? ` by ${turn}` : ""}`} onClick={toggle}>
        <Icon name="check" size={15} />
      </button>
    </div>
  );
}

// ---------- Setup ----------

interface Draft {
  key: string;
  id?: string;
  title: string;
  every: number;
  unit: DutyUnit;
  turn: string;
  due: string | null;
  /** The days it had before weeks or months were picked (to go back to). */
  prevDays?: number;
}

let draftKeys = 0;
const UNITS: { value: DutyUnit; label: string }[] = [
  { value: "day", label: "days" },
  { value: "week", label: "weeks" },
  { value: "month", label: "months" },
];

/** The members of the space a list syncs with (to suggest as rotation members). */
function useSpaceMembers(listId: string | undefined): string[] {
  const origin = useStore((s) => s.lists.find((l) => l.id === listId)?.origin);
  const servers = useStore((s) => s.servers);
  const accounts = useStore((s) => s.accounts);
  return useMemo(() => {
    const server = servers.find((x) => x.id === origin);
    if (!server?.account || !server.space) return [];
    const me = accounts[accountKey(server.url, server.account)]?.me;
    return me?.spaces.find((sp) => sp.id === server.space)?.members.map((m) => m.username) ?? [];
  }, [origin, servers, accounts]);
}

/** The setup of the module that is open (store: moduleSetup), as a dialog (a full sheet on the phone). */
export function ModuleSetup() {
  const id = useStore((s) => s.moduleSetup);
  const mod = useStore((s) => s.sections.find((x) => x.id === id && x.kind === "rotation"));
  const [shown, closing] = usePresence(mod ?? null, 120);
  const close = useStore((s) => s.openModuleSetup);
  if (!shown) return null;
  return <RotationSetup key={shown.id} mod={shown} closing={closing} onClose={() => close(null)} />;
}

function RotationSetup({ mod, closing, onClose }: { mod: Section; closing: boolean; onClose: () => void }) {
  const all = useStore((s) => s.duties);
  const saveRotation = useStore((s) => s.saveRotation);
  const today = todayKey();
  const [name, setName] = useState(mod.name);
  const [members, setMembers] = useState<string[]>(() => rotationConfig(mod).members);
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    dutiesOf(all, mod.id).map((d) => ({ key: `k${++draftKeys}`, id: d.id, title: d.title, every: d.every, unit: d.unit, turn: d.turn, due: d.due })),
  );
  const [who, setWho] = useState("");
  const suggest = useSpaceMembers(mod.list_id).filter((m) => !members.some((x) => x.toLowerCase() === m.toLowerCase()));
  const lastRow = useRef<HTMLInputElement | null>(null);
  const [focusNew, setFocusNew] = useState(false);
  useEffect(() => {
    if (!focusNew) return;
    lastRow.current?.focus();
    setFocusNew(false);
  }, [focusNew]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A menu open inside (a unit, a date, a turn) takes its Escape first.
      if (e.key !== "Escape" || document.querySelector(".pop-panel")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const addMember = (raw: string) => {
    const m = raw.trim();
    if (!m || members.some((x) => x.toLowerCase() === m.toLowerCase())) return;
    setMembers([...members, m]);
    setWho("");
    haptic("selection");
  };
  const removeMember = (m: string) => setMembers(members.filter((x) => x !== m));
  const moveMember = (m: string, by: number) => {
    const i = members.indexOf(m);
    const j = i + by;
    if (i < 0 || j < 0 || j >= members.length) return;
    const next = [...members];
    [next[i], next[j]] = [next[j], next[i]];
    setMembers(next);
  };
  const patch = (key: string, p: Partial<Draft>) => setDrafts(drafts.map((d) => (d.key === key ? { ...d, ...p } : d)));
  const setEvery = (d: Draft, p: { every?: number; unit?: DutyUnit }) => patch(d.key, p.unit && p.unit !== d.unit ? switchUnit(d, p.unit) : p);
  // The line being typed in stays in view: the sheet gets shorter when the keyboard comes (the phone).
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    let raf = 0;
    const reveal = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const a = document.activeElement as HTMLElement | null;
        if (a && el.contains(a) && a.matches("input, textarea")) (a.closest<HTMLElement>(".job-row") ?? a).scrollIntoView({ block: "nearest" });
      });
    };
    el.addEventListener("focusin", reveal);
    window.addEventListener("resize", reveal);
    window.visualViewport?.addEventListener("resize", reveal);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("focusin", reveal);
      window.removeEventListener("resize", reveal);
      window.visualViewport?.removeEventListener("resize", reveal);
    };
  }, []);
  const addJob = () => {
    // A new job starts with whoever comes after the last job's turn, due today.
    const prev = drafts[drafts.length - 1];
    setDrafts([...drafts, { key: `k${++draftKeys}`, title: "", every: prev?.every ?? 7, unit: prev?.unit ?? "day", turn: members.length ? nextMember(members, prev?.turn) : "", due: today }]);
    setFocusNew(true);
  };
  const save = () => {
    // A name typed but not yet added counts as added.
    const finalMembers = who.trim() && !members.some((x) => x.toLowerCase() === who.trim().toLowerCase()) ? [...members, who.trim()] : members;
    const duties = drafts
      .filter((d) => d.title.trim())
      .map((d) => ({
        ...(d.id ? { id: d.id } : {}),
        title: d.title.trim(),
        every: Math.max(1, Math.min(999, Math.round(d.every) || 1)),
        unit: d.unit,
        // A turn that is no member any more goes to the first one.
        turn: finalMembers.length ? turnOf({ turn: d.turn }, finalMembers) : "",
        due: d.due,
      }));
    void saveRotation(mod.id, { name, members: finalMembers, duties });
    haptic("success");
    onClose();
  };

  return (
    <div className={`setup-layer ${closing ? "is-closing" : ""}`}>
      <div className="setup-scrim" onMouseDown={onClose} />
      <div className="setup" role="dialog" aria-label={`Set up ${mod.name}`}>
        <header className="setup-head">
          <button type="button" className="setup-cancel" onClick={onClose}>
            Cancel
          </button>
          <b>Set up rotation</b>
          <button type="button" className="btn is-primary setup-save" onClick={save}>
            Save
          </button>
        </header>
        <div className="setup-body" ref={body}>
          <label className="setup-field">
            <span className="micro">Name</span>
            <input className="setup-input" value={name} placeholder="Rotation" onChange={(e) => setName(e.target.value)} />
          </label>

          <div className="setup-field">
            <span className="micro">Members, in turn order</span>
            <div className="setup-members">
              {members.map((m, i) => (
                <span key={m} className="member-chip">
                  {/* The name: its place in the order (with more than one member). */}
                  <Popover
                    className="chip-pop"
                    title={members.length > 1 ? "Turn order" : undefined}
                    trigger={
                      <span className="chip-name">
                        <i className="member-avatar">{initials(m)}</i>
                        <span>{m}</span>
                      </span>
                    }
                  >
                    {(close) => (
                      <div className="menu">
                        <span className="cm-label">{`${i + 1}. in turn`}</span>
                        {i > 0 && (
                          <MenuItem onClick={() => { moveMember(m, -1); close(); }}>
                            <Icon name="arrowup" size={15} /> Earlier
                          </MenuItem>
                        )}
                        {i < members.length - 1 && (
                          <MenuItem onClick={() => { moveMember(m, 1); close(); }}>
                            <Icon name="arrowdown" size={15} /> Later
                          </MenuItem>
                        )}
                        <MenuItem danger onClick={() => { removeMember(m); close(); }}>
                          <Icon name="x" size={15} /> Remove
                        </MenuItem>
                      </div>
                    )}
                  </Popover>
                  <button type="button" className="chip-x" title={`Remove ${m}`} onClick={() => removeMember(m)}>
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ))}
              <input
                className="member-input"
                value={who}
                placeholder={members.length ? "Add member" : "Add a member, e.g. Anna"}
                onChange={(e) => setWho(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === ",") {
                    e.preventDefault();
                    addMember(who);
                  } else if (e.key === "Backspace" && !who && members.length) removeMember(members[members.length - 1]);
                }}
                onBlur={() => addMember(who)}
              />
            </div>
            {suggest.length > 0 && (
              <div className="setup-suggest">
                <span className="faint">In this space:</span>
                {suggest.map((m) => (
                  <button type="button" key={m} className="chip-btn" onClick={() => addMember(m)}>
                    + {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="setup-field">
            <span className="micro">Jobs</span>
            {drafts.length > 0 && (
              <div className="job-list">
                {drafts.map((d, i) => (
                  <div key={d.key} className="job-row">
                    <div className="job-top">
                      <input
                        ref={i === drafts.length - 1 ? lastRow : undefined}
                        className="setup-input job-title"
                        value={d.title}
                        placeholder="Job, e.g. Bathroom"
                        onChange={(e) => patch(d.key, { title: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && i === drafts.length - 1 && d.title.trim()) addJob();
                        }}
                      />
                      <button type="button" className="icon-btn job-remove" title="Remove job" onClick={() => setDrafts(drafts.filter((x) => x.key !== d.key))}>
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                    <div className="job-when">
                      <Popover
                        className="job-interval"
                        trigger={
                          <span className="setup-select">
                            <Icon name="repeat" size={14} />
                            {intervalText(d.every || 1, d.unit)}
                          </span>
                        }
                      >
                        {(close) => <IntervalMenu every={d.every} unit={d.unit} onChange={(p) => setEvery(d, p)} close={close} />}
                      </Popover>
                      <DateField className="job-due" date={d.due} time={null} placeholder="Next due" icon="calendar" onChange={(date) => patch(d.key, { due: date })} clearLabel="Not planned" />
                      {members.length > 0 && (
                        <Popover
                          className="job-turn"
                          align="right"
                          title="Whose turn"
                          trigger={
                            <span className="setup-select">
                              <i className="member-avatar">{initials(turnOf(d, members))}</i>
                              {turnOf(d, members)}
                            </span>
                          }
                        >
                          {(close) => (
                            <div className="menu">
                              <span className="cm-label">Whose turn</span>
                              {members.map((m) => (
                                <MenuItem key={m} active={m === turnOf(d, members)} onClick={() => { patch(d.key, { turn: m }); close(); }}>
                                  <i className="member-avatar">{initials(m)}</i> {m}
                                </MenuItem>
                              ))}
                            </div>
                          )}
                        </Popover>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <button type="button" className="ghost-btn job-add" onClick={addJob}>
              <Icon name="plus" size={14} /> Add job
            </button>
          </div>
          <p className="form-hint">
            Done by someone, a job is due again a full interval later, and the turn goes to the member after them.
          </p>
        </div>
      </div>
    </div>
  );
}

/** How often: a stepper for the number, then the unit. */
function IntervalMenu({ every, unit, onChange, close }: { every: number; unit: DutyUnit; onChange: (p: { every?: number; unit?: DutyUnit }) => void; close: () => void }) {
  const n = Math.max(1, every || 1);
  const step = (by: number) => {
    haptic("selection");
    onChange({ every: Math.max(1, Math.min(999, n + by)) });
  };
  return (
    <div className="menu interval-menu">
      <span className="cm-label">Every</span>
      <div className="interval-step">
        <button type="button" className="icon-btn" aria-label="Fewer" disabled={n <= 1} onClick={() => step(-1)}>
          <Icon name="minus" size={14} />
        </button>
        <input
          inputMode="numeric"
          value={every || ""}
          aria-label="How many"
          onChange={(e) => onChange({ every: Math.min(999, Number(e.target.value.replace(/\D/g, "")) || 0) })}
          onBlur={() => !every && onChange({ every: 1 })}
          onKeyDown={(e) => e.key === "Enter" && close()}
        />
        <button type="button" className="icon-btn" aria-label="More" onClick={() => step(1)}>
          <Icon name="plus" size={14} />
        </button>
      </div>
      <div className="cm-sep" />
      {UNITS.map((u) => (
        <MenuItem key={u.value} active={u.value === unit} onClick={() => { onChange({ unit: u.value }); close(); }}>
          {n === 1 ? u.label.slice(0, -1) : u.label}
        </MenuItem>
      ))}
    </div>
  );
}

// ---------- A list's sections and modules ----------

/** The head button of a list: its sections and modules in order, to rename, reorder, delete and add. */
export function SectionsButton({ listId }: { listId: string }) {
  return (
    <Popover align="right" title="Sections and modules" trigger={<span className="icon-btn icon-btn-lg"><Icon name="sections" size={18} /></span>}>
      {(close) => <SectionsManager listId={listId} close={close} />}
    </Popover>
  );
}

function SectionsManager({ listId, close }: { listId: string; close: () => void }) {
  const sections = useStore((s) => s.sections);
  const duties = useStore((s) => s.duties);
  const addSection = useStore((s) => s.addSection);
  const updateSection = useStore((s) => s.updateSection);
  const deleteSection = useStore((s) => s.deleteSection);
  const reorderSections = useStore((s) => s.reorderSections);
  const setPrefs = useStore((s) => s.setPrefs);
  const openSetup = useStore((s) => s.openModuleSetup);
  const groupBy = useStore((s) => s.lists.find((l) => l.id === listId)?.group_by);
  const own = useMemo(() => sections.filter((s) => s.list_id === listId).sort((a, b) => a.position - b.position), [sections, listId]);
  const [order, setOrder] = useState<string[] | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const rows = order ? (order.map((id) => own.find((s) => s.id === id)).filter(Boolean) as Section[]) : own;
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; pointer: number } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  // Reordering: the row follows the pointer over the others (by their middles), and lands where it is let go.
  const onGrip = (e: RPointerEvent, id: string) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id, pointer: e.pointerId };
    setDragging(id);
    setOrder(own.map((s) => s.id));
    haptic("selection");
  };
  const onMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer || !box.current || !order) return;
    const els = [...box.current.querySelectorAll<HTMLElement>("[data-sec]")];
    const others = els.filter((el) => el.dataset.sec !== d.id);
    let index = others.length;
    for (let i = 0; i < others.length; i++) {
      const r = others[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        index = i;
        break;
      }
    }
    const next = order.filter((x) => x !== d.id);
    next.splice(index, 0, d.id);
    if (next.join() !== order.join()) {
      setOrder(next);
      haptic("selection");
    }
  };
  const onUp = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    drag.current = null;
    setDragging(null);
    const done = order;
    setOrder(null);
    if (done && done.join() !== own.map((s) => s.id).join()) void reorderSections(listId, done);
  };

  // Adding a module: its kind picked on a page of its own.
  if (picking)
    return (
      <div className="menu sec-manager">
        <div className="sec-pick-head">
          <button type="button" className="icon-btn" aria-label="Back" onClick={() => setPicking(false)}>
            <Icon name="back" size={15} />
          </button>
          <span>Add a module</span>
        </div>
        {MODULE_KINDS.map((k) => (
          <MenuItem
            key={k.kind}
            onClick={() => {
              void (async () => {
                const s = await addSection(listId, k.defaultName, k.kind, k.config);
                close();
                if (k.kind === "rotation") return openSetup(s.id);
                // A text: ready to write in (where a click can give it the keyboard).
                if (!isMobile) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-module="${s.id}"] .rich-editor`)?.focus());
              })();
            }}
          >
            <Icon name={k.icon} size={15} />
            <span className="sec-add">
              {k.name}
              <em>{k.hint}</em>
            </span>
          </MenuItem>
        ))}
      </div>
    );

  return (
    <div className="menu sec-manager">
      <span className="cm-label">Sections and modules</span>
      {rows.length ? (
        <div className="sec-rows" ref={box} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          {rows.map((s) => {
            const kind = MODULE_KINDS.find((k) => k.kind === s.kind);
            const jobs = s.kind ? duties.filter((d) => d.module_id === s.id && !d.deleted).length : 0;
            return (
              <div key={s.id} data-sec={s.id} className={`sec-row ${dragging === s.id ? "is-dragging" : ""}`}>
                <span className="sec-grip" title="Drag to reorder" onPointerDown={(e) => onGrip(e, s.id)}>
                  <Icon name="grip" size={14} />
                </span>
                {renaming === s.id ? (
                  <InlineInput
                    className="inline-bare sec-input"
                    initial={s.name}
                    onCommit={(v) => {
                      void updateSection(s.id, { name: v });
                      setRenaming(null);
                    }}
                    onCancel={() => setRenaming(null)}
                  />
                ) : (
                  <button type="button" className="sec-name" title="Rename" onClick={() => setRenaming(s.id)}>
                    {s.name}
                  </button>
                )}
                {s.kind &&
                  (s.kind === "rotation" ? (
                    <button
                      type="button"
                      className="sec-kind is-action"
                      title="Set up"
                      onClick={() => {
                        openSetup(s.id);
                        close();
                      }}
                    >
                      <Icon name={kind!.icon} size={12} />
                      {kind!.name}
                    </button>
                  ) : (
                    <span className="sec-kind">
                      {kind && <Icon name={kind.icon} size={12} />}
                      {kind?.name ?? "Module"}
                    </span>
                  ))}
                {sure === s.id ? (
                  <button
                    type="button"
                    className="btn btn-small is-danger"
                    onClick={() => {
                      void deleteSection(s.id);
                      setSure(null);
                    }}
                  >
                    {s.kind ? (jobs ? `Delete, ${jobs} job${jobs === 1 ? "" : "s"}` : "Delete") : "Delete"}
                  </button>
                ) : (
                  <button type="button" className="icon-btn sec-del" title={s.kind ? "Delete module" : "Delete section (its tasks stay in the list)"} onClick={() => setSure(s.id)}>
                    <Icon name="trash" size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="sec-none">No sections yet.</p>
      )}
      <div className="cm-sep" />
      <MenuItem
        onClick={() => {
          void (async () => {
            const s = await addSection(listId, "New section");
            // Sections show when the list is grouped by them.
            if (groupBy !== "section") await setPrefs({ kind: "list", id: listId }, { group_by: "section" });
            setRenaming(s.id);
          })();
        }}
      >
        <Icon name="plus" size={15} /> Section
      </MenuItem>
      <MenuItem onClick={() => setPicking(true)}>
        <Icon name="layers" size={15} /> Module
        <span className="menu-next">
          <Icon name="chevron" size={12} />
        </span>
      </MenuItem>
    </div>
  );
}
