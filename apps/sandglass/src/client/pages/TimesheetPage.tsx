/**
 * Timesheet for one pay period (route /timesheet/:periodStart?).
 *
 * Purpose: make filling in the official time log a copy job (concept §3).
 * The decimal-hours column leads; "Copy hours" is the primary action and
 * copies one value per line with blank lines for days off and leave. The
 * rest: Copy table (TSV), tap a cell to copy it, Download CSV, Print (light
 * scheme, no colour), remembered format and rounding, mark as submitted,
 * and the days that need a look listed at the top.
 *
 * Times are edited in place: the In and Out cells open that stretch of work
 * with the cursor in its start or end (Out opens the break instead when the
 * day stops at one never clocked back in from), Break opens the break, a day
 * with nothing punched offers Add, and the row's detail lists every stretch
 * and time away to tap.
 */

import "@awesome.me/webawesome/dist/components/copy-button/copy-button.js";
import { isValidDate } from "@workspace/dates";
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import type { AbsenceDto, SegmentDto, SettingsDto, WorkDayDto } from "../../shared/api";
import type { TimesheetDto } from "../../shared/api/timesheet";
import {
  type ClockFormat,
  describeBalance,
  formatClock,
  formatDurationHm,
  formatHours,
  type HoursFormat,
  type Instant,
  OVERRIDE_LABELS,
  type PayPeriod,
  payPeriodByKey,
  payPeriodContaining,
  type RoundingStep,
  shiftPayPeriod,
  workDateOf,
} from "../../shared/domain";
import { longDate, rangeLabel, shortDate } from "../../shared/export/labels";
import {
  buildTimesheet,
  copyHoursText,
  csvFileName,
  type Timesheet,
  type TimesheetRow,
  timesheetTable,
  toCsv,
  toTsv,
} from "../../shared/export/timesheet";
import { LoadError, PageHeader, Segmented, SkeletonCards } from "../components/ui";
import { AbsenceDialog, SegmentDialog, type TimeFocus } from "../features/timesheet/DayEditors";
import { useSetSubmitted, useTimesheet } from "../features/timesheet/queries";
import { useClock } from "../hooks/useClock";
import { usePageTitle } from "../hooks/usePageTitle";
import { errorMessage } from "../lib/api";
import { liveTotals } from "../lib/live";
import { useMeData, useTags, useUpdateSettings } from "../lib/queries";
import { showToast } from "../lib/toast";
import { paths } from "../paths";
import "../styles/timesheet.css";

/** What the timesheet's edit dialog is open on. */
type Editing =
  | { date: string; kind: "segment"; row: SegmentDto | null; focus: TimeFocus }
  | { date: string; kind: "absence"; row: AbsenceDto | null; focus: TimeFocus };

type OnEdit = (e: Editing) => void;

const focusFor = (row: { end: Instant | null } | null): TimeFocus =>
  row !== null && row.end === null ? "end" : "start";

export function TimesheetPage() {
  const { periodStart } = useParams();
  const { settings } = useMeData();
  const today = workDateOf(Date.now(), settings.timeZone, settings.rolloverHour);

  if (!periodStart) {
    return <PeriodView period={payPeriodContaining(today, settings.payPeriod)} />;
  }
  const period = isValidDate(periodStart) ? payPeriodByKey(periodStart, settings.payPeriod) : null;
  if (!period) {
    // A date inside a period (or a stale link after a settings change): go to its period.
    const target = isValidDate(periodStart)
      ? payPeriodContaining(periodStart, settings.payPeriod)
      : payPeriodContaining(today, settings.payPeriod);
    return <Navigate to={paths.timesheet(target.start)} replace />;
  }
  return <PeriodView key={period.start} period={period} />;
}

/** Print in the light scheme regardless of the app's (theming.md: no colour on paper). */
function useLightPrint() {
  useEffect(() => {
    const root = document.documentElement;
    let wasDark = false;
    const before = () => {
      wasDark = root.classList.contains("wa-dark");
      root.classList.remove("wa-dark");
      root.classList.add("wa-light");
    };
    const after = () => {
      if (!wasDark) return;
      root.classList.remove("wa-light");
      root.classList.add("wa-dark");
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);
}

function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function liveSheet(
  data: TimesheetDto,
  settings: SettingsDto,
  now: Instant,
  today: string,
): Timesheet {
  const days = data.days.map((d) => ({ ...d, totals: liveTotals(d, settings, now) }));
  return buildTimesheet(data.period, days, {
    prefs: settings.display,
    weekStartsOn: settings.weekStartsOn,
    today,
    trackingSince: settings.trackingSince,
  });
}

function PeriodView({ period }: { period: PayPeriod }) {
  const { settings } = useMeData();
  const navigate = useNavigate();
  const now = useClock(30_000);
  const today = workDateOf(now, settings.timeZone, settings.rolloverHour);
  const ts = useTimesheet(period.start);
  usePageTitle(`Timesheet ${rangeLabel(period.start, period.end)}`);
  useLightPrint();

  const prev = shiftPayPeriod(period, -1, settings.payPeriod);
  const next = shiftPayPeriod(period, 1, settings.payPeriod);
  const isCurrent = period.start <= today && today <= period.end;

  const sheet = useMemo(
    () => (ts.data ? liveSheet(ts.data, settings, now, today) : null),
    [ts.data, settings, now, today],
  );

  return (
    <div className="wa-stack wa-gap-l sg-timesheet-page">
      <PageHeader
        eyebrow={isCurrent ? "Current period" : "Period"}
        title={rangeLabel(period.start, period.end)}
      >
        <p className="wa-body-m">Due {shortDate(period.payday)}</p>
        <div className="wa-cluster wa-gap-xs sg-timesheet-noprint">
          <wa-button
            size="s"
            appearance="outlined"
            variant="neutral"
            onClick={() => void navigate(paths.timesheet(prev.start))}
          >
            <wa-icon slot="start" name="chevron-left"></wa-icon>
            Previous
          </wa-button>
          <wa-button
            size="s"
            appearance="outlined"
            variant="neutral"
            onClick={() => void navigate(paths.timesheet(next.start))}
          >
            Next
            <wa-icon slot="end" name="chevron-right"></wa-icon>
          </wa-button>
          {!isCurrent ? (
            <wa-button
              size="s"
              appearance="plain"
              variant="neutral"
              onClick={() => void navigate(paths.timesheet())}
            >
              Current
            </wa-button>
          ) : null}
          <wa-input
            type="date"
            size="s"
            label="Go to the period with"
            className="sg-hide-label sg-timesheet-picker"
            onChange={(e) => {
              const v = (e.target as HTMLInputElement).value;
              if (isValidDate(v)) {
                void navigate(paths.timesheet(payPeriodContaining(v, settings.payPeriod).start));
              }
            }}
          ></wa-input>
        </div>
      </PageHeader>

      {ts.isPending ? (
        <SkeletonCards count={2} line />
      ) : ts.isError || !sheet || !ts.data ? (
        <LoadError message="Couldn't load the timesheet." onRetry={() => void ts.refetch()} />
      ) : (
        <SheetView data={ts.data} sheet={sheet} settings={settings} today={today} now={now} />
      )}
    </div>
  );
}

function SheetView({
  data,
  sheet,
  settings,
  today,
  now,
}: {
  data: TimesheetDto;
  sheet: Timesheet;
  settings: SettingsDto;
  today: string;
  now: Instant;
}) {
  const display = settings.display;
  const hours = (minutes: number) => formatHours(minutes, display);
  const submitted = data.submittedAt !== null;
  const tableText = toTsv(timesheetTable(sheet, display));
  const byDate = new Map(data.days.map((d) => [d.date, d]));
  const tags = useTags();
  const [editing, setEditing] = useState<Editing | null>(null);
  // Keep the last day while the dialog animates closed.
  const [lastDate, setLastDate] = useState<string | null>(null);
  const edit: OnEdit = (e) => {
    setLastDate(e.date);
    setEditing(e);
  };
  // Only the dialog that is showing may close itself: one that hides because
  // the other took over must not close that one too.
  const close = (kind: Editing["kind"]) => () => setEditing((e) => (e?.kind === kind ? null : e));
  // Mounted closed from the start: a wa-dialog first rendered already open
  // skips its open sequence, so it wouldn't focus the field asked for.
  const editDay = (lastDate ? byDate.get(lastDate) : undefined) ?? data.days[0];

  return (
    <>
      <section className="sg-timesheet-summary wa-cluster wa-gap-xl" aria-label="Period totals">
        <div className="wa-stack wa-gap-3xs">
          <span className="wa-caption-m sg-quiet">Hours on the log</span>
          <span className="sg-timesheet-total" data-testid="period-total">
            {hours(sheet.total.minutes)}
          </span>
        </div>
        <div className="wa-stack wa-gap-3xs">
          <span className="wa-caption-m sg-quiet">Credited</span>
          <span className="wa-heading-s">
            {formatDurationHm(sheet.total.creditedMs)} of {formatDurationHm(sheet.total.targetMs)}
          </span>
        </div>
        <div className="wa-stack wa-gap-3xs">
          <span className="wa-caption-m sg-quiet">Balance so far</span>
          <span className="wa-heading-s">{describeBalance(sheet.total.balanceMs)}</span>
        </div>
      </section>

      {sheet.needsReview.length > 0 ? (
        <wa-callout variant="warning" appearance="filled-outlined" size="s">
          <wa-icon slot="icon" name="circle-exclamation"></wa-icon>
          <div className="wa-stack wa-gap-2xs">
            <strong>
              {sheet.needsReview.length === 1
                ? "1 day needs a look before you submit."
                : `${sheet.needsReview.length} days need a look before you submit.`}
            </strong>
            <ul className="wa-cluster wa-gap-s wa-list-plain">
              {sheet.needsReview.map((d) => (
                <li key={d}>
                  <Link to={paths.day(d)}>{shortDate(d)}</Link>
                </li>
              ))}
            </ul>
          </div>
        </wa-callout>
      ) : null}

      <section className="wa-stack wa-gap-m sg-timesheet-noprint" aria-label="Copy and export">
        <div className="wa-cluster wa-gap-s">
          <wa-copy-button
            value={copyHoursText(sheet)}
            tooltip="none"
            onwa-copy={() => showToast("Hours copied, one day per line", "check")}
          >
            <wa-button variant="brand">
              <wa-icon slot="start" name="copy"></wa-icon>
              Copy hours
            </wa-button>
          </wa-copy-button>
          <wa-copy-button
            value={tableText}
            tooltip="none"
            onwa-copy={() => showToast("Table copied", "check")}
          >
            <wa-button appearance="outlined" variant="neutral">
              <wa-icon slot="start" name="table"></wa-icon>
              Copy table
            </wa-button>
          </wa-copy-button>
          <wa-button
            appearance="outlined"
            variant="neutral"
            onClick={() =>
              downloadCsv(csvFileName(sheet.period), toCsv(timesheetTable(sheet, display)))
            }
          >
            <wa-icon slot="start" name="file-csv"></wa-icon>
            Download CSV
          </wa-button>
          <wa-button appearance="outlined" variant="neutral" onClick={() => window.print()}>
            <wa-icon slot="start" name="print"></wa-icon>
            Print
          </wa-button>
        </div>
        <FormatControls settings={settings} />
      </section>

      <div
        className={submitted ? "sg-timesheet-sheet sg-timesheet-submitted" : "sg-timesheet-sheet"}
      >
        <table className="sg-timesheet-table">
          <caption className="wa-visually-hidden">
            Hours per day, {rangeLabel(sheet.period.start, sheet.period.end)}
          </caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col" className="sg-timesheet-col-hours">
                Hours
              </th>
              <th scope="col">In</th>
              <th scope="col">Out</th>
              <th scope="col">Break</th>
              <th scope="col">Notes</th>
            </tr>
          </thead>
          {sheet.weeks.map((week) => (
            <tbody key={week.start}>
              {week.rows.map((row) => (
                <DayRow
                  key={row.date}
                  row={row}
                  day={byDate.get(row.date)}
                  today={row.date === today}
                  future={row.date > today}
                  clock={display.clockFormat}
                  now={now}
                  onEdit={edit}
                />
              ))}
              <tr className="sg-timesheet-subtotal">
                <th scope="row">Week {rangeLabel(week.start, week.end)}</th>
                <td className="sg-timesheet-col-hours">{hours(week.minutes)}</td>
                <td colSpan={4} className="sg-quiet">
                  {formatDurationHm(week.creditedMs)} of {formatDurationHm(week.targetMs)} ·{" "}
                  {describeBalance(week.balanceMs)}
                </td>
              </tr>
            </tbody>
          ))}
          <tfoot>
            <tr className="sg-timesheet-grandtotal">
              <th scope="row">Period total</th>
              <td className="sg-timesheet-col-hours">{hours(sheet.total.minutes)}</td>
              <td colSpan={4}>
                {formatDurationHm(sheet.total.creditedMs)} of{" "}
                {formatDurationHm(sheet.total.targetMs)} · {describeBalance(sheet.total.balanceMs)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <SubmitSection data={data} />

      {editDay ? (
        <>
          <SegmentDialog
            open={editing?.kind === "segment"}
            day={editDay}
            segment={editing?.kind === "segment" ? editing.row : null}
            rolloverHour={settings.rolloverHour}
            clock={display.clockFormat}
            focus={editing?.focus ?? "start"}
            onClose={close("segment")}
            onFinishBreak={(row) =>
              edit({ date: editDay.date, kind: "absence", row, focus: "end" })
            }
          />
          <AbsenceDialog
            open={editing?.kind === "absence"}
            day={editDay}
            absence={editing?.kind === "absence" ? editing.row : null}
            tags={tags.data ?? []}
            rolloverHour={settings.rolloverHour}
            clock={display.clockFormat}
            focus={editing?.focus ?? "start"}
            onClose={close("absence")}
          />
        </>
      ) : null}
    </>
  );
}

function DayRow({
  row,
  day,
  today,
  future,
  clock,
  now,
  onEdit,
}: {
  row: TimesheetRow;
  day: WorkDayDto | undefined;
  today: boolean;
  future: boolean;
  clock: ClockFormat;
  now: Instant;
  onEdit: OnEdit;
}) {
  const [open, setOpen] = useState(false);
  const time = (at: Instant | null) => (at === null ? "" : formatClock(at, row.timeZone, clock));
  const segments = [...(day?.segments ?? [])].sort((a, b) => a.start - b.start);
  const first = segments[0];
  // The stretch that ends the day: the open one, else the latest end.
  const last =
    segments.find((s) => s.end === null) ??
    [...segments].sort((a, b) => (a.end ?? 0) - (b.end ?? 0)).at(-1);
  const absences = day?.absences ?? [];
  // Never clocked back in from: the day's end can only be set by finishing it.
  const openBreak = absences.find((a) => a.end === null);
  const onlyBreak = absences.length === 1 ? absences[0] : undefined;
  const breakText = openBreak
    ? today
      ? "open"
      : "no end"
    : row.breakMs > 0
      ? formatDurationHm(row.breakMs)
      : "paid";
  const when = shortDate(row.date);
  const detailId = `sg-ts-detail-${row.date}`;
  const classes = ["sg-timesheet-day-row"];
  if (today) classes.push("sg-timesheet-today");
  if (row.targetMs === 0 && row.minutes === 0) classes.push("sg-timesheet-off");
  return (
    <>
      <tr className={classes.join(" ")} data-date={row.date}>
        <th scope="row">
          <button
            type="button"
            className="sg-timesheet-date"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={() => setOpen((o) => !o)}
          >
            {shortDate(row.date)}
          </button>
        </th>
        <td className="sg-timesheet-col-hours">
          {row.cell === "" ? (
            <span className="sg-quiet">
              <span aria-hidden="true">–</span>
              <span className="wa-visually-hidden">blank</span>
            </span>
          ) : (
            <wa-copy-button
              value={row.cell}
              tooltip="copy"
              copy-label={`Copy ${row.cell}`}
              success-label="Copied"
            >
              <button type="button" className="sg-timesheet-cell">
                {row.cell}
              </button>
            </wa-copy-button>
          )}
        </td>
        <td>
          {first ? (
            <button
              type="button"
              className="sg-timesheet-time"
              aria-label={`Change ${when} clock-in, ${time(row.firstIn) || "none"}`}
              onClick={() =>
                onEdit({ date: row.date, kind: "segment", row: first, focus: "start" })
              }
            >
              {time(row.firstIn)}
            </button>
          ) : day && !future && row.targetMs > 0 && row.override === null ? (
            <button
              type="button"
              className="sg-timesheet-time sg-timesheet-add sg-timesheet-noprint"
              aria-label={`Add work on ${when}`}
              onClick={() => onEdit({ date: row.date, kind: "segment", row: null, focus: "start" })}
            >
              <wa-icon name="plus"></wa-icon>
              Add
            </button>
          ) : (
            time(row.firstIn)
          )}
        </td>
        <td>
          {last ? (
            <button
              type="button"
              className="sg-timesheet-time"
              aria-label={`Change ${when} clock-out, ${time(row.lastOut) || "still open"}`}
              onClick={() =>
                onEdit(
                  openBreak
                    ? { date: row.date, kind: "absence", row: openBreak, focus: "end" }
                    : { date: row.date, kind: "segment", row: last, focus: "end" },
                )
              }
            >
              {time(row.lastOut) || <span className="sg-quiet">open</span>}
            </button>
          ) : (
            time(row.lastOut)
          )}
        </td>
        <td>
          {absences.length > 0 ? (
            <button
              type="button"
              className="sg-timesheet-time"
              aria-label={`Change ${when} break, ${breakText}`}
              onClick={() => {
                const target = openBreak ?? onlyBreak;
                if (target) {
                  onEdit({
                    date: row.date,
                    kind: "absence",
                    row: target,
                    focus: focusFor(target),
                  });
                } else {
                  // Several: list them to pick from.
                  setOpen(true);
                }
              }}
            >
              {openBreak || row.breakMs > 0 ? (
                breakText
              ) : (
                <span className="sg-quiet">{breakText}</span>
              )}
            </button>
          ) : null}
        </td>
        <td>
          <RowNotes row={row} />
        </td>
      </tr>
      {open ? (
        <tr className="sg-timesheet-detail" id={detailId}>
          <td colSpan={6}>
            <RowDetail
              row={row}
              day={day}
              future={future}
              clock={clock}
              now={now}
              onEdit={onEdit}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function RowNotes({ row }: { row: TimesheetRow }) {
  return (
    <span className="wa-cluster wa-gap-2xs">
      {row.override ? (
        <wa-tag size="s" variant="neutral" appearance="outlined">
          {OVERRIDE_LABELS[row.override]}
        </wa-tag>
      ) : null}
      {row.needsReview ? (
        <wa-badge variant="warning" appearance="filled-outlined">
          needs review
        </wa-badge>
      ) : null}
      {row.edited ? (
        <wa-badge variant="neutral" appearance="outlined">
          edited
        </wa-badge>
      ) : null}
      {row.notes
        .filter((n) => n.endsWith(" OT"))
        .map((n) => (
          <span key={n} className="sg-timesheet-ot">
            {n}
          </span>
        ))}
    </span>
  );
}

function RowDetail({
  row,
  day,
  future,
  clock,
  now,
  onEdit,
}: {
  row: TimesheetRow;
  day: WorkDayDto | undefined;
  future: boolean;
  clock: ClockFormat;
  now: Instant;
  onEdit: OnEdit;
}) {
  const rolledOver = day !== undefined && now >= day.window.end;
  const span = (s: Instant, e: Instant | null) =>
    e === null && rolledOver
      ? `${formatClock(s, row.timeZone, clock)}–no end`
      : `${formatClock(s, row.timeZone, clock)}–${e === null ? "now" : formatClock(e, row.timeZone, clock)} (${formatDurationHm((e ?? now) - s)})`;
  const items = [
    ...(day?.segments ?? []).map((s) => ({
      key: s.id,
      at: s.start,
      text: `Work ${span(s.start, s.end)}`,
      edit: { date: row.date, kind: "segment", row: s, focus: focusFor(s) } satisfies Editing,
    })),
    ...(day?.absences ?? []).map((a) => ({
      key: a.id,
      at: a.start,
      text: `Away ${span(a.start, a.end)}${a.note ? ` · ${a.note}` : ""}`,
      edit: { date: row.date, kind: "absence", row: a, focus: focusFor(a) } satisfies Editing,
    })),
  ].sort((a, b) => a.at - b.at);
  const editable = day !== undefined && !future;
  return (
    <div className="wa-stack wa-gap-xs">
      <p className="wa-heading-s">{longDate(row.date)}</p>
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
      <p className="wa-caption-m sg-quiet">
        Credited {formatDurationHm(row.creditedMs)} of {formatDurationHm(row.targetMs)}
        {row.overrideCreditMs > 0
          ? ` (${formatDurationHm(row.overrideCreditMs)} from the day type, not on the log)`
          : ""}
      </p>
      <div className="wa-cluster wa-gap-s sg-timesheet-noprint">
        {editable ? (
          <>
            <wa-button
              size="s"
              appearance="outlined"
              variant="neutral"
              onClick={() => onEdit({ date: row.date, kind: "segment", row: null, focus: "start" })}
            >
              <wa-icon slot="start" name="plus"></wa-icon>
              Add work
            </wa-button>
            <wa-button
              size="s"
              appearance="outlined"
              variant="neutral"
              onClick={() => onEdit({ date: row.date, kind: "absence", row: null, focus: "start" })}
            >
              <wa-icon slot="start" name="plus"></wa-icon>
              Add time away
            </wa-button>
          </>
        ) : null}
        <Link to={paths.day(row.date)}>Open the day</Link>
      </div>
    </div>
  );
}

const ROUNDING_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "0", label: "None" },
  { value: "5", label: "5 min" },
  { value: "6", label: "6 min" },
  { value: "15", label: "15 min" },
];

function FormatControls({ settings }: { settings: SettingsDto }) {
  const update = useUpdateSettings();
  const d = settings.display;
  const save = (display: Partial<SettingsDto["display"]>) =>
    update.mutate(
      { display },
      { onError: (e) => showToast(`Couldn't save: ${errorMessage(e)}`, "circle-info") },
    );
  return (
    <wa-details summary="Format and rounding" className="sg-timesheet-format">
      <div className="wa-stack wa-gap-m">
        <Segmented<HoursFormat>
          label="Hours"
          hideLabel={false}
          size="s"
          value={d.hoursFormat}
          options={[
            { value: "decimal", label: "8.75" },
            { value: "hm", label: "8:45" },
          ]}
          onChange={(v) => v && save({ hoursFormat: v })}
        />
        <Segmented<string>
          label="Rounding (display and export only)"
          hideLabel={false}
          size="s"
          value={String(d.rounding)}
          options={ROUNDING_OPTIONS}
          onChange={(v) => v && save({ rounding: Number(v) as RoundingStep })}
        />
        <Segmented<ClockFormat>
          label="Clock"
          hideLabel={false}
          size="s"
          value={d.clockFormat}
          options={[
            { value: "24", label: "24-hour" },
            { value: "12", label: "12-hour" },
          ]}
          onChange={(v) => v && save({ clockFormat: v })}
        />
      </div>
    </wa-details>
  );
}

const STAMP = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

function SubmitSection({ data }: { data: TimesheetDto }) {
  const mark = useSetSubmitted(data.period.start);
  const submittedAt = data.submittedAt;
  const toggle = (value: boolean) =>
    mark.mutate(value, {
      onError: (e) => showToast(`Couldn't save: ${errorMessage(e)}`, "circle-info"),
    });
  return (
    <section className="wa-stack wa-gap-s sg-timesheet-noprint" aria-label="Submission">
      {submittedAt !== null ? (
        <div className="wa-cluster wa-gap-s">
          <wa-tag variant="neutral" appearance="filled-outlined" data-testid="submitted-stamp">
            <wa-icon name="stamp"></wa-icon>
            Submitted {STAMP.format(new Date(submittedAt))}
          </wa-tag>
          <wa-button
            size="s"
            appearance="plain"
            variant="neutral"
            loading={mark.isPending}
            onClick={() => toggle(false)}
          >
            Not submitted after all
          </wa-button>
        </div>
      ) : (
        <div className="wa-cluster wa-gap-s">
          <wa-button
            appearance="outlined"
            variant="neutral"
            loading={mark.isPending}
            onClick={() => toggle(true)}
          >
            <wa-icon slot="start" name="stamp"></wa-icon>
            Mark as submitted
          </wa-button>
          <span className="wa-caption-m sg-quiet">Changes to a submitted period ask first.</span>
        </div>
      )}
    </section>
  );
}
