import { useEffect, useMemo, useRef, useState } from "react";
import { FONT_SLOTS, fontFiles, type FontSlot } from "../lib/fonts";
import { todayKey } from "../lib/dates";
import { isMobile, isTauri, saveTextFile } from "../lib/platform";
import { isTickTickBackup, isVitroCsv } from "../lib/transfer";
import { ACTIONS, DEFAULT_SHORTCUTS, comboFromEvent, globalComboFromEvent, shortcutRecording, showGlobalCombo, type ActionId } from "../lib/shortcuts";
import { TEXT_SIZES, hiddenSmartViews, useStore, type ImportResult, type Theme } from "../store";
import { PALETTES, defaultPalette } from "../lib/palettes";
import { SMART_VIEWS } from "../lib/views";
import { SMART_ICONS } from "./Sidebar";
import { ServersSection } from "./Accounts";
import { CalendarsSection } from "./Calendars";
import { Icon, MenuItem, Popover } from "./ui";


/** Which of All, Today, Next 7 Days, … the sidebar shows. Tapping a name opens that view (also a hidden one, like the trash). */
function SidebarSection({ onClose }: { onClose: () => void }) {
  const raw = useStore((s) => s.settings["sidebar:hidden"]);
  const trashRaw = useStore((s) => s.settings["sidebar:trash"]);
  const setShown = useStore((s) => s.setSmartShown);
  const setView = useStore((s) => s.setView);
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const hidden = useMemo(() => hiddenSmartViews({ "sidebar:hidden": raw ?? "[]", "sidebar:trash": trashRaw ?? "" }), [raw, trashRaw]);
  return (
    <section>
      <span className="micro">Sidebar</span>
      <div className="toggle-list">
        {SMART_VIEWS.map((v) => {
          const on = !hidden.includes(v.id);
          return (
            <div key={v.id} className="toggle-row has-go">
              <button
                type="button"
                className="toggle-go"
                title={`Open ${v.name}`}
                onClick={() => {
                  setView({ kind: "smart", id: v.id });
                  setDrawerOpen(false);
                  onClose();
                }}
              >
                <Icon name={SMART_ICONS[v.id]} size={16} />
                <span>{v.name}</span>
              </button>
              <button type="button" className="toggle-switch" role="switch" aria-checked={on} aria-label={`Show ${v.name} in the sidebar`} onClick={() => void setShown(v.id, !on)}>
                <i className={`switch ${on ? "is-on" : ""}`} />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function DataSection() {
  const exportCsv = useStore((s) => s.exportCsv);
  const importCsv = useStore((s) => s.importCsv);
  const importTickTick = useStore((s) => s.importTickTick);
  const openIcsFile = useStore((s) => s.openIcsFile);
  const [includeDone, setIncludeDone] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ text });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  };
  const summary = (r: ImportResult) => {
    const parts = [`${r.lists} list${r.lists === 1 ? "" : "s"}`, `${r.sections} section${r.sections === 1 ? "" : "s"}`, `${r.tasks} task${r.tasks === 1 ? "" : "s"}`];
    let text = `Imported ${parts.join(", ")}.`;
    if (r.skipped) text += ` ${r.skipped} already here, left as they are${r.repeats ? ` (${r.repeats} of them got their repeat rule)` : ""}.`;
    if (r.notes) {
      const lost: string[] = [];
      if (r.notes.repeating) lost.push(`${r.notes.repeating} repeat rules this app cannot follow`);
      if (r.notes.reminders) lost.push(`${r.notes.reminders} reminders`);
      if (r.notes.tags.length) lost.push(`tags (${r.notes.tags.join(", ")})`);
      if (lost.length) text += ` Not carried over: ${lost.join(", ")}.`;
    }
    return text;
  };
  const pick = (onText: (text: string) => Promise<string | null>) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void run(async () => onText(await file.text()));
  };

  return (
    <section>
      <span className="micro">Data</span>
      <div className="data-row">
        <div>
          <b>Export</b>
          <p className="form-hint">All lists, sections, tasks (completed ones too) and view settings as one CSV file that can be imported again.</p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const path = await saveTextFile(`vitro-tasks-${todayKey()}.csv`, await exportCsv());
              return path ? `Saved ${path}` : null;
            })
          }
        >
          <Icon name="download" size={14} /> Export CSV
        </button>
      </div>
      <div className="data-row">
        <div>
          <b>Import</b>
          <p className="form-hint">A Vitro Tasks export. Rows that are already here stay unless the file has a newer version.</p>
        </div>
        <label className={`btn ${busy ? "is-disabled" : ""}`}>
          <Icon name="upload" size={14} /> Import CSV
          <input type="file" accept=".csv,text/csv" hidden disabled={busy} onChange={pick(async (text) => {
            if (isTickTickBackup(text)) return summary(await importTickTick(text, includeDone));
            if (!isVitroCsv(text)) throw new Error("This file is neither a Vitro Tasks export nor a TickTick backup.");
            return summary(await importCsv(text));
          })} />
        </label>
      </div>
      <div className="data-row">
        <div>
          <b>Import from TickTick</b>
          <p className="form-hint">
            The backup CSV from TickTick (Settings → Account → Generate backup). Folders become lists with sublists, columns become sections,
            checklists become subtasks, the tag “deadline” becomes a deadline. Importing the same backup again only adds what is new.
          </p>
          <label className="check-row">
            <input type="checkbox" checked={includeDone} onChange={(e) => setIncludeDone(e.target.checked)} /> Include completed tasks
          </label>
        </div>
        <label className={`btn ${busy ? "is-disabled" : ""}`}>
          <Icon name="upload" size={14} /> Choose backup
          <input type="file" accept=".csv,text/csv" hidden disabled={busy} onChange={pick(async (text) => {
            if (!isTickTickBackup(text)) throw new Error("This is not a TickTick backup CSV.");
            return summary(await importTickTick(text, includeDone));
          })} />
        </label>
      </div>
      <div className="data-row">
        <div>
          <b>Import a calendar file</b>
          <p className="form-hint">
            An .ics file (Outlook, Apple Calendar, Google Calendar's export, an invitation): its events and to-dos go into a list you pick. Series keep their repeat,
            what is over comes in done, and what that list already has is left out.
          </p>
        </div>
        <label className={`btn ${busy ? "is-disabled" : ""}`}>
          <Icon name="upload" size={14} /> Choose .ics
          <input type="file" accept=".ics,.ical,.ifb,.icalendar,text/calendar" hidden disabled={busy} onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void file.text().then((text) => openIcsFile({ name: file.name, text }));
          }} />
        </label>
      </div>
      {busy && <p className="form-hint">Working…</p>}
      {message && <p className={message.error ? "form-error" : "form-ok"}>{message.text}</p>}
    </section>
  );
}

/** A global shortcut: recorded from the keys pressed, registered with the system (an error says why not). */
function GlobalShortcutRow({ label, value, error, onSet, required = false }: { label: string; value: string; error: string | null; onSet: (combo: string) => void; required?: boolean }) {
  const [recording, setRecording] = useState(false);
  const [tried, setTried] = useState<string | null>(null);
  useEffect(() => {
    if (!recording) return;
    shortcutRecording.active = true;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(false);
      if ((e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        // Quick add always has one; the other may be none.
        if (!required) {
          setTried(null);
          onSet("");
        }
        return setRecording(false);
      }
      const combo = globalComboFromEvent(e);
      if (!combo) return;
      setTried(combo);
      onSet(combo);
      setRecording(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      shortcutRecording.active = false;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [recording, onSet, required]);
  return (
    <>
      <div className="shortcut-row">
        <span>{label}</span>
        <button type="button" className={`kbd-btn ${recording ? "is-recording" : ""}`} disabled={!isTauri()} onClick={() => setRecording(!recording)}>
          {recording ? "Press keys…" : value ? <kbd>{showGlobalCombo(value)}</kbd> : <span className="faint">None</span>}
        </button>
      </div>
      {error && tried && <p className="form-error">Could not register {showGlobalCombo(tried)}: {error}</p>}
    </>
  );
}

function ShortcutRow({ id, label }: { id: ActionId; label: string }) {
  const shortcuts = useStore((s) => s.shortcuts);
  const setShortcuts = useStore((s) => s.setShortcuts);
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    if (!recording) return;
    shortcutRecording.active = true;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(false);
      if (e.key === "Backspace" || e.key === "Delete") {
        void setShortcuts({ ...shortcuts, [id]: "" });
        return setRecording(false);
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      // A key combination belongs to one action: take it away from any other.
      const next = { ...shortcuts };
      for (const k of Object.keys(next) as ActionId[]) if (next[k] === combo) next[k] = "";
      next[id] = combo;
      void setShortcuts(next);
      setRecording(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      shortcutRecording.active = false;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [recording, shortcuts, setShortcuts, id]);
  return (
    <div className="shortcut-row">
      <span>{label}</span>
      <button type="button" className={`kbd-btn ${recording ? "is-recording" : ""}`} onClick={() => setRecording(!recording)}>
        {recording ? "Press keys…" : shortcuts[id] ? <kbd>{shortcuts[id]}</kbd> : <span className="faint">None</span>}
      </button>
    </div>
  );
}

/** Which palette new lists take their colours from (every palette stays in the list menu). */
/** UI text size: four stops on a slider, small A to large A (3 is the original size). Kept per device. */
function TextSize() {
  const value = useStore((s) => s.textSize);
  const setTextSize = useStore((s) => s.setTextSize);
  const last = TEXT_SIZES.length;
  return (
    <div className="text-size">
      <span className="palette-head">Text size</span>
      <div className="ts-row">
        <span className="ts-a ts-a-sm" aria-hidden>A</span>
        <div className="ts-slider" style={{ "--p": (value - 1) / (last - 1) } as React.CSSProperties}>
          <div className="ts-track">
            {TEXT_SIZES.map((_, i) => (
              <i key={i} className={i + 1 <= value ? "is-on" : ""} style={{ left: `${(i / (last - 1)) * 100}%` }} />
            ))}
          </div>
          <input type="range" min={1} max={last} step={1} value={value} aria-label="Text size" aria-valuetext={["Smallest", "Small", "Default", "Large"][value - 1]} onChange={(e) => setTextSize(Number(e.target.value))} />
        </div>
        <span className="ts-a ts-a-lg" aria-hidden>A</span>
      </div>
    </div>
  );
}

/** Fonts of your own: one each for the interface, the big titles and descriptions; files go to every device. */
function FontChoice() {
  const settings = useStore((s) => s.settings);
  const addFont = useStore((s) => s.addFont);
  const setFont = useStore((s) => s.setFont);
  const removeFont = useStore((s) => s.removeFont);
  const files = fontFiles(settings);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const forSlot = useRef<FontSlot>("ui");
  const upload = (slot: FontSlot) => {
    forSlot.current = slot;
    input.current?.click();
  };
  return (
    <div className="font-choice">
      <span className="palette-head">Fonts</span>
      {FONT_SLOTS.map(({ slot, label }) => {
        const id = settings[`font:${slot}`] ?? "";
        const cur = files.find((f) => f.id === id);
        return (
          <div key={slot} className="font-row">
            <span>{label}</span>
            <Popover
              align="right"
              trigger={
                <span className="font-trigger">
                  {cur?.name ?? "Inter"}
                  <Icon name="chevron" size={11} />
                </span>
              }
            >
              {(close) => (
                <div className="menu">
                  <MenuItem active={!cur} onClick={() => { void setFont(slot, ""); close(); }}>
                    Inter (the app's own)
                  </MenuItem>
                  {files.map((f) => (
                    <MenuItem key={f.id} active={f.id === cur?.id} onClick={() => { void setFont(slot, f.id); close(); }}>
                      {f.name}
                    </MenuItem>
                  ))}
                  <div className="cm-sep" />
                  <MenuItem onClick={() => { close(); upload(slot); }}>
                    <Icon name="upload" size={14} /> Upload a font file…
                  </MenuItem>
                </div>
              )}
            </Popover>
          </div>
        );
      })}
      {files.length > 0 && (
        <div className="font-files">
          {files.map((f) => (
            <span key={f.id} className="font-file">
              {f.name}
              <button type="button" className="pill-x" title={`Remove ${f.name} from every device`} aria-label={`Remove ${f.name}`} onClick={() => void removeFont(f.id)}>
                <Icon name="x" size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      {error && <p className="form-error">{error}</p>}
      <p className="form-hint">TTF, OTF, WOFF or WOFF2, up to 3 MB. Uploaded fonts sync to your other devices.</p>
      <input
        ref={input}
        type="file"
        accept=".ttf,.otf,.woff,.woff2"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setError(null);
          void addFont(file)
            .then((id) => setFont(forSlot.current, id))
            .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
        }}
      />
    </div>
  );
}

function PaletteChoice() {
  const settings = useStore((s) => s.settings);
  const setPalette = useStore((s) => s.setPalette);
  const current = defaultPalette(settings).id;
  return (
    <div className="palette-choice" role="radiogroup" aria-label="Colours for new lists">
      <span className="palette-head">Colours for new lists</span>
      {PALETTES.map((p) => (
        <button type="button" key={p.id} role="radio" aria-checked={p.id === current} className={`toggle-row palette-row ${p.id === current ? "is-active" : ""}`} onClick={() => void setPalette(p.id)}>
          <span>{p.name}</span>
          <span className="palette-dots">
            {p.colors.map((c) => (
              <i key={c} style={{ background: c }} />
            ))}
          </span>
          <span className="palette-check">{p.id === current && <Icon name="check" size={14} />}</span>
        </button>
      ))}
    </div>
  );
}

export function Settings({ onClose }: { onClose: () => void }) {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const shortcut = useStore((s) => s.shortcut);
  const shortcutError = useStore((s) => s.shortcutError);
  const setShortcut = useStore((s) => s.setShortcut);
  const version = useStore((s) => s.version);
  const update = useStore((s) => s.update);
  const checkUpdate = useStore((s) => s.checkUpdate);
  const installUpdate = useStore((s) => s.installUpdate);
  const showShortcut = useStore((s) => s.showShortcut);
  const showShortcutError = useStore((s) => s.showShortcutError);
  const setShowShortcut = useStore((s) => s.setShowShortcut);
  const setShortcuts = useStore((s) => s.setShortcuts);

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <header>
          <b>Settings</b>
          <button type="button" className="icon-btn push" onClick={onClose} aria-label="Close">
            <Icon name="x" size={14} />
          </button>
        </header>
        {isMobile && <h1 className="m-settings-title">Settings</h1>}

        <section>
          <span className="micro">Appearance</span>
          <div className="segmented">
            {(["system", "light", "dark"] as Theme[]).map((t) => (
              <button type="button" key={t} className={theme === t ? "is-active" : ""} onClick={() => void setTheme(t)}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
          <TextSize />
          <FontChoice />
          <PaletteChoice />
        </section>

        <SidebarSection onClose={onClose} />

        {!isMobile && (
        <>
        <section>
          <span className="micro">Shortcuts</span>
          <div className="shortcuts">
            {ACTIONS.map((a) => (
              <ShortcutRow key={a.id} id={a.id} label={a.label} />
            ))}
          </div>
          <p className="form-hint">
            Click a shortcut and press the new keys. Backspace removes it, Escape cancels. Single keys only work while you are not typing.{" "}
            <button type="button" className="text-btn inline" onClick={() => void setShortcuts(DEFAULT_SHORTCUTS)}>
              Reset all
            </button>
          </p>
        </section>

        <section>
          <span className="micro">Quick add</span>
          <div className="shortcuts">
            <GlobalShortcutRow label="Quick add (global)" value={shortcut} error={shortcutError} onSet={(c) => void setShortcut(c)} required />
            <GlobalShortcutRow label="Bring to front (global)" value={showShortcut} error={showShortcutError} onSet={(c) => void setShowShortcut(c)} />
          </div>
          <p className="form-hint">
            Global shortcuts work from any program; pressed while the app is in front, Bring to front minimises it. Click one and press the keys (with Ctrl, Alt, Shift or the Windows key); Backspace removes it, Escape cancels.
            Windows keeps many Windows-key combinations for itself (Win+E, Win+D, Win+L …): those cannot be taken.
          </p>
          {!isTauri() && <p className="form-hint">The global shortcut only exists in the desktop app.</p>}
          <p className="form-hint">
            Syntax in every add field and in a task's title: <code>tomorrow 3pm</code>, <code>next fri 14:00-15:30</code>, <code>next week</code> planned ·{" "}
            <code>^fri</code> or <code>by 24.12.</code> deadline · <code>p1</code> (high) to <code>p3</code> priority · <code>#list/section</code> ·{" "}
            <code>every mon</code> repeat · <code>at Place</code>
          </p>
        </section>
        </>
        )}

        <DataSection />

        {isMobile ? (
          <section>
            <span className="micro">Updates</span>
            <span className="sync-state">Version {version || "…"}</span>
            <p className="form-hint">
              New versions arrive through SideStore. Add this source there once:{" "}
              <code className="selectable">https://github.com/pad-mac/Vitro-Tasks/releases/latest/download/vitro-tasks.altsource.json</code>
            </p>
          </section>
        ) : (
        <section>
          <span className="micro">Updates</span>
          <div className="form-actions">
            <span className="sync-state">
              Version {version || "…"}
              {update.status === "checking" && " · checking…"}
              {update.status === "none" && " · up to date"}
              {update.status === "available" && ` · ${update.version} is available`}
              {update.status === "installing" && ` · installing ${update.version} (${Math.round((update.progress ?? 0) * 100)}%)`}
              {update.status === "error" && ` · check failed: ${update.message}`}
            </span>
            <button type="button" className="btn" disabled={!isTauri() || update.status === "checking" || update.status === "installing"} onClick={() => void checkUpdate()}>
              Check for updates
            </button>
            {update.status === "available" && (
              <button type="button" className="btn is-primary" onClick={() => void installUpdate()}>
                Install and restart
              </button>
            )}
          </div>
          <p className="form-hint">Updates come from the releases of the Vitro-Tasks repository on GitHub and are checked automatically.</p>
        </section>
        )}

        <ServersSection />

        <CalendarsSection />
      </div>
    </div>
  );
}
