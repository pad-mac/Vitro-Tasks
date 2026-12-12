// A calendar file (.ics) waiting for its list: picked in Settings, or opened
// with the app (Windows: the app is a handler for .ics files).
import { useEffect, useMemo, useState } from "react";
import { todayKey } from "../lib/dates";
import { icsFileTasks } from "../lib/ics";
import { useStore } from "../store";
import { ListChooser, usePresence } from "./ui";

export function IcsAsk() {
  const file = useStore((s) => s.icsFile);
  const [shown, closing] = usePresence(file, 120);
  const close = useStore((s) => s.openIcsFile);
  const importIcs = useStore((s) => s.importIcs);
  const lists = useStore((s) => s.lists);
  const [result, setResult] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const found = useMemo(() => (shown ? icsFileTasks(shown.text, { today: todayKey(), now: Date.now() }) : []), [shown]);
  useEffect(() => setResult(null), [file]);
  useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [file, close]);
  if (!shown) return null;
  const repeating = found.filter((t) => t.repeat).length;
  const done = found.filter((t) => t.status === 1).length;
  const pick = async (listId: string | null) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await importIcs(shown.text, listId);
      const name = listId ? (lists.find((l) => l.id === listId)?.name ?? "the list") : "the Inbox";
      setResult({ text: `Added ${r.added} to ${name}.${r.skipped ? ` ${r.skipped} were there already.` : ""}` });
    } catch (e) {
      setResult({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`ask-layer ${closing ? "is-closing" : ""}`}>
      <div className="ask-scrim" onMouseDown={() => close(null)} onTouchStart={() => close(null)} />
      <div className="ask ics-ask" role="dialog" aria-label="Import a calendar file">
        <b className="ask-title">Import “{shown.name}”</b>
        {result ? (
          <>
            <p className={`ask-text ${result.error ? "is-error" : ""}`}>{result.text}</p>
            <button type="button" className="ask-btn" onClick={() => close(null)}>
              Done
            </button>
          </>
        ) : !found.length ? (
          <>
            <p className="ask-text is-error">No events or to-dos in this file.</p>
            <button type="button" className="ask-btn is-quiet" onClick={() => close(null)}>
              Close
            </button>
          </>
        ) : (
          <>
            <p className="ask-text">
              {found.length} {found.length === 1 ? "entry" : "entries"}
              {repeating ? `, ${repeating} repeating` : ""}
              {done ? `, ${done} already over (they come in done)` : ""}. Into which list?
            </p>
            {/* Nothing picked yet (a current of null would mark the Inbox). */}
            <ListChooser current="-" onPick={(id) => void pick(id)} />
            <button type="button" className="ask-btn is-quiet" onClick={() => close(null)}>
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}
