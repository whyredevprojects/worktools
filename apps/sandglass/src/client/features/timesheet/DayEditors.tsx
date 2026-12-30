/**
 * The day view's edit dialogs: a stretch of work, time away, and the day
 * type (holiday, PTO, sick, custom target). Times are typed as wall-clock
 * times on the work day in the day's own zone (see shared/export/edit-time),
 * typed freely in a TimeField ("930", "5:15p"). What is saved replaces
 * whatever it overlaps; the dialog says what that changes first (EditPreview).
 * The server refuses future times and ends before starts; its message is
 * shown in the dialog. The home page, the timesheet and the day view all use
 * these.
 */

import type WaSelect from "@awesome.me/webawesome/dist/components/select/select.js";
import { useEffect, useState } from "react";
import type { AbsenceDto, SegmentDto, TagDto, WorkDayDto } from "../../../shared/api";
import {
  defaultOverride,
  effectiveTargetMinutes,
  formatClock,
  formatHoursMinutes,
  OVERRIDE_LABELS,
  OVERRIDE_TYPES,
  type OverrideType,
  planEdit,
  planRemoval,
} from "../../../shared/domain";
import { instantFor, timeOf } from "../../../shared/export/edit-time";
import { hoursInputValue, parseHoursInput } from "../../../shared/export/labels";
import type { TimeClock } from "../../../shared/time-entry";
import { TimeField } from "../../components/TimeField";
import { Dialog, Segmented } from "../../components/ui";
import { EditPreview, stretchesOf } from "./EditPreview";
import { useDaySubmit } from "./useDaySubmit";

const inputValue = (e: Event) => (e.target as HTMLInputElement).value;

function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <wa-callout variant="neutral" appearance="filled-outlined" size="s" role="alert">
      <wa-icon slot="icon" name="circle-info"></wa-icon>
      {message}
    </wa-callout>
  );
}

/** Which time a dialog puts the cursor in when it opens. */
export type TimeFocus = "start" | "end";

function TimeFields({
  start,
  end,
  onStart,
  onEnd,
  endOptional,
  endLabel = "Until",
  endHint,
  clock,
  focus,
}: {
  start: string | null;
  end: string | null;
  onStart: (v: string | null) => void;
  onEnd: (v: string | null) => void;
  endOptional?: boolean;
  endLabel?: string;
  endHint?: string;
  clock: TimeClock;
  focus: TimeFocus;
}) {
  return (
    <div className="wa-grid wa-gap-m sg-timesheet-times">
      <TimeField
        label="From"
        required
        clock={clock}
        value={start ?? ""}
        onChange={onStart}
        focusOnOpen={focus === "start"}
        fallback={() => end ?? ""}
      />
      <TimeField
        label={endLabel}
        required={!endOptional}
        clock={clock}
        hint={
          endHint ??
          (endOptional ? "Leave empty while still running" : "Before 04:00 is the next morning")
        }
        value={end ?? ""}
        onChange={onEnd}
        focusOnOpen={focus === "end"}
        fallback={() => start ?? ""}
      />
    </div>
  );
}

interface Times {
  start: number | null;
  end: number | null;
  error: string | null;
}

/** null is text that isn't a time (see TimeField). */
function readTimes(
  day: WorkDayDto,
  rolloverHour: number,
  start: string | null,
  end: string | null,
  row: { start: number; end: number | null } | null,
): Times {
  // Fields show minutes, punches have seconds: a time left as it was shown is
  // the punched one, not a change to the start of its minute.
  const read = (text: string | null, was: number | null) => {
    if (!text) return null;
    if (was !== null && text === timeOf(was, day.timeZone)) return was;
    return instantFor(day.date, text, day.timeZone, rolloverHour);
  };
  const s = read(start, row?.start ?? null);
  const e = read(end, row?.end ?? null);
  if (start === null)
    return { start: null, end: null, error: "The start isn't a time: try 9:30 or 0930." };
  if (s === null) return { start: null, end: null, error: "Enter a start time." };
  if (end === null)
    return { start: s, end: null, error: "The end isn't a time: try 17:45 or 1745." };
  return { start: s, end: e, error: null };
}

/* ── Stretch of work ──────────────────────────────────────────────────── */

export function SegmentDialog({
  open,
  day,
  segment,
  tags,
  rolloverHour,
  clock,
  focus = "start",
  onClose,
  onFinishBreak,
}: {
  open: boolean;
  day: WorkDayDto;
  /** Null to add one. */
  segment: SegmentDto | null;
  tags: readonly TagDto[];
  rolloverHour: number;
  clock: TimeClock;
  /** The time to put the cursor in (the timesheet's In and Out cells). */
  focus?: TimeFocus;
  onClose: () => void;
  /** Opens a break that never ended, to say when it did. */
  onFinishBreak: (absence: AbsenceDto) => void;
}) {
  const [start, setStart] = useState<string | null>("");
  const [end, setEnd] = useState<string | null>("");
  const openBreak = day.absences.find((a) => a.end === null);
  const { busy, error, setError, submit, reset, warning } = useDaySubmit(day.date, onClose);

  useEffect(() => {
    if (!open) return;
    setStart(timeOf(segment?.start ?? null, day.timeZone));
    setEnd(timeOf(segment?.end ?? null, day.timeZone));
    reset();
  }, [open, segment, day.timeZone, reset]);

  const isOpen = segment !== null && segment.end === null;

  const typed = readTimes(day, rolloverHour, start, end, segment);
  const changed = segment
    ? typed.start !== segment.start || typed.end !== segment.end
    : typed.end !== null;
  const plan =
    open && changed && typed.start !== null && (typed.end === null || typed.end > typed.start)
      ? planEdit(
          stretchesOf(day),
          { id: segment?.id ?? "", kind: "work", start: typed.start, end: typed.end },
          { rolledOver: Date.now() >= day.window.end },
        )
      : null;

  function save() {
    const t = typed;
    if (t.error || t.start === null) return setError(t.error);
    if (t.end === null && !isOpen) return setError("Enter an end time.");
    if (segment) {
      submit({
        method: "PATCH",
        path: `/segments/${segment.id}`,
        body: t.end === null ? { start: t.start } : { start: t.start, end: t.end },
      });
    } else {
      submit({ method: "POST", path: "/segments", body: { start: t.start, end: t.end } });
    }
  }

  return (
    <Dialog
      open={open}
      label={segment ? "Edit work" : "Add work"}
      onClose={onClose}
      footerStart={
        segment ? (
          <wa-button
            appearance="plain"
            variant="danger"
            disabled={busy}
            onClick={() => submit({ method: "DELETE", path: `/segments/${segment.id}` })}
          >
            <wa-icon slot="start" name="trash-can"></wa-icon>
            Delete
          </wa-button>
        ) : undefined
      }
      footer={
        <>
          <wa-button appearance="outlined" variant="neutral" onClick={onClose}>
            Cancel
          </wa-button>
          <wa-button variant="brand" loading={busy} onClick={save}>
            Save
          </wa-button>
        </>
      }
    >
      <form
        className="wa-stack wa-gap-m"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <TimeFields
          start={start}
          end={end}
          onStart={setStart}
          onEnd={setEnd}
          endOptional={isOpen}
          clock={clock}
          focus={focus}
        />
        <EditPreview day={day} plan={plan} tags={tags} clock={clock} />
        {openBreak ? (
          <wa-callout variant="neutral" appearance="filled-outlined" size="s">
            <wa-icon slot="icon" name="circle-info"></wa-icon>
            <div className="wa-stack wa-gap-s">
              <span>
                You went on a break at {formatClock(openBreak.start, day.timeZone, clock)} and
                haven't clocked back in. If you're back, say since when.
              </span>
              <div>
                <wa-button size="s" variant="neutral" onClick={() => onFinishBreak(openBreak)}>
                  Finish the break
                </wa-button>
              </div>
            </div>
          </wa-callout>
        ) : null}
        {segment && !segment.edited ? (
          <p className="wa-caption-m sg-quiet">
            The punched times are kept as the original, and the row is marked edited.
          </p>
        ) : null}
        <ErrorText message={error} />
        {warning}
        {/* Enter in any field saves (Web Awesome submits through a submit button). */}
        <button type="submit" style={{ display: "none" }} aria-hidden="true" tabIndex={-1}></button>
      </form>
    </Dialog>
  );
}

/* ── Time away ────────────────────────────────────────────────────────── */

const UNTAGGED_VALUE = "untagged";

export function AbsenceDialog({
  open,
  day,
  absence,
  tags,
  rolloverHour,
  clock,
  focus = "start",
  initialTagId = null,
  onClose,
}: {
  open: boolean;
  day: WorkDayDto;
  absence: AbsenceDto | null;
  tags: readonly TagDto[];
  rolloverHour: number;
  clock: TimeClock;
  focus?: TimeFocus;
  /** The tag a new one starts with. */
  initialTagId?: string | null;
  onClose: () => void;
}) {
  const [start, setStart] = useState<string | null>("");
  const [end, setEnd] = useState<string | null>("");
  const [workedUntil, setWorkedUntil] = useState<string | null>("");
  const [tagId, setTagId] = useState<string>(UNTAGGED_VALUE);
  const [note, setNote] = useState("");
  const { busy, error, setError, submit, reset, warning } = useDaySubmit(day.date, onClose);

  useEffect(() => {
    if (!open) return;
    setStart(timeOf(absence?.start ?? null, day.timeZone));
    setEnd(timeOf(absence?.end ?? null, day.timeZone));
    setWorkedUntil("");
    setTagId((absence ? absence.tagId : initialTagId) ?? UNTAGGED_VALUE);
    setNote(absence?.note ?? "");
    reset();
  }, [open, absence, initialTagId, day.timeZone, reset]);

  const isOpen = absence !== null && absence.end === null;
  const rolledOver = Date.now() >= day.window.end;
  // New time away may still be going on, if you were working (or away) until now.
  const running = !rolledOver && [...day.segments, ...day.absences].some((s) => s.end === null);
  const canStayAway = isOpen || (absence === null && running);
  const choices = tags.filter((t) => !t.archived || t.id === absence?.tagId);

  const typed = readTimes(day, rolloverHour, start, end, absence);
  const context = { rolledOver };
  const changed = absence
    ? typed.start !== absence.start || typed.end !== absence.end
    : typed.end !== null || canStayAway;
  const plan =
    open && changed && typed.start !== null && (typed.end === null || typed.end > typed.start)
      ? planEdit(
          stretchesOf(day),
          { id: absence?.id ?? "", kind: "away", start: typed.start, end: typed.end },
          context,
        )
      : null;
  // Deleting a break that touches work counts its time as work.
  const removal = absence ? planRemoval(stretchesOf(day), absence.id, context) : null;
  const becomesWork = removal !== null && removal.updated.length > 0;

  function save() {
    const t = typed;
    if (t.error || t.start === null) return setError(t.error);
    if (t.end === null && !canStayAway) return setError("Enter an end time.");
    if (isOpen && workedUntil === null) {
      return setError("When you left isn't a time: try 17:45 or 1745.");
    }
    const left =
      isOpen && workedUntil ? instantFor(day.date, workedUntil, day.timeZone, rolloverHour) : null;
    if (left !== null && t.end === null) return setError("Enter when you came back too.");
    if (left !== null && t.end !== null && left <= t.end) {
      return setError("You left before you came back. Check the two times.");
    }
    const tag = tagId === UNTAGGED_VALUE ? null : tagId;
    if (absence) {
      const body: Record<string, unknown> = { tagId: tag, note };
      if (t.start !== absence.start) body.start = t.start;
      if (t.end !== null && t.end !== absence.end) body.end = t.end;
      if (left !== null) body.workedUntil = left;
      else if (isOpen && t.end !== null && !rolledOver) body.backToWork = true;
      submit({ method: "PATCH", path: `/absences/${absence.id}`, body });
    } else {
      submit({
        method: "POST",
        path: "/absences",
        body: { start: t.start, end: t.end, tagId: tag, note },
      });
    }
  }

  return (
    <Dialog
      open={open}
      label={absence ? "Edit time away" : "Add time away"}
      onClose={onClose}
      footerStart={
        absence ? (
          <wa-button
            appearance="plain"
            variant="danger"
            disabled={busy}
            onClick={() => submit({ method: "DELETE", path: `/absences/${absence.id}` })}
          >
            <wa-icon slot="start" name="trash-can"></wa-icon>
            Delete
          </wa-button>
        ) : undefined
      }
      footer={
        <>
          <wa-button appearance="outlined" variant="neutral" onClick={onClose}>
            Cancel
          </wa-button>
          <wa-button variant="brand" loading={busy} onClick={save}>
            Save
          </wa-button>
        </>
      }
    >
      <form
        className="wa-stack wa-gap-m"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <TimeFields
          start={start}
          end={end}
          onStart={setStart}
          onEnd={setEnd}
          endOptional={canStayAway}
          {...(canStayAway ? { endLabel: "Back at", endHint: "Leave empty if still away" } : {})}
          clock={clock}
          focus={focus}
        />
        <EditPreview day={day} plan={plan} tags={tags} clock={clock} />
        {isOpen ? (
          <TimeField
            label="Then worked until"
            clock={clock}
            hint={
              rolledOver
                ? "When you left for the day. Leave empty if you didn't work after the break"
                : "When you left for the day. Leave empty if you're still working"
            }
            value={workedUntil ?? ""}
            onChange={setWorkedUntil}
            fallback={() => end || start || ""}
          />
        ) : null}
        <wa-select
          label="Tag"
          value={tagId}
          onChange={(e) => {
            const next = (e.target as WaSelect).value;
            if (typeof next === "string" && next) setTagId(next);
          }}
        >
          <wa-option value={UNTAGGED_VALUE}>Untagged</wa-option>
          {choices.map((t) => (
            <wa-option key={t.id} value={t.id}>
              {t.name}
            </wa-option>
          ))}
        </wa-select>
        <wa-input
          label="Why? (optional)"
          maxlength={280}
          value={note}
          onInput={(e) => setNote(inputValue(e))}
        ></wa-input>
        {absence ? (
          <p className="wa-caption-m sg-quiet">
            Work right before or after the break moves with it.
            {becomesWork ? " Delete it and its time counts as work." : ""}
          </p>
        ) : null}
        {!absence ? (
          <p className="wa-caption-m sg-quiet">
            Tagged Lunch, it uses the day's lunch allowance if it hasn't been used.
          </p>
        ) : null}
        <ErrorText message={error} />
        {warning}
        {/* Enter in any field saves (Web Awesome submits through a submit button). */}
        <button type="submit" style={{ display: "none" }} aria-hidden="true" tabIndex={-1}></button>
      </form>
    </Dialog>
  );
}

/* ── Day type ─────────────────────────────────────────────────────────── */

const DAY_TYPE_HINTS: Record<OverrideType, string> = {
  holiday: "No target. The day is blank on the timesheet.",
  pto: "Credits the day's hours for the balance. Blank on the timesheet.",
  sick: "Credits the day's hours for the balance. Blank on the timesheet.",
  custom: "A different target for this day only.",
};

export function OverrideDialog({
  open,
  day,
  onClose,
}: {
  open: boolean;
  day: WorkDayDto;
  onClose: () => void;
}) {
  const [type, setType] = useState<OverrideType>("pto");
  const [hours, setHours] = useState("");
  const [note, setNote] = useState("");
  const { busy, error, setError, submit, reset, warning } = useDaySubmit(day.date, onClose);
  const scheduled = day.targetMinutes;

  useEffect(() => {
    if (!open) return;
    const current = day.override;
    const t = current?.type ?? "pto";
    setType(t);
    setNote(current?.note ?? "");
    reset();
    if (current?.type === "custom") {
      setHours(hoursInputValue(effectiveTargetMinutes(scheduled, current)));
    } else if (current) {
      setHours(hoursInputValue(current.creditedMinutes));
    } else {
      setHours(hoursInputValue(scheduled));
    }
  }, [open, day.override, scheduled, reset]);

  function changeType(next: OverrideType) {
    setType(next);
    const base = defaultOverride(next, scheduled);
    setHours(hoursInputValue(next === "custom" ? scheduled : base.creditedMinutes));
  }

  function save() {
    const body: Record<string, unknown> = { type, note };
    if (type !== "holiday") {
      const minutes = parseHoursInput(hours);
      if (minutes === null) return setError("Enter hours like 7.5 or 7:30.");
      if (type === "custom") body.targetMinutes = minutes;
      else body.creditedMinutes = minutes;
    }
    submit({ method: "PUT", path: "/override", body });
  }

  return (
    <Dialog
      open={open}
      label="Set day type"
      onClose={onClose}
      footerStart={
        day.override ? (
          <wa-button
            appearance="plain"
            variant="neutral"
            disabled={busy}
            onClick={() => submit({ method: "DELETE", path: "/override" })}
          >
            Back to a normal day
          </wa-button>
        ) : undefined
      }
      footer={
        <>
          <wa-button appearance="outlined" variant="neutral" onClick={onClose}>
            Cancel
          </wa-button>
          <wa-button variant="brand" loading={busy} onClick={save}>
            Save
          </wa-button>
        </>
      }
    >
      <form
        className="wa-stack wa-gap-m"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Segmented
          label="Day type"
          hideLabel={false}
          value={type}
          options={OVERRIDE_TYPES.map((t) => ({ value: t, label: OVERRIDE_LABELS[t] }))}
          onChange={(v) => {
            if (v) changeType(v);
          }}
        />
        <p className="wa-caption-m sg-quiet">{DAY_TYPE_HINTS[type]}</p>
        {type !== "holiday" ? (
          <wa-input
            label={type === "custom" ? "Target (hours)" : "Hours credited"}
            hint={`Scheduled: ${formatHoursMinutes(scheduled)}`}
            inputmode="decimal"
            value={hours}
            onInput={(e) => setHours(inputValue(e))}
          ></wa-input>
        ) : null}
        <wa-input
          label="Note (optional)"
          maxlength={280}
          value={note}
          onInput={(e) => setNote(inputValue(e))}
        ></wa-input>
        <ErrorText message={error} />
        {warning}
        {/* Enter in any field saves (Web Awesome submits through a submit button). */}
        <button type="submit" style={{ display: "none" }} aria-hidden="true" tabIndex={-1}></button>
      </form>
    </Dialog>
  );
}
