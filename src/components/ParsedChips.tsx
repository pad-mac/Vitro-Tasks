// What typed quick-add text turns into, as chips: list, date or week, repeat, deadline, priority, place.
import { useMemo } from "react";
import { formatDate, formatDateTime } from "../lib/dates";
import { horizonLabel } from "../lib/horizon";
import { matchList, parseQuick } from "../lib/quickparse";
import { describeRepeat } from "../lib/repeat";
import { PRIORITY_LABELS } from "../lib/views";
import { useStore } from "../store";
import { Icon } from "./ui";

/**
 * `typedListOnly`: show the list only when the text names one (the phone's add sheet shows the list on its button).
 * `extrasOnly`: only what the card around it does not show already (section, repeat, place).
 */
export function ParsedChips({ value, typedListOnly, extrasOnly }: { value: string; typedListOnly?: boolean; extrasOnly?: boolean }) {
  const lists = useStore((s) => s.lists);
  const sections = useStore((s) => s.sections);
  const parsed = useMemo(() => parseQuick(value), [value]);
  const list = matchList(parsed.listQuery, lists);
  const section = parsed.sectionQuery
    ? matchList(
        parsed.sectionQuery,
        sections.filter((s) => !s.kind && (list ? s.list_id === list.id : true)),
      )
    : null;
  const when = parsed.start_date
    ? `${formatDateTime(parsed.start_date, parsed.start_time)}${parsed.end_time && !parsed.end_date ? `–${parsed.end_time}` : ""}${
        parsed.end_date ? ` – ${parsed.end_time ? formatDateTime(parsed.end_date, parsed.end_time) : formatDate(parsed.end_date)}` : ""
      }`
    : parsed.horizon
      ? horizonLabel(parsed.horizon)
      : "";
  return (
    <span className="qa-chips">
      {!extrasOnly && (!typedListOnly || parsed.listQuery) && (
        <span className="qa-chip">
          {list ? <i className="dot" style={{ background: list.color }} /> : <Icon name="inbox" size={12} />}
          {list ? list.name : parsed.listQuery ? `no list “${parsed.listQuery}” → Inbox` : "Inbox"}
        </span>
      )}
      {parsed.sectionQuery && (
        <span className="qa-chip">
          <Icon name="sections" size={12} /> {section ? section.name : `no section “${parsed.sectionQuery}”`}
        </span>
      )}
      {!extrasOnly && when && (
        <span className="qa-chip">
          <Icon name={parsed.start_date ? "calendar" : "horizon"} size={12} /> {when}
        </span>
      )}
      {parsed.repeat && (
        <span className="qa-chip">
          <Icon name="repeat" size={12} /> {describeRepeat(parsed.repeat, parsed.start_date)}
        </span>
      )}
      {!extrasOnly && parsed.deadline_date && (
        <span className="qa-chip is-deadline">
          <Icon name="deadline" size={12} /> {formatDateTime(parsed.deadline_date, parsed.deadline_time)}
        </span>
      )}
      {!extrasOnly && parsed.priority > 0 && <span className={`qa-chip p${parsed.priority}`}>{PRIORITY_LABELS[parsed.priority]}</span>}
      {parsed.location && (
        <span className="qa-chip">
          <Icon name="place" size={12} /> {parsed.location}
        </span>
      )}
    </span>
  );
}
