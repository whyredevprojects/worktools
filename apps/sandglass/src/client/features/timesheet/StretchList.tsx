/**
 * A day's work and time away in order, each a tap away from its edit dialog,
 * with the buttons that add one. The home page and the timesheet's row detail
 * show it; the day view has its own longer lists. All three open the dialogs
 * in DayEditors.
 */

import type { AbsenceDto, SegmentDto, TagDto, WorkDayDto } from "../../../shared/api";
import {
  type ClockFormat,
  formatClock,
  formatDurationHm,
  type Instant,
} from "../../../shared/domain";
import type { TimeFocus } from "./DayEditors";
import "../../styles/timesheet.css";

/** What a day's edit dialog is open on (`row` null adds one). */
export type StretchEdit =
  | { kind: "segment"; row: SegmentDto | null; focus: TimeFocus }
  | { kind: "absence"; row: AbsenceDto | null; focus: TimeFocus };

/** A stretch still running is opened to give it an end. */
export const focusFor = (row: { end: Instant | null } | null): TimeFocus =>
  row !== null && row.end === null ? "end" : "start";

export function StretchList({
  day,
  now,
  tags,
  clock,
  editable,
  onEdit,
}: {
  day: WorkDayDto;
  now: Instant;
  tags: readonly TagDto[];
  clock: ClockFormat;
  editable: boolean;
  onEdit: (e: StretchEdit) => void;
}) {
  const rolledOver = now >= day.window.end;
  const span = (s: Instant, e: Instant | null) =>
    e === null && rolledOver
      ? `${formatClock(s, day.timeZone, clock)}–no end`
      : `${formatClock(s, day.timeZone, clock)}–${e === null ? "now" : formatClock(e, day.timeZone, clock)} (${formatDurationHm(Math.max(0, (e ?? now) - s))})`;
  const items: { key: string; at: Instant; text: string; edit: StretchEdit }[] = [
    ...day.segments.map((s) => ({
      key: s.id,
      at: s.start,
      text: `Work ${span(s.start, s.end)}`,
      edit: { kind: "segment" as const, row: s, focus: focusFor(s) },
    })),
    ...day.absences.map((a) => ({
      key: a.id,
      at: a.start,
      text: `${tags.find((t) => t.id === a.tagId)?.name ?? "Away"} ${span(a.start, a.end)}${a.note ? ` · ${a.note}` : ""}`,
      edit: { kind: "absence" as const, row: a, focus: focusFor(a) },
    })),
  ].sort((a, b) => a.at - b.at);

  return (
    <>
      {items.length === 0 ? (
        <p className="sg-quiet">Nothing punched.</p>
      ) : (
        <ul className="wa-stack wa-gap-3xs wa-list-plain">
          {items.map((i) => (
            <li key={i.key}>
              {editable ? (
                <button
                  type="button"
                  className="sg-timesheet-row-button sg-timesheet-detail-item"
                  onClick={() => onEdit(i.edit)}
                >
                  <span>{i.text}</span>
                  <wa-icon name="pen" label="Change"></wa-icon>
                </button>
              ) : (
                i.text
              )}
            </li>
          ))}
        </ul>
      )}
      {editable ? (
        <div className="wa-cluster wa-gap-s sg-timesheet-noprint">
          <wa-button
            size="s"
            appearance="outlined"
            variant="neutral"
            onClick={() => onEdit({ kind: "segment", row: null, focus: "start" })}
          >
            <wa-icon slot="start" name="plus"></wa-icon>
            Add work
          </wa-button>
          <wa-button
            size="s"
            appearance="outlined"
            variant="neutral"
            onClick={() => onEdit({ kind: "absence", row: null, focus: "start" })}
          >
            <wa-icon slot="start" name="plus"></wa-icon>
            Add time away
          </wa-button>
        </div>
      ) : null}
    </>
  );
}
