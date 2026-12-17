/**
 * Onboarding at /welcome (concept §3 "Onboarding"): three steps.
 * 1. Schedule: the weekday grid, prefilled Mon–Thu 9:00, Fri 4:00.
 * 2. Timesheet period: length, "When did your current period start?", due date.
 *    Asked, never guessed: a biweekly cycle has two possible phases.
 * 3. Reminders: the browser's permission prompt only after a tap, with
 *    Tidemark's iOS "add to Home Screen first" copy.
 * Each step saves on Next; Skip keeps the defaults. Finishing marks the
 * account onboarded and goes where the user was heading.
 */

import "../styles/settings.css";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { PayPeriodConfig, WeekSchedule } from "../../shared/domain";
import { workDateOf } from "../../shared/domain";
import { deviceTimeZone } from "../components/RequireAuth";
import { Wordmark } from "../components/Shell";
import { PayPeriodFields, ScheduleGrid } from "../features/settings/fields";
import { PushUnavailable, usePushState } from "../features/settings/PushControls";
import { usePageTitle } from "../hooks/usePageTitle";
import { useMarkOnboarded, useMeData, useUpdateSettings } from "../lib/queries";
import { paths } from "../paths";

const STEPS = ["Schedule", "Timesheet", "Reminders"] as const;

export function WelcomePage() {
  usePageTitle("Welcome");
  const me = useMeData();
  const navigate = useNavigate();
  const location = useLocation();
  const markOnboarded = useMarkOnboarded();
  const update = useUpdateSettings();
  const push = usePushState();
  const [pushTried, setPushTried] = useState(false);
  const [step, setStep] = useState(0);

  const s = me.settings;
  const [schedule, setSchedule] = useState<WeekSchedule>(s.schedule);
  const [payPeriod, setPayPeriod] = useState<PayPeriodConfig>(s.payPeriod);
  const zone = deviceTimeZone() ?? s.timeZone;
  const today = workDateOf(Date.now(), zone, s.rolloverHour);

  const state = location.state as { next?: unknown } | null;
  const next =
    typeof state?.next === "string" && state.next.startsWith("/") && state.next !== paths.welcome()
      ? state.next
      : paths.now();

  function finish() {
    markOnboarded.mutate(undefined, {
      onSuccess: () => navigate(next, { replace: true }),
    });
  }

  function saveAndContinue() {
    if (step === 0) update.mutate({ schedule });
    if (step === 1) update.mutate({ payPeriod });
    if (step >= STEPS.length - 1) finish();
    else setStep(step + 1);
  }

  const skip = () => (step >= STEPS.length - 1 ? finish() : setStep(step + 1));

  return (
    <div className="sg-boot">
      <main id="main" className="sg-column wa-stack wa-gap-xl sg-settings-welcome">
        <div className="wa-split">
          <Wordmark />
          <wa-button appearance="plain" variant="neutral" onClick={skip}>
            Skip for now
          </wa-button>
        </div>
        <p className="wa-caption-m sg-quiet">
          Step {step + 1} of {STEPS.length} · {STEPS[step]}
        </p>

        {step === 0 ? (
          <section className="wa-stack wa-gap-l" key="schedule" aria-labelledby="welcome-title">
            <h1 id="welcome-title" className="wa-heading-xl">
              Your working week
            </h1>
            <p className="wa-body-l">
              Sandglass counts each day down to zero. Set the hours you owe on each day; days off
              are 0:00.
            </p>
            <ScheduleGrid value={schedule} clock={s.display.clockFormat} onChange={setSchedule} />
          </section>
        ) : null}

        {step === 1 ? (
          <section className="wa-stack wa-gap-l" key="pay" aria-labelledby="welcome-title">
            <h1 id="welcome-title" className="wa-heading-xl">
              Your timesheet period
            </h1>
            <p className="wa-body-l">
              Each timesheet covers one period, so Sandglass needs to know where yours starts and
              when it's due.
            </p>
            <PayPeriodFields value={payPeriod} today={today} onChange={setPayPeriod} />
          </section>
        ) : null}

        {step === 2 ? (
          <section className="wa-stack wa-gap-l" key="reminders" aria-labelledby="welcome-title">
            <h1 id="welcome-title" className="wa-heading-xl">
              Reminders
            </h1>
            <p className="wa-body-l">
              The two things that spoil a timesheet are forgetting to clock in and forgetting to
              clock out. Sandglass can remind you, and stays quiet in the evening and while you're
              on leave.
            </p>
            {push.endpoint ? (
              <p className="wa-cluster wa-gap-xs" role="status">
                <wa-icon name="check"></wa-icon> Reminders are on for this device.
              </p>
            ) : push.support === "supported" || !pushTried ? (
              <div>
                <wa-button
                  variant="brand"
                  appearance="outlined"
                  loading={push.busy}
                  onClick={async () => {
                    setPushTried(true);
                    await push.enable();
                  }}
                >
                  <wa-icon slot="start" name="bell" variant="regular"></wa-icon>
                  Turn on reminders
                </wa-button>
              </div>
            ) : null}
            {pushTried || push.support === "ios-install" ? (
              <PushUnavailable support={push.support} />
            ) : null}
            {push.problem ? <p className="wa-body-s">{push.problem}</p> : null}
            <p className="wa-caption-m sg-quiet">
              You can choose which reminders you get, and set quiet hours, in Settings.
            </p>
          </section>
        ) : null}

        <div className="wa-split">
          {step > 0 ? (
            <wa-button appearance="plain" variant="neutral" onClick={() => setStep(step - 1)}>
              <wa-icon slot="start" name="arrow-left"></wa-icon>
              Back
            </wa-button>
          ) : (
            <span />
          )}
          <wa-button
            variant="brand"
            size="l"
            loading={markOnboarded.isPending || update.isPending}
            onClick={saveAndContinue}
          >
            {step >= STEPS.length - 1 ? "Start" : "Next"}
            {step >= STEPS.length - 1 ? null : <wa-icon slot="end" name="arrow-right"></wa-icon>}
          </wa-button>
        </div>
      </main>
    </div>
  );
}
