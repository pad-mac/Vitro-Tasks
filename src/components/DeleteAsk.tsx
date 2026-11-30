// Deleting a repeating task: only this occurrence, or the whole series.
import { useEffect } from "react";
import { formatDate, todayKey } from "../lib/dates";
import { describeRepeat } from "../lib/repeat";
import { plainText } from "../lib/rich";
import { useStore } from "../store";
import { usePresence } from "./ui";

export function DeleteAsk() {
  const ask = useStore((s) => s.askDelete);
  const [shown, closing] = usePresence(ask, 120);
  const task = useStore((s) => (shown ? s.tasks.find((t) => t.id === shown.id) : undefined));
  const close = useStore((s) => s.closeAskDelete);
  const deleteOccurrence = useStore((s) => s.deleteOccurrence);
  const deleteTask = useStore((s) => s.deleteTask);
  useEffect(() => {
    if (!ask) return;
    // Its own keys first: Escape cancels, Enter takes "only this one".
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "Enter") void deleteOccurrence(ask.id, ask.day);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ask, close, deleteOccurrence]);
  if (!shown || !task) return null;
  const base = task.start_date ?? task.deadline_date;
  const day = shown.day ?? base;
  return (
    <div className={`ask-layer ${closing ? "is-closing" : ""}`}>
      <div className="ask-scrim" onMouseDown={close} onTouchStart={close} />
      <div className="ask" role="dialog" aria-label="Delete a repeating task">
        <b className="ask-title">Delete “{plainText(task.title) || "Untitled"}”?</b>
        <p className="ask-text">A repeating task: {describeRepeat(task.repeat, base, true)}</p>
        <button type="button" className="ask-btn" onClick={() => void deleteOccurrence(shown.id, shown.day)}>
          Only this one{day ? ` (${formatDate(day, todayKey())})` : ""}
        </button>
        <button
          type="button"
          className="ask-btn is-danger"
          onClick={() => {
            close();
            void deleteTask(shown.id);
          }}
        >
          All of them
        </button>
        <button type="button" className="ask-btn is-quiet" onClick={close}>
          Cancel
        </button>
      </div>
    </div>
  );
}
