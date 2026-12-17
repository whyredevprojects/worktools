/**
 * Form pieces shared by Settings and onboarding: the weekday schedule grid,
 * the pay period fields, a weekday picker, time and zone inputs.
 */

import "@awesome.me/webawesome/dist/components/checkbox-group/checkbox-group.js";
import type WaCheckbox from "@awesome.me/webawesome/dist/components/checkbox/checkbox.js";
import type WaInput from "@awesome.me/webawesome/dist/components/input/input.js";
import type WaSelect from "@awesome.me/webawesome/dist/components/select/select.js";
import { addDays } from "@workspace/dates";
import { useMemo } from "react";
import {
  type DaySchedule,
  formatHoursMinutes,
  type LocalDate,
  type PayPeriodConfig,
  type PayPeriodKind,
  payPeriodContaining,
  type Weekday,
  type WeekSchedule,
  weeklyTargetMinutes,
} from "../../../shared/domain";
import { payPeriodSummary } from "../../../shared/settings/model";
import type { TimeClock } from "../../../shared/time-entry";
import { TimeField } from "../../components/TimeField";

export const WEEKDAYS: readonly { value: Weekday; short: string; long: string }[] = [
  { value: 1, short: "Mon", long: "Monday" },
  { value: 2, short: "Tue", long: "Tuesday" },
  { value: 3, short: "Wed", long: "Wednesday" },
  { value: 4, short: "Thu", long: "Thursday" },
  { value: 5, short: "Fri", long: "Friday" },
  { value: 6, short: "Sat", long: "Saturday" },
  { value: 7, short: "Sun", long: "Sunday" },
];

/* ── Inputs ───────────────────────────────────────────────────────────── */

/** A typed time ("HH:MM" value), saved when the field is left. */
export function TimeInput({
  label,
  value,
  onChange,
  clock,
  disabled = false,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  clock: TimeClock;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <TimeField
      label={label}
      value={value}
      clock={clock}
      disabled={disabled}
      {...(hint ? { hint } : {})}
      className="sg-settings-time"
      onCommit={onChange}
    />
  );
}

/** A select over a fixed list of numeric options. */
export function NumberSelect({
  label,
  value,
  options,
  onChange,
  hint,
  disabled = false,
  hideLabel = false,
}: {
  label: string;
  value: number;
  options: readonly { value: number; label: string }[];
  onChange: (value: number) => void;
  hint?: string;
  disabled?: boolean;
  hideLabel?: boolean;
}) {
  const list = options.some((o) => o.value === value)
    ? options
    : [{ value, label: String(value) }, ...options];
  return (
    <wa-select
      label={label}
      value={String(value)}
      hint={hint ?? ""}
      disabled={disabled}
      {...(hideLabel ? { className: "sg-hide-label" } : {})}
      onChange={(e) => {
        const next = Number((e.target as WaSelect).value);
        if (Number.isFinite(next)) onChange(next);
      }}
    >
      {list.map((o) => (
        <wa-option key={o.value} value={String(o.value)}>
          {o.label}
        </wa-option>
      ))}
    </wa-select>
  );
}

/** 0:00 to 14:00 in quarter hours. */
const TARGET_OPTIONS = Array.from({ length: 57 }, (_, i) => ({
  value: i * 15,
  label: formatHoursMinutes(i * 15),
}));

function zoneLabel(zone: string): string {
  return zone.replace(/_/g, " ").replace(/\//g, " / ");
}

export function TimeZoneSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (zone: string) => void;
}) {
  const zones = useMemo(() => {
    let list: string[] = [];
    try {
      list = Intl.supportedValuesOf("timeZone");
    } catch {
      list = [];
    }
    return list.includes(value) ? list : [value, ...list];
  }, [value]);
  return (
    <wa-select
      label="Time zone"
      value={value}
      hint="Reminders and new punches use this zone. Earlier days keep the zone they were punched in."
      onChange={(e) => {
        const next = (e.target as WaSelect).value;
        if (typeof next === "string" && next) onChange(next);
      }}
    >
      {zones.map((z) => (
        <wa-option key={z} value={z}>
          {zoneLabel(z)}
        </wa-option>
      ))}
    </wa-select>
  );
}

export function WeekdayPicker({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string | undefined;
  value: readonly Weekday[];
  onChange: (days: Weekday[]) => void;
}) {
  return (
    <wa-checkbox-group label={label} hint={hint ?? ""} orientation="horizontal">
      {WEEKDAYS.map((d) => (
        <wa-checkbox
          key={d.value}
          checked={value.includes(d.value)}
          onChange={(e) => {
            const checked = (e.target as WaCheckbox).checked;
            const next = checked
              ? [...new Set([...value, d.value])]
              : value.filter((v) => v !== d.value);
            onChange(next.sort((a, b) => a - b));
          }}
        >
          <span aria-hidden="true">{d.short}</span>
          <span className="wa-visually-hidden">{d.long}</span>
        </wa-checkbox>
      ))}
    </wa-checkbox-group>
  );
}

/* ── Schedule ─────────────────────────────────────────────────────────── */

/** Seven rows: weekday, target (H:MM) and expected start. */
export function ScheduleGrid({
  value,
  onChange,
  clock = "24",
}: {
  value: WeekSchedule;
  onChange: (next: WeekSchedule) => void;
  clock?: TimeClock;
}) {
  const setDay = (index: number, patch: Partial<DaySchedule>) => {
    const next = value.map((d, i) => (i === index ? { ...d, ...patch } : d));
    onChange(next as unknown as WeekSchedule);
  };
  return (
    <div className="wa-stack wa-gap-s">
      <fieldset className="sg-settings-schedule">
        <legend className="wa-visually-hidden">Hours per weekday</legend>
        <span className="sg-settings-label" aria-hidden="true">
          Day
        </span>
        <span className="sg-settings-label" aria-hidden="true">
          Target
        </span>
        <span className="sg-settings-label" aria-hidden="true">
          Starts at
        </span>
        {WEEKDAYS.map((d, i) => {
          const day = value[i];
          if (!day) return null;
          return (
            <div
              key={d.value}
              className="sg-settings-schedule-row"
              data-off={day.targetMinutes === 0}
            >
              <span className="sg-settings-day">
                <span aria-hidden="true">{d.short}</span>
                <span className="wa-visually-hidden">{d.long}</span>
              </span>
              <NumberSelect
                label={`${d.long} target`}
                hideLabel
                value={day.targetMinutes}
                options={TARGET_OPTIONS}
                onChange={(targetMinutes) => setDay(i, { targetMinutes })}
              />
              <TimeField
                label={`${d.long} start`}
                className="sg-hide-label sg-settings-time"
                value={day.start}
                clock={clock}
                nudge={false}
                disabled={day.targetMinutes === 0}
                onCommit={(start) => setDay(i, { start })}
              />
            </div>
          );
        })}
      </fieldset>
      <p className="wa-caption-m sg-quiet">
        Week total {formatHoursMinutes(weeklyTargetMinutes(value))}. Lunch is credited, so a
        nine-hour day from 09:00 ends at 18:00. Changes apply from the next day you clock in; past
        days keep their targets.
      </p>
    </div>
  );
}

/* ── Pay period ───────────────────────────────────────────────────────── */

const KIND_OPTIONS: readonly { value: PayPeriodKind; label: string }[] = [
  { value: "biweekly", label: "Every 2 weeks (14 days)" },
  { value: "weekly", label: "Every week (7 days)" },
  { value: "semi_monthly", label: "Twice a month (1st–15th, 16th–end)" },
  { value: "monthly", label: "Calendar month" },
];

const OFFSET_OPTIONS = Array.from({ length: 15 }, (_, i) => ({
  value: i,
  label: i === 0 ? "On the last day" : i === 1 ? "1 day after it ends" : `${i} days after it ends`,
}));

export function PayPeriodFields({
  value,
  today,
  onChange,
  anchorLabel = "When did your current period start?",
}: {
  value: PayPeriodConfig;
  today: LocalDate;
  onChange: (next: PayPeriodConfig) => void;
  anchorLabel?: string;
}) {
  const fixedLength = value.kind === "weekly" || value.kind === "biweekly";
  const current = payPeriodContaining(today, value);
  return (
    <div className="wa-stack wa-gap-m">
      <wa-select
        label="Length"
        value={value.kind}
        onChange={(e) => {
          const kind = String((e.target as WaSelect).value) as PayPeriodKind;
          if (KIND_OPTIONS.some((o) => o.value === kind)) onChange({ ...value, kind });
        }}
      >
        {KIND_OPTIONS.map((o) => (
          <wa-option key={o.value} value={o.value}>
            {o.label}
          </wa-option>
        ))}
      </wa-select>
      {fixedLength ? (
        <wa-input
          type="date"
          label={anchorLabel}
          hint="A biweekly cycle has two possible phases; this picks yours. Any period's first day works."
          value={current.start}
          max={addDays(today, 31)}
          onChange={(e) => {
            const anchor = String((e.target as WaInput).value ?? "");
            if (/^\d{4}-\d{2}-\d{2}$/.test(anchor)) onChange({ ...value, anchor });
          }}
        ></wa-input>
      ) : null}
      <NumberSelect
        label="Timesheet due"
        value={value.paydayOffsetDays}
        options={OFFSET_OPTIONS}
        hint="4 days after a period that ends on Sunday is the Thursday after."
        onChange={(paydayOffsetDays) => onChange({ ...value, paydayOffsetDays })}
      />
      <p className="wa-body-s" aria-live="polite">
        {payPeriodSummary(value, today)}
      </p>
    </div>
  );
}
