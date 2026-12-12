// The floating quick add bar (its own frameless window, opened by the global shortcut).
import { useEffect, useMemo, useRef, useState } from "react";
import { SuggestList, useListSuggest } from "./components/ListSuggest";
import { Icon } from "./components/ui";
import { useCreateTask } from "./components/tasks";
import { hideCurrentWindow, onEvent, requestOpenTask, setQuickAddHeight, showMainWindow } from "./lib/platform";
import { parseQuick } from "./lib/quickparse";
import { ParsedChips } from "./components/ParsedChips";
import { useStore } from "./store";

const BAR_H = 56;
const FOOT_H = 34;
const ROW_H = 34;

export function QuickAdd() {
  const ready = useStore((s) => s.ready);
  const reload = useStore((s) => s.reload);
  const create = useCreateTask();
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const suggest = useListSuggest(value, setValue, input);

  const parsed = useMemo(() => parseQuick(value), [value]);

  useEffect(() => {
    document.documentElement.classList.add("quickadd-window");
    let off = () => {};
    void onEvent("quickadd:shown", () => {
      setSaved(null);
      void reload();
      input.current?.focus();
    }).then((fn) => (off = fn));
    return () => off();
  }, [reload]);

  // The window grows while list suggestions are shown.
  const rows = suggest.open ? suggest.items.length : 0;
  useEffect(() => {
    void setQuickAddHeight(BAR_H + (rows ? rows * ROW_H + 12 : FOOT_H) + 2);
  }, [rows]);

  const close = () => {
    setValue("");
    void hideCurrentWindow();
  };

  const submit = async (openAfter: boolean) => {
    if (!parsed.title) return;
    const task = await create(value);
    setSaved(parsed.title);
    setValue("");
    if (openAfter && task) {
      // Open the main window on the task's list (or the Inbox) with the task open.
      await requestOpenTask(task.id, task.list_id);
      await showMainWindow();
      void hideCurrentWindow();
    } else {
      setTimeout(() => void hideCurrentWindow(), 450);
    }
  };

  if (!ready) return null;
  return (
    <div className="qa">
      <div className="qa-bar">
        <input
          ref={input}
          autoFocus
          value={value}
          placeholder="Add a task…"
          spellCheck={false}
          {...suggest.inputProps}
          onChange={(e) => {
            setValue(e.target.value);
            setSaved(null);
          }}
          onKeyDown={(e) => {
            if (suggest.onKeyDown(e)) return;
            if (e.key === "Enter") void submit(e.ctrlKey || e.metaKey);
            if (e.key === "Escape") close();
          }}
        />
        <kbd>Enter</kbd>
      </div>
      {suggest.open ? (
        <SuggestList s={suggest} className="qa-suggest" />
      ) : (
        <div className="qa-foot">
          {saved ? (
            <span className="qa-saved">
              <Icon name="check" size={14} /> Added “{saved}”
            </span>
          ) : value.trim() ? (
            <ParsedChips value={value} />
          ) : (
            <span className="qa-hint">tomorrow 14:00 · next week · every mon · ^fri deadline · p1 · #list · at Place · Ctrl+Enter adds and opens</span>
          )}
        </div>
      )}
    </div>
  );
}
