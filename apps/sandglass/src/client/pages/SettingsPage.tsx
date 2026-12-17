/**
 * Settings (route /settings, behind the avatar), grouped as concept §4:
 * Schedule, Timesheet period, Allowances, Reminders, Display, Account. Every
 * control saves on change (no Save button), with a quiet "Saved" per
 * section.
 */

import "../styles/settings.css";
import type WaSwitch from "@awesome.me/webawesome/dist/components/switch/switch.js";
import { useQueryClient } from "@tanstack/react-query";
import { signOut as signOutEverywhere } from "@workspace/accounts/client/core";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import type { AllowanceDto, SettingsDto } from "../../shared/api/common";
import {
  DEFAULT_SCHEDULE,
  REMINDER_KINDS,
  ROUNDING_STEPS,
  type Weekday,
  workDateOf,
} from "../../shared/domain";
import type { UpdateSettingsInput } from "../../shared/schemas/settings";
import { describeWeekdays, formatDayLabel, REMINDER_COPY } from "../../shared/settings/model";
import { deviceTimeZone } from "../components/RequireAuth";
import { Dialog, PageHeader, Segmented } from "../components/ui";
import { clearOutbox } from "../features/now/outbox";
import {
  NumberSelect,
  PayPeriodFields,
  ScheduleGrid,
  TimeInput,
  TimeZoneSelect,
  WeekdayPicker,
} from "../features/settings/fields";
import { PushControls, usePushState } from "../features/settings/PushControls";
import { forgetThisDevice } from "../features/settings/push";
import {
  useAllowances,
  useArchiveAllowance,
  useCreateAllowance,
  useDeleteAllData,
  useUpdateAllowance,
} from "../features/settings/queries";
import { usePageTitle } from "../hooks/usePageTitle";
import { errorMessage } from "../lib/api";
import { useMeData, useTags, useUpdateSettings } from "../lib/queries";
import { showToast } from "../lib/toast";
import { paths } from "../paths";

/** Focus Cancel first in confirmation dialogs (wa-dialog honours autofocus). */
const AUTOFOCUS = { autofocus: true } as Record<never, never>;

type SectionId =
  | "schedule"
  | "pay-period"
  | "allowances"
  | "tags"
  | "reminders"
  | "display"
  | "account";
type Save = (patch: UpdateSettingsInput) => void;

function Section({
  id,
  title,
  status,
  children,
}: {
  id: SectionId;
  title: string;
  status?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className="sg-settings-section wa-stack wa-gap-l"
      aria-labelledby={`${id}-title`}
    >
      <div className="wa-split wa-align-items-baseline">
        <h2 id={`${id}-title`} className="wa-heading-m">
          {title}
        </h2>
        <span className="wa-caption-m sg-quiet" aria-live="polite">
          {status}
        </span>
      </div>
      {children}
    </section>
  );
}

function useToday(settings: SettingsDto): string {
  return workDateOf(Date.now(), settings.timeZone, settings.rolloverHour);
}

export function SettingsPage() {
  usePageTitle("Settings");
  const me = useMeData();
  const location = useLocation();
  const update = useUpdateSettings();
  const [lastSection, setLastSection] = useState<SectionId | null>(null);

  useEffect(() => {
    const id = location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, [location.hash]);

  const saver =
    (section: SectionId): Save =>
    (patch) => {
      setLastSection(section);
      update.mutate(patch, {
        onError: (error) => showToast(`Couldn't save: ${errorMessage(error)}`),
      });
    };
  const statusFor = (section: SectionId) =>
    lastSection !== section
      ? null
      : update.isPending
        ? "Saving…"
        : update.isError
          ? "Couldn't save. Try again."
          : update.isSuccess
            ? "Saved"
            : null;

  const s = me.settings;
  return (
    <div className="wa-stack wa-gap-2xl sg-settings">
      <PageHeader title="Settings" />
      <ScheduleSection settings={s} save={saver("schedule")} status={statusFor("schedule")} />
      <wa-divider></wa-divider>
      <PayPeriodSection settings={s} save={saver("pay-period")} status={statusFor("pay-period")} />
      <wa-divider></wa-divider>
      <AllowancesSection />
      <wa-divider></wa-divider>
      <Section id="tags" title="Tags">
        <p className="wa-body-s sg-quiet">
          The reasons you pick when you step out. Rename, recolour, reorder, archive or merge them.
        </p>
        <p className="wa-body-s">
          <Link to={paths.tags()}>Manage tags</Link>
        </p>
      </Section>
      <wa-divider></wa-divider>
      <RemindersSection settings={s} save={saver("reminders")} status={statusFor("reminders")} />
      <wa-divider></wa-divider>
      <DisplaySection settings={s} save={saver("display")} status={statusFor("display")} />
      <wa-divider></wa-divider>
      <AccountSection />
    </div>
  );
}

/* ── Schedule ─────────────────────────────────────────────────────────── */

const MAX_SESSION_OPTIONS = [8, 10, 12, 14, 16, 18, 20, 24].map((h) => ({
  value: h * 60,
  label: `${h} hours`,
}));
const ROLLOVER_OPTIONS = [0, 1, 2, 3, 4, 5, 6].map((h) => ({
  value: h,
  label: `${String(h).padStart(2, "0")}:00`,
}));

function ScheduleSection({
  settings,
  save,
  status,
}: {
  settings: SettingsDto;
  save: Save;
  status: ReactNode;
}) {
  const device = deviceTimeZone();
  return (
    <Section id="schedule" title="Schedule" status={status}>
      <ScheduleGrid
        value={settings.schedule}
        clock={settings.display.clockFormat}
        onChange={(schedule) => save({ schedule })}
      />
      <div>
        <wa-button
          size="s"
          appearance="plain"
          variant="neutral"
          onClick={() => save({ schedule: DEFAULT_SCHEDULE })}
        >
          <wa-icon slot="start" name="rotate-right"></wa-icon>
          Reset to Mon–Thu 9:00, Fri 4:00
        </wa-button>
      </div>
      <Segmented
        label="Week starts on"
        hideLabel={false}
        value={String(settings.weekStartsOn) as "1" | "7"}
        options={[
          { value: "1", label: "Monday" },
          { value: "7", label: "Sunday" },
        ]}
        onChange={(v) => {
          if (v) save({ weekStartsOn: v === "7" ? 7 : 1 });
        }}
      />
      <div className="wa-stack wa-gap-xs">
        <TimeZoneSelect value={settings.timeZone} onChange={(timeZone) => save({ timeZone })} />
        {device && device !== settings.timeZone ? (
          <div>
            <wa-button
              size="s"
              appearance="plain"
              variant="brand"
              onClick={() => save({ timeZone: device })}
            >
              Use this device's zone ({device.replace(/_/g, " ")})
            </wa-button>
          </div>
        ) : null}
      </div>
      <div className="wa-grid wa-gap-m sg-settings-two-up">
        <NumberSelect
          label="Day rolls over at"
          value={settings.rolloverHour}
          options={ROLLOVER_OPTIONS}
          hint="Work until 01:30 still counts for the day before."
          onChange={(rolloverHour) => save({ rolloverHour })}
        />
        <NumberSelect
          label="Ask me to review a session after"
          value={settings.maxSessionMinutes}
          options={MAX_SESSION_OPTIONS}
          hint="A clock left running longer than this needs a look."
          onChange={(maxSessionMinutes) => save({ maxSessionMinutes })}
        />
      </div>
      <wa-switch
        checked={settings.askReasonWhenEarly}
        hint="Done for today with time left asks once, optionally, for a tag."
        onChange={(e) => save({ askReasonWhenEarly: (e.target as WaSwitch).checked })}
      >
        Ask for a reason when leaving before the scheduled end
      </wa-switch>
    </Section>
  );
}

/* ── Pay period ───────────────────────────────────────────────────────── */

function PayPeriodSection({
  settings,
  save,
  status,
}: {
  settings: SettingsDto;
  save: Save;
  status: ReactNode;
}) {
  const today = useToday(settings);
  return (
    <Section id="pay-period" title="Timesheet period" status={status}>
      <PayPeriodFields
        value={settings.payPeriod}
        today={today}
        anchorLabel="Current period started on"
        onChange={(payPeriod) => save({ payPeriod })}
      />
    </Section>
  );
}

/* ── Allowances ───────────────────────────────────────────────────────── */

interface AllowanceDraft {
  id: string | null;
  builtin: "lunch" | null;
  name: string;
  minutes: number;
  usesPerDay: number;
  weekdays: Weekday[];
  tagId: string | null;
}

const MINUTE_OPTIONS = [5, 10, 15, 20, 25, 30, 40, 45, 60, 90, 120].map((m) => ({
  value: m,
  label: `${m} min`,
}));
const USES_OPTIONS = [1, 2, 3, 4, 5].map((n) => ({
  value: n,
  label: n === 1 ? "Once a day" : `${n} times a day`,
}));

function draftOf(a: AllowanceDto): AllowanceDraft {
  return {
    id: a.id,
    builtin: a.builtin,
    name: a.name,
    minutes: a.minutes,
    usesPerDay: a.usesPerDay,
    weekdays: [...a.weekdays],
    tagId: a.tagId,
  };
}

function AllowancesSection() {
  const allowances = useAllowances();
  const tags = useTags();
  const create = useCreateAllowance();
  const updateAllowance = useUpdateAllowance();
  const archive = useArchiveAllowance();
  const [draft, setDraft] = useState<AllowanceDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = (allowances.data ?? []).filter((a) => !a.archived);
  const tagName = (id: string | null) => tags.data?.find((t) => t.id === id)?.name ?? null;
  const busy = create.isPending || updateAllowance.isPending;

  function submit() {
    if (!draft) return;
    setError(null);
    const name = draft.name.trim();
    if (!name) return setError("Give it a name.");
    const body = {
      name,
      minutes: draft.minutes,
      weekdays: draft.weekdays,
      tagId: draft.tagId,
      ...(draft.builtin === "lunch" ? {} : { usesPerDay: draft.usesPerDay }),
    };
    const done = { onSuccess: () => setDraft(null), onError: (e: Error) => setError(e.message) };
    if (draft.id) updateAllowance.mutate({ id: draft.id, ...body }, done);
    else create.mutate({ ...body, usesPerDay: draft.usesPerDay }, done);
  }

  return (
    <Section id="allowances" title="Allowances">
      <p className="wa-body-s sg-quiet">
        Paid time away. While it lasts the countdown keeps running; anything beyond it is lost time.
        It covers the break, it isn't a bonus, so a short lunch earns nothing extra. Changes apply
        from the next day you clock in.
      </p>
      {allowances.isError ? (
        <p role="alert">Couldn't load allowances.</p>
      ) : (
        <ul className="wa-list-plain wa-stack wa-gap-s sg-settings-allowances">
          {active.map((a) => (
            <li key={a.id} className="wa-split wa-gap-s sg-settings-allowance">
              <div className="wa-stack wa-gap-3xs">
                <span className="wa-heading-s">{a.name}</span>
                <span className="wa-caption-m sg-quiet">
                  {a.minutes} min ·{" "}
                  {a.usesPerDay === 1 ? "one continuous break" : `${a.usesPerDay} a day`} ·{" "}
                  {describeWeekdays(a.weekdays)}
                  {tagName(a.tagId) ? ` · tagged ${tagName(a.tagId)}` : ""}
                </span>
              </div>
              <div className="wa-cluster wa-gap-2xs">
                <wa-button
                  size="s"
                  appearance="plain"
                  variant="neutral"
                  onClick={() => setDraft(draftOf(a))}
                >
                  <wa-icon name="pen" label={`Edit ${a.name}`}></wa-icon>
                </wa-button>
                {a.builtin ? null : (
                  <wa-button
                    size="s"
                    appearance="plain"
                    variant="neutral"
                    loading={archive.isPending && archive.variables === a.id}
                    onClick={() => archive.mutate(a.id)}
                  >
                    <wa-icon name="trash" label={`Remove ${a.name}`}></wa-icon>
                  </wa-button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div>
        <wa-button
          appearance="outlined"
          variant="neutral"
          onClick={() =>
            setDraft({
              id: null,
              builtin: null,
              name: "",
              minutes: 10,
              usesPerDay: 1,
              weekdays: [1, 2, 3, 4, 5],
              tagId: null,
            })
          }
        >
          <wa-icon slot="start" name="plus"></wa-icon>
          Add an allowance
        </wa-button>
      </div>
      <Dialog
        open={draft !== null}
        label={draft?.id ? `Edit ${draft.name || "allowance"}` : "New allowance"}
        onClose={() => setDraft(null)}
        footer={
          <>
            <wa-button appearance="plain" variant="neutral" onClick={() => setDraft(null)}>
              Cancel
            </wa-button>
            <wa-button variant="brand" loading={busy} onClick={submit}>
              Save
            </wa-button>
          </>
        }
      >
        {draft ? (
          <div className="wa-stack wa-gap-m">
            <wa-input
              label="Name"
              value={draft.name}
              maxlength={40}
              onInput={(e) => setDraft({ ...draft, name: (e.target as HTMLInputElement).value })}
            ></wa-input>
            <div className="wa-grid wa-gap-m sg-settings-two-up">
              <NumberSelect
                label="Minutes"
                value={draft.minutes}
                options={MINUTE_OPTIONS}
                onChange={(minutes) => setDraft({ ...draft, minutes })}
              />
              {draft.builtin === "lunch" ? (
                <p className="wa-caption-m sg-quiet">
                  Lunch is one continuous break a day. Coming back ends it; a second break is
                  ordinary time away.
                </p>
              ) : (
                <NumberSelect
                  label="Uses per day"
                  value={draft.usesPerDay}
                  options={USES_OPTIONS}
                  onChange={(usesPerDay) => setDraft({ ...draft, usesPerDay })}
                />
              )}
            </div>
            <WeekdayPicker
              label="Applies on"
              hint={draft.builtin === "lunch" ? "No lunch on Friday by default." : undefined}
              value={draft.weekdays}
              onChange={(weekdays) => setDraft({ ...draft, weekdays })}
            />
            <wa-select
              label="Tag for its time away"
              value={draft.tagId ?? ""}
              onChange={(e) => {
                const v = String((e.target as HTMLSelectElement).value ?? "");
                setDraft({ ...draft, tagId: v || null });
              }}
            >
              <wa-option value="">None</wa-option>
              {(tags.data ?? [])
                .filter((t) => !t.archived || t.id === draft.tagId)
                .map((t) => (
                  <wa-option key={t.id} value={t.id}>
                    {t.name}
                  </wa-option>
                ))}
            </wa-select>
            {error ? <p role="alert">{error}</p> : null}
          </div>
        ) : null}
      </Dialog>
    </Section>
  );
}

/* ── Reminders ────────────────────────────────────────────────────────── */

function RemindersSection({
  settings,
  save,
  status,
}: {
  settings: SettingsDto;
  save: Save;
  status: ReactNode;
}) {
  const push = usePushState();
  const today = useToday(settings);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [pauseDate, setPauseDate] = useState("");
  const paused = settings.pausedUntil !== null && settings.pausedUntil >= today;

  function confirmPause() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pauseDate) || pauseDate < today) return;
    save({ pausedUntil: pauseDate });
    setPauseOpen(false);
  }

  return (
    <Section id="reminders" title="Reminders" status={status}>
      <p className="wa-body-s sg-quiet">
        The two things that spoil a timesheet are forgetting to clock in and forgetting to clock
        out. Reminders are notifications on the devices you turn them on for.
      </p>
      <PushControls push={push} />
      {paused && settings.pausedUntil ? (
        <wa-callout variant="neutral" appearance="filled" size="s">
          <wa-icon slot="icon" name="bell-slash" variant="regular"></wa-icon>
          <div className="wa-split wa-gap-s">
            <span>Reminders are paused through {formatDayLabel(settings.pausedUntil)}.</span>
            <wa-button
              size="s"
              appearance="outlined"
              variant="neutral"
              onClick={() => save({ pausedUntil: null })}
            >
              Resume reminders
            </wa-button>
          </div>
        </wa-callout>
      ) : null}
      <div className="wa-stack wa-gap-l">
        {REMINDER_KINDS.map((kind) => (
          <wa-switch
            key={kind}
            checked={settings.reminders[kind]}
            hint={REMINDER_COPY[kind].hint}
            onChange={(e) => save({ reminders: { [kind]: (e.target as WaSwitch).checked } })}
          >
            {REMINDER_COPY[kind].label}
          </wa-switch>
        ))}
      </div>
      <div className="wa-stack wa-gap-xs">
        <h3 className="sg-settings-label">Quiet hours</h3>
        <p className="wa-caption-m sg-quiet">Nothing is sent between these times.</p>
        <div className="wa-grid wa-gap-m sg-settings-two-up">
          <TimeInput
            label="From"
            clock={settings.display.clockFormat}
            value={settings.quietHours.start}
            onChange={(start) => save({ quietHours: { ...settings.quietHours, start } })}
          />
          <TimeInput
            label="Until"
            clock={settings.display.clockFormat}
            value={settings.quietHours.end}
            onChange={(end) => save({ quietHours: { ...settings.quietHours, end } })}
          />
        </div>
      </div>
      {paused ? null : (
        <div>
          <wa-button appearance="outlined" variant="neutral" onClick={() => setPauseOpen(true)}>
            <wa-icon slot="start" name="bell-slash" variant="regular"></wa-icon>
            Pause reminders
          </wa-button>
        </div>
      )}
      <Dialog
        open={pauseOpen}
        label="Pause reminders"
        onClose={() => setPauseOpen(false)}
        footer={
          <>
            <wa-button appearance="plain" variant="neutral" onClick={() => setPauseOpen(false)}>
              Cancel
            </wa-button>
            <wa-button variant="brand" onClick={confirmPause}>
              Pause
            </wa-button>
          </>
        }
      >
        <div className="wa-stack wa-gap-m">
          <p>For leave or a holiday. Nothing is sent through the date you pick.</p>
          <wa-input
            type="date"
            label="Pause through"
            min={today}
            value={pauseDate}
            onInput={(e) => setPauseDate((e.target as HTMLInputElement).value)}
          ></wa-input>
        </div>
      </Dialog>
    </Section>
  );
}

/* ── Display ──────────────────────────────────────────────────────────── */

type Scheme = "system" | "light" | "dark";
declare global {
  interface Window {
    sandglassSetScheme?: (pref: string | null) => void;
    sandglassGetScheme?: () => string | null;
  }
}

const PLACES_OPTIONS = [0, 1, 2, 3, 4].map((n) => ({
  value: n,
  label: n === 0 ? "Whole hours (9)" : `${n} (${(8.75).toFixed(n)})`,
}));
const ROUNDING_OPTIONS = ROUNDING_STEPS.map((step) => ({
  value: step,
  label: step === 0 ? "None" : `Nearest ${step} minutes`,
}));

function DisplaySection({
  settings,
  save,
  status,
}: {
  settings: SettingsDto;
  save: Save;
  status: ReactNode;
}) {
  const d = settings.display;
  const [scheme, setScheme] = useState<Scheme>(() => {
    const pref = window.sandglassGetScheme?.();
    return pref === "light" || pref === "dark" ? pref : "system";
  });
  return (
    <Section id="display" title="Display" status={status}>
      <Segmented
        label="Hours"
        hideLabel={false}
        value={d.hoursFormat}
        options={[
          { value: "decimal", label: "Decimal (8.75)" },
          { value: "hm", label: "Hours and minutes (8:45)" },
        ]}
        onChange={(v) => {
          if (v) save({ display: { hoursFormat: v } });
        }}
      />
      <div className="wa-grid wa-gap-m sg-settings-two-up">
        <NumberSelect
          label="Decimal places"
          value={d.decimalPlaces}
          options={PLACES_OPTIONS}
          disabled={d.hoursFormat !== "decimal"}
          onChange={(decimalPlaces) => save({ display: { decimalPlaces } })}
        />
        <NumberSelect
          label="Timesheet rounding"
          value={d.rounding}
          options={ROUNDING_OPTIONS}
          hint="Display and export only; stored times never change."
          onChange={(rounding) => {
            const step = ROUNDING_STEPS.find((r) => r === rounding);
            if (step !== undefined) save({ display: { rounding: step } });
          }}
        />
      </div>
      <Segmented
        label="Clock"
        hideLabel={false}
        value={d.clockFormat}
        options={[
          { value: "24", label: "24-hour (18:05)" },
          { value: "12", label: "12-hour (6:05 pm)" },
        ]}
        onChange={(v) => {
          if (v) save({ display: { clockFormat: v } });
        }}
      />
      <div className="wa-stack wa-gap-l">
        <wa-switch
          checked={d.countdownSeconds}
          onChange={(e) => save({ display: { countdownSeconds: (e.target as WaSwitch).checked } })}
        >
          Show seconds on the clock
        </wa-switch>
        <wa-switch
          checked={d.showEvenTime}
          hint="When the week isn't even, show when you'd be even for the week."
          onChange={(e) => save({ display: { showEvenTime: (e.target as WaSwitch).checked } })}
        >
          Show "even for the week" time
        </wa-switch>
        <wa-switch
          checked={d.celebrations}
          hint="Off shows the end state without motion. Reduced motion does the same."
          onChange={(e) => save({ display: { celebrations: (e.target as WaSwitch).checked } })}
        >
          Celebrations
        </wa-switch>
      </div>
      <Segmented
        label="Theme"
        hideLabel={false}
        value={scheme}
        options={[
          { value: "system", label: "System" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        onChange={(v) => {
          const next = v ?? "system";
          setScheme(next);
          window.sandglassSetScheme?.(next === "system" ? null : next);
        }}
      />
    </Section>
  );
}

/* ── Account ──────────────────────────────────────────────────────────── */

function AccountSection() {
  const { user } = useMeData();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const del = useDeleteAllData();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");

  async function signOut() {
    setSigningOut(true);
    setSignOutError(null);
    // Forget this device's push subscription while the session still exists.
    await forgetThisDevice();
    try {
      await signOutEverywhere();
    } catch {
      setSigningOut(false);
      return setSignOutError("Couldn't sign you out. Try again.");
    }
    setSigningOut(false);
    // Unsent punches stay neither readable nor replayable on this browser.
    clearOutbox(user.id);
    qc.clear();
    navigate(paths.landing(), { replace: true });
  }

  function deleteEverything() {
    del.mutate(undefined, {
      onSuccess: async () => {
        setDeleteOpen(false);
        // The server forgot every device; this browser stops listening too.
        try {
          const reg = await navigator.serviceWorker?.getRegistration("/");
          await (await reg?.pushManager?.getSubscription())?.unsubscribe();
        } catch {
          // Best effort.
        }
        // A punch still queued here would recreate data after the wipe.
        clearOutbox(user.id);
        qc.clear();
        showToast("Your Sandglass data is deleted.");
        navigate(paths.welcome(), { replace: true });
      },
    });
  }

  return (
    <Section id="account" title="Account">
      <div className="wa-stack wa-gap-2xs">
        <span className="sg-settings-label">Signed in as</span>
        <span>
          {user.name ? `${user.name} · ` : ""}
          {user.email}
        </span>
      </div>
      <p className="wa-body-s sg-quiet">
        This is your Desk Drawer account: it also signs you in to the other Desk Drawer apps, such
        as Tidemark and Sprint Diary. Signing out here signs this browser out of all of them. You
        sign in with a link or code emailed to this address.
      </p>
      <div className="wa-cluster wa-gap-m">
        <wa-button
          appearance="outlined"
          variant="neutral"
          loading={signingOut}
          onClick={() => void signOut()}
        >
          <wa-icon slot="start" name="right-from-bracket"></wa-icon>
          Sign out
        </wa-button>
        {signOutError ? <span role="alert">{signOutError}</span> : null}
      </div>

      <div className="wa-stack wa-gap-s">
        <h3 className="sg-settings-label">Your data</h3>
        <p className="wa-body-s">
          Everything Sandglass stores: settings, tags, allowances, every segment and absence with
          its original times, day types and submitted periods.
        </p>
        <div className="wa-cluster wa-gap-s">
          <wa-button
            appearance="outlined"
            variant="neutral"
            href="/api/data/export?format=csv"
            download="sandglass.csv"
          >
            <wa-icon slot="start" name="download"></wa-icon>
            Export CSV
          </wa-button>
          <wa-button
            appearance="outlined"
            variant="neutral"
            href="/api/data/export?format=json"
            download="sandglass.json"
          >
            <wa-icon slot="start" name="download"></wa-icon>
            Export JSON
          </wa-button>
        </div>
      </div>
      <div>
        <wa-button appearance="outlined" variant="danger" onClick={() => setDeleteOpen(true)}>
          <wa-icon slot="start" name="trash"></wa-icon>
          Delete my data
        </wa-button>
      </div>
      <Dialog
        open={deleteOpen}
        label="Delete all Sandglass data?"
        onClose={() => setDeleteOpen(false)}
        footer={
          <>
            <wa-button
              appearance="plain"
              variant="neutral"
              {...AUTOFOCUS}
              onClick={() => setDeleteOpen(false)}
            >
              Cancel
            </wa-button>
            <wa-button
              variant="danger"
              loading={del.isPending}
              disabled={confirmText.trim().toLowerCase() !== "delete"}
              onClick={deleteEverything}
            >
              Delete everything
            </wa-button>
          </>
        }
      >
        <div className="wa-stack wa-gap-m">
          <p>
            This permanently removes every work day, segment, absence, tag, allowance and setting,
            and stops reminders on all your devices. Export first if you might need the hours. Your
            account stays.
          </p>
          <wa-input
            label='Type "delete" to confirm'
            value={confirmText}
            autocomplete="off"
            onInput={(e) => setConfirmText((e.target as HTMLInputElement).value)}
          ></wa-input>
          {del.isError ? <p role="alert">Couldn't delete just now. Try again.</p> : null}
        </div>
      </Dialog>
    </Section>
  );
}
