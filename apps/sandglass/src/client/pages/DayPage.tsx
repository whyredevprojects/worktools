/**
 * Day view and editing (route /history/:date). OWNED BY THE
 * `timesheet_history` SLICE.
 *
 * Timeline, the day's stretches of work and time away with tags and notes,
 * totals, and Add work / Add time away / Set day type. Edited or
 * hand-entered rows carry an "edited" mark and show their original times.
 */

import { addDays, isValidDate } from "@workspace/dates";
import { type CSSProperties, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { AbsenceDto, SegmentDto, TagDto, WorkDayDto } from "../../shared/api";
import {
  type ClockFormat,
  type DisplayPrefs,
  describeBalance,
  exportCell,
  formatClock,
  formatDurationHm,
  type Instant,
  OVERRIDE_LABELS,
  payPeriodContaining,
  workDateOf,
} from "../../shared/domain";
import { longDate, rangeLabel } from "../../shared/export/labels";
import { EmptyState, LoadError, PageHeader, SkeletonCards } from "../components/ui";
import { AbsenceDialog, OverrideDialog, SegmentDialog } from "../features/timesheet/DayEditors";
import { DayTimeline } from "../features/timesheet/DayTimeline";
import { useTimesheet } from "../features/timesheet/queries";
import { useClock } from "../hooks/useClock";
import { usePageTitle } from "../hooks/usePageTitle";
import { liveTotals } from "../lib/live";
import { useDay, useMeData, useTags } from "../lib/queries";
import { paths } from "../paths";
import "../styles/timesheet.css";

type Editing =
  | { kind: "segment"; row: SegmentDto | null }
  | { kind: "absence"; row: AbsenceDto | null }
  | { kind: "override" }
  | null;

export function DayPage() {
  const { date = "" } = useParams();
  const valid = isValidDate(date);
  usePageTitle(valid ? longDate(date) : "Day");
  if (!valid) {
    return (
      <div className="wa-stack wa-gap-l">
        <PageHeader title="Day" />
        <EmptyState icon="calendar-days">That isn't a date.</EmptyState>
        <Link to={paths.history()}>Back to History</Link>
      </div>
    );
  }
  return <DayView key={date} date={date} />;
}

function DayView({ date }: { date: string }) {
  const { settings } = useMeData();
  const now = useClock(15_000);
  const day = useDay(date);
  const tags = useTags();
  const today = workDateOf(now, settings.timeZone, settings.rolloverHour);
  const period = payPeriodContaining(date, settings.payPeriod);
  const timesheet = useTimesheet(period.start);
  const [editing, setEditing] = useState<Editing>(null);
  // Only the dialog that is showing may close itself: one that hides because
  // the other took over must not close that one too.
  const close = (kind: NonNullable<Editing>["kind"]) => () =>
    setEditing((e) => (e?.kind === kind ? null : e));
  const navigate = useNavigate();

  const nav = (
    <div className="wa-cluster wa-gap-xs sg-timesheet-noprint">
      <wa-button
        size="s"
        appearance="outlined"
        variant="neutral"
        onClick={() => void navigate(paths.day(addDays(date, -1)))}
      >
        <wa-icon slot="start" name="chevron-left"></wa-icon>
        Previous day
      </wa-button>
      {date < today ? (
        <wa-button
          size="s"
          appearance="outlined"
          variant="neutral"
          onClick={() => void navigate(paths.day(addDays(date, 1)))}
        >
          Next day
          <wa-icon slot="end" name="chevron-right"></wa-icon>
        </wa-button>
      ) : null}
      <wa-button
        size="s"
        appearance="plain"
        variant="neutral"
        onClick={() => void navigate(paths.history(date.slice(0, 7)))}
      >
        Month
      </wa-button>
    </div>
  );

  return (
    <div className="wa-stack wa-gap-l sg-timesheet-day">
      <PageHeader
        eyebrow={
          <Link to={paths.timesheet(period.start)}>
            Pay period {rangeLabel(period.start, period.end)}
          </Link>
        }
        title={longDate(date)}
      >
        {nav}
      </PageHeader>

      {timesheet.data?.submittedAt ? (
        <wa-callout variant="neutral" appearance="outlined" size="s">
          <wa-icon slot="icon" name="stamp"></wa-icon>
          This day is in a pay period you marked as submitted. Changes ask first.
        </wa-callout>
      ) : null}

      {day.isPending ? (
        <SkeletonCards count={2} line />
      ) : day.isError || !day.data ? (
        <LoadError message="Couldn't load this day." onRetry={() => void day.refetch()} />
      ) : (
        <>
          <DayBody
            day={day.data}
            now={now}
            future={date > today}
            tags={tags.data ?? []}
            display={settings.display}
            maxSessionMinutes={settings.maxSessionMinutes}
            onEdit={setEditing}
          />
          <SegmentDialog
            open={editing?.kind === "segment"}
            day={day.data}
            segment={editing?.kind === "segment" ? editing.row : null}
            tags={tags.data ?? []}
            rolloverHour={settings.rolloverHour}
            clock={settings.display.clockFormat}
            focus={editing?.kind === "segment" && editing.row?.end === null ? "end" : "start"}
            onClose={close("segment")}
            onFinishBreak={(row) => setEditing({ kind: "absence", row })}
          />
          <AbsenceDialog
            open={editing?.kind === "absence"}
            day={day.data}
            absence={editing?.kind === "absence" ? editing.row : null}
            tags={tags.data ?? []}
            rolloverHour={settings.rolloverHour}
            clock={settings.display.clockFormat}
            focus={editing?.kind === "absence" && editing.row?.end === null ? "end" : "start"}
            onClose={close("absence")}
          />
          <OverrideDialog
            open={editing?.kind === "override"}
            day={day.data}
            onClose={close("override")}
          />
        </>
      )}
    </div>
  );
}

function EditedMark({
  row,
  zone,
  clock,
}: {
  row: SegmentDto | AbsenceDto;
  zone: string;
  clock: ClockFormat;
}) {
  if (!row.edited && row.source === "punch") return null;
  const was =
    row.originalStart !== null
      ? `was ${formatClock(row.originalStart, zone, clock)}–${
          row.originalEnd !== null ? formatClock(row.originalEnd, zone, clock) : "open"
        }`
      : row.source === "manual"
        ? "added by hand"
        : null;
  return (
    <span className="wa-cluster wa-gap-2xs wa-caption-s sg-quiet">
      <wa-badge variant="neutral" appearance="outlined" pill>
        edited
      </wa-badge>
      {was ? <span>{was}</span> : null}
    </span>
  );
}

function DayBody({
  day,
  now,
  future,
  tags,
  display,
  maxSessionMinutes,
  onEdit,
}: {
  day: WorkDayDto;
  now: Instant;
  future: boolean;
  tags: readonly TagDto[];
  display: DisplayPrefs;
  maxSessionMinutes: number;
  onEdit: (e: Editing) => void;
}) {
  const totals = liveTotals(day, { maxSessionMinutes }, now);
  const clock = display.clockFormat;
  const rolledOver = now >= day.window.end;
  const span = (s: Instant, e: Instant | null) =>
    `${formatClock(s, day.timeZone, clock)} – ${e === null ? (rolledOver ? "no end" : "now") : formatClock(e, day.timeZone, clock)}`;
  const length = (s: Instant, e: Instant | null) =>
    e === null && rolledOver ? "" : formatDurationHm(Math.max(0, (e ?? now) - s));
  const tagName = (id: string | null) =>
    id ? (tags.find((t) => t.id === id)?.name ?? "Untagged") : "Untagged";
  const tagColor = (id: string | null) => {
    const color = id ? tags.find((t) => t.id === id)?.color : undefined;
    return color ? `var(--sg-${color})` : "var(--sg-untagged)";
  };
  const cell = exportCell(totals, display);
  const segments = [...day.segments].sort((a, b) => a.start - b.start);
  const absences = [...day.absences].sort((a, b) => a.start - b.start);

  return (
    <>
      <section className="wa-stack wa-gap-m" aria-label="Totals">
        {totals.needsReview ? (
          <wa-callout variant="warning" appearance="filled-outlined" size="s">
            <wa-icon slot="icon" name="circle-exclamation"></wa-icon>
            This day still has a stretch with no end. It counts only up to when the countdown hit
            zero until you give it one.
          </wa-callout>
        ) : null}
        {day.override ? (
          <div className="wa-cluster wa-gap-s">
            <wa-tag variant="neutral" appearance="outlined" size="s">
              {OVERRIDE_LABELS[day.override.type]}
            </wa-tag>
            <span className="wa-caption-m sg-quiet">
              {day.override.creditedMinutes > 0
                ? `Credits ${formatDurationHm(totals.overrideCreditMs)} for the balance; blank on the timesheet.`
                : `Target ${formatDurationHm(totals.targetMs)}.`}
              {day.override.note ? ` ${day.override.note}` : ""}
            </span>
          </div>
        ) : null}
        <dl className="sg-timesheet-facts">
          <div>
            <dt>Timesheet</dt>
            <dd className="sg-timesheet-facts-hours">{cell === "" ? "blank" : cell}</dd>
          </div>
          <div>
            <dt>Credited</dt>
            <dd>
              {formatDurationHm(totals.creditedMs)} of {formatDurationHm(totals.targetMs)}
            </dd>
          </div>
          <div>
            <dt>Balance</dt>
            <dd>{totals.closed ? describeBalance(totals.balanceMs) : "open"}</dd>
          </div>
          <div>
            <dt>Unpaid time away</dt>
            <dd>{formatDurationHm(totals.lostMs)}</dd>
          </div>
        </dl>
        <DayTimeline day={day} now={now} tags={tags} clock={clock} />
      </section>

      <div className="wa-cluster wa-gap-s sg-timesheet-noprint">
        <wa-button
          appearance="outlined"
          variant="neutral"
          disabled={future}
          onClick={() => onEdit({ kind: "segment", row: null })}
        >
          <wa-icon slot="start" name="plus"></wa-icon>
          Add work
        </wa-button>
        <wa-button
          appearance="outlined"
          variant="neutral"
          disabled={future}
          onClick={() => onEdit({ kind: "absence", row: null })}
        >
          <wa-icon slot="start" name="plus"></wa-icon>
          Add time away
        </wa-button>
        <wa-button
          appearance="outlined"
          variant="neutral"
          onClick={() => onEdit({ kind: "override" })}
        >
          <wa-icon slot="start" name="calendar-check"></wa-icon>
          Set day type
        </wa-button>
      </div>

      <section className="wa-stack wa-gap-s" aria-labelledby="sg-day-work">
        <h2 id="sg-day-work" className="wa-heading-m">
          Work
        </h2>
        {segments.length === 0 ? (
          <p className="sg-quiet">
            {future ? "This day hasn't happened yet." : "Nothing punched. Add work if you forgot."}
          </p>
        ) : (
          <ul className="wa-list-plain sg-timesheet-rows">
            {segments.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="sg-timesheet-row-button"
                  onClick={() => onEdit({ kind: "segment", row: s })}
                >
                  <span className="wa-split wa-gap-s">
                    <span className="sg-timesheet-span">{span(s.start, s.end)}</span>
                    <span className="sg-quiet">{length(s.start, s.end)}</span>
                  </span>
                  <EditedMark row={s} zone={day.timeZone} clock={clock} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="wa-stack wa-gap-s" aria-labelledby="sg-day-away">
        <h2 id="sg-day-away" className="wa-heading-m">
          Time away
        </h2>
        {absences.length === 0 ? (
          <p className="sg-quiet">None.</p>
        ) : (
          <ul className="wa-list-plain sg-timesheet-rows">
            {absences.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  className="sg-timesheet-row-button"
                  onClick={() => onEdit({ kind: "absence", row: a })}
                >
                  <span className="wa-split wa-gap-s">
                    <span className="wa-cluster wa-gap-xs">
                      <span
                        className="sg-timesheet-swatch"
                        style={{ "--sg-timesheet-color": tagColor(a.tagId) } as CSSProperties}
                      ></span>
                      <span className="sg-timesheet-span">{span(a.start, a.end)}</span>
                      <span>{tagName(a.tagId)}</span>
                    </span>
                    <span className="sg-quiet">
                      {length(a.start, a.end)}
                      {a.allowanceId ? " · allowance" : ""}
                    </span>
                  </span>
                  {a.note ? <span className="wa-caption-m">{a.note}</span> : null}
                  {totals.droppedAbsenceIds.includes(a.id) ? (
                    <span className="wa-caption-s sg-quiet">
                      You never clocked back in, so the day ends here. Tap to say when you came back
                      and when you left.
                    </span>
                  ) : null}
                  <EditedMark row={a} zone={day.timeZone} clock={clock} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
