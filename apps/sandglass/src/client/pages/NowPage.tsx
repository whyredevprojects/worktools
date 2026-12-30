/**
 * Now (home): the countdown, punches, today's timeline and the
 * needs-review banner. Loaded eagerly as /now.
 *
 * Punches are optimistic and offline-tolerant: each goes into the outbox
 * (features/now/outbox.ts) first, the screen shows the server's state with
 * queued punches applied, and the outbox replays them with the same client
 * id until the server answers. The countdown is recomputed every second
 * from stored timestamps (liveTotals), never kept as a running counter.
 */

import { useQueryClient } from "@tanstack/react-query";
import { weekdayName } from "@workspace/dates";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { TagDto, WorkDayDto } from "../../shared/api/common";
import type { NowDto, PunchAction, PunchResultDto } from "../../shared/api/now";
import {
  type DayTotals,
  expectedStartAt,
  finishAt,
  formatClock,
  type Instant,
  leaveEvenAt,
  MINUTE,
  scheduledEndAt,
  weekLine,
} from "../../shared/domain";
import { isNowAction } from "../../shared/now/actions";
import {
  actionsFor,
  deepLinkConfirmText,
  deepLinkProblem,
  deepLinkRunsAtOnce,
  heroStateOf,
  isAfterHours,
  lunchAvailableOn,
  punchForDeepLink,
  punchToastText,
  shortDayMessage,
  titleOf,
} from "../../shared/now/model";
import { applyQueued, pendingId } from "../../shared/now/optimistic";
import { LoadError, SkeletonCards } from "../components/ui";
import { Hero, WeekLineText } from "../features/now/Hero";
import { addPunch, drain, setSyncHandlers, useOutbox } from "../features/now/outbox";
import { saveAbsenceNote, saveShortfall, undoPunch, useNow } from "../features/now/queries";
import { ReviewBanner } from "../features/now/ReviewBanner";
import { StartedEarlierDialog } from "../features/now/StartedEarlier";
import { chipTags, TagNoteFields, type TagNoteValue, TagSheet } from "../features/now/TagSheet";
import { Timeline } from "../features/now/Timeline";
import { showUndoToast } from "../features/now/undoToast";
import { useTagUsage } from "../features/stats/queries";
import { AbsenceDialog, SegmentDialog } from "../features/timesheet/DayEditors";
import { type StretchEdit, StretchList } from "../features/timesheet/StretchList";
import { useClock } from "../hooks/useClock";
import { useOnline } from "../hooks/useOnline";
import { usePageTitle } from "../hooks/usePageTitle";
import { errorMessage } from "../lib/api";
import { liveTotals } from "../lib/live";
import { useMeData, useTags } from "../lib/queries";
import { showActionToast, showToast } from "../lib/toast";
import "../styles/now.css";

const PUNCH_ICONS: Record<PunchAction, string> = {
  clock_in: "play",
  lunch: "utensils",
  step_out: "door-open",
  back: "play",
  done: "flag-checkered",
};

/** What the bottom sheet is asking about. */
type Sheet =
  | { key: string; kind: "absence"; absenceId: string; label: string; open: boolean }
  | {
      key: string;
      kind: "shortfall";
      date: string;
      doneClientId: string;
      label: string;
      open: boolean;
    };

export function NowPage() {
  const now = useNow();
  const tags = useTags();
  if (now.isPending) {
    return (
      <>
        <h1 className="wa-visually-hidden">Now</h1>
        <SkeletonCards count={2} />
      </>
    );
  }
  if (now.isError || !now.data) {
    return (
      <>
        <h1 className="wa-visually-hidden">Now</h1>
        <LoadError message="Couldn't load today." onRetry={() => void now.refetch()} />
      </>
    );
  }
  return <NowScreen server={now.data} tags={tags.data ?? []} />;
}

function NowScreen({ server, tags }: { server: NowDto; tags: readonly TagDto[] }) {
  const me = useMeData();
  const { settings } = me;
  const userId = me.user.id;
  const qc = useQueryClient();
  const outbox = useOutbox(userId);
  const online = useOnline();
  const now = useClock(1000);
  const usage = useTagUsage();
  const uses = useMemo(
    () => new Map((usage.data ?? []).map((u) => [u.tagId, u.uses])),
    [usage.data],
  );

  const view = useMemo(
    () => applyQueued(server, outbox.queue, settings),
    [server, outbox.queue, settings],
  );
  const todayDto = view.week.find((d) => d.date === view.today) ?? view.week[0];
  const weekTotals = view.week.map((d) => liveTotals(d, settings, now));
  const today = weekTotals.find((t) => t.date === view.today) ?? weekTotals[0];
  const wl = weekLine(weekTotals, view.today, settings.trackingSince);

  usePageTitle(today ? (titleOf(today) ?? "Now") : "Now");

  /* ── Outbox sync: on mount, when back online, and every 30 s ───────── */
  useEffect(() => {
    void drain(qc, userId);
  }, [qc, userId]);
  useEffect(() => {
    if (online) void drain(qc, userId);
  }, [online, qc, userId]);
  useEffect(() => {
    if (outbox.queue.length === 0) return;
    const timer = setInterval(() => void drain(qc, userId), 30_000);
    return () => clearInterval(timer);
  }, [outbox.queue.length, qc, userId]);
  useEffect(
    () =>
      setSyncHandlers({
        onApplied: (result: PunchResultDto) => {
          for (const n of result.notices) {
            if (n.kind === "review_closed") {
              const clock = formatClock(n.at, settings.timeZone, settings.display.clockFormat);
              showToast(
                `${weekdayName(n.date)} had no clock-out, so it ends at ${clock}, when its full hours were spent. Confirm or change it above.`,
                "circle-info",
              );
            }
          }
        },
        onRefused: (_punch, error) => showToast(error.message, "circle-info"),
      }),
    [settings.timeZone, settings.display.clockFormat],
  );

  /* ── A new work day at 04:00: fetch it ────────────────────────────── */
  const rolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (todayDto && now >= todayDto.window.end && rolledFor.current !== todayDto.date) {
      rolledFor.current = todayDto.date;
      void qc.invalidateQueries({ queryKey: ["now"] });
    }
  }, [now, todayDto, qc]);

  /* ── Sheets and dialogs ───────────────────────────────────────────── */
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const [editing, setEditing] = useState<(StretchEdit & { tagId?: string | null }) | null>(null);
  // Only the dialog that is showing may close itself (one may open the other).
  const closeEdit = (kind: StretchEdit["kind"]) => () =>
    setEditing((e) => (e?.kind === kind ? null : e));

  /* ── Live region: speak state changes only ────────────────────────── */
  const [announcement, setAnnouncement] = useState("");
  const lastState = useRef<string | null>(null);
  const heroState = today ? heroStateOf(today) : "away";
  const spokenState = today ? `${today.state}:${heroState}` : "";
  useEffect(() => {
    if (!today) return;
    if (lastState.current !== null && lastState.current !== spokenState) {
      setAnnouncement(announce(today, heroState));
    }
    lastState.current = spokenState;
  }, [spokenState, today, heroState]);

  const clockOf = (at: Instant) => formatClock(at, settings.timeZone, settings.display.clockFormat);

  /* ── Punching ─────────────────────────────────────────────────────── */
  const punch = (action: PunchAction, options: { at?: Instant; backdated?: boolean } = {}) => {
    if (!today || !todayDto) return;
    const clientId = crypto.randomUUID();
    const at = options.at ?? Date.now();
    const before = today;
    const lunchPaid = lunchAvailableOn(todayDto);
    const shortMs = before.remainingMs;
    // Done with time in hand but within five minutes of the end: no "Leaving early?",
    // the toast says how much was left instead.
    const afterHours =
      action === "done" &&
      isAfterHours(
        at,
        scheduledEndAt(
          settings.schedule,
          todayDto.date,
          todayDto.timeZone,
          Math.round(before.targetMs / MINUTE),
          settings.rolloverHour,
        ),
        before.targetMs,
        shortMs,
      );
    // The week's balance after today, gated like the hero's even time.
    const weekApplies = settings.display.showEvenTime && todayDto.date >= settings.trackingSince;
    const tail = afterHours
      ? shortDayMessage({
          date: todayDto.date,
          shortMs,
          targetMs: before.targetMs,
          weekAfterMs: weekApplies ? wl.priorBalanceMs - shortMs : null,
        })
      : undefined;
    addPunch(userId, { clientId, action, at, ...(options.backdated ? { backdated: true } : {}) });
    void drain(qc, userId);
    showUndoToast(
      punchToastText(action, clockOf(at), action === "lunch" && !lunchPaid, tail),
      PUNCH_ICONS[action],
      () => undoPunch(qc, clientId),
    );

    if (action === "step_out") {
      setSheet({
        key: clientId,
        kind: "absence",
        absenceId: pendingId(clientId),
        label: "Why did you step out?",
        open: true,
      });
    } else if (action === "done" && shortMs > 0 && settings.askReasonWhenEarly && !afterHours) {
      setSheet({
        key: clientId,
        kind: "shortfall",
        date: todayDto.date,
        doneClientId: clientId,
        label: "Leaving early?",
        open: true,
      });
    } else if ((action === "clock_in" || action === "back") && before.state === "done") {
      const lastEnd = before.lastOut;
      if (lastEnd !== null && at > lastEnd) {
        setSheet({
          key: clientId,
          kind: "absence",
          absenceId: `${pendingId(clientId)}:gap`,
          label: `Where were you from ${clockOf(lastEnd)}?`,
          open: true,
        });
      }
    }
  };

  /* ── Deep links: /now?do=clock_in (manifest shortcuts, notifications) ─ */
  const [params, setParams] = useSearchParams();
  const handledDo = useRef(false);
  const doParam = params.get("do");
  const punchRef = useRef(punch);
  punchRef.current = punch;
  useEffect(() => {
    if (doParam === null) {
      handledDo.current = false; // ready for the next deep link
      return;
    }
    if (handledDo.current || !today) return;
    handledDo.current = true;
    setParams(
      (p) => {
        p.delete("do");
        return p;
      },
      { replace: true },
    );
    if (!isNowAction(doParam)) return;
    const problem = deepLinkProblem(doParam, today);
    if (problem) {
      showToast(problem, "circle-info");
      return;
    }
    const action = punchForDeepLink(doParam, today);
    const atOnce = deepLinkRunsAtOnce({
      standalone: window.matchMedia("(display-mode: standalone)").matches,
      referrer: document.referrer,
      origin: window.location.origin,
    });
    if (atOnce) {
      punchRef.current(action);
      return;
    }
    // Opened from a link any site could make: punch only on a tap.
    showActionToast(deepLinkConfirmText(action), {
      duration: 15_000,
      icon: "circle-question",
      action: {
        label: "Yes",
        run: async () => {
          punchRef.current(action);
        },
      },
    });
  }, [doParam, today, setParams]);

  if (!today || !todayDto) return null;

  const finish = finishAt(today, now);
  const even = leaveEvenAt(today, wl.priorBalanceMs, now);
  const expectedStart =
    today.targetMs > 0
      ? expectedStartAt(settings.schedule, todayDto.date, todayDto.timeZone, settings.rolloverHour)
      : null;
  const openSeg = todayDto.segments.find((s) => s.end === null) ?? null;
  const openAbsence = todayDto.absences.find((a) => a.end === null) ?? null;
  // Edits go straight to the server, so queued punches have to land first.
  const editable = outbox.queue.length === 0;
  const lunchAvailable = view.lunch.applies && lunchAvailableOn(todayDto);
  const actions = actionsFor(today, lunchAvailable);
  const sheetTags = chipTags(tags, false, uses);

  return (
    <div className="sg-now wa-stack wa-gap-l">
      <h1 className="wa-visually-hidden">Now</h1>
      <ReviewBanner reviews={view.reviews} today={view.today} settings={settings} />

      <Hero
        totals={today}
        state={heroState}
        now={now}
        timeZone={todayDto.timeZone}
        settings={settings}
        tags={tags}
        week={wl}
        finishAt={finish}
        leaveEvenAt={even}
        expectedStart={expectedStart}
        openSegmentStart={openSeg?.start ?? null}
      />
      <WeekLineText week={wl} />

      <div className="sg-now-actions wa-stack wa-gap-s">
        {actions.primary === "clock_in" ? (
          <>
            <wa-button
              variant="brand"
              size="xl"
              className="sg-now-primary"
              onClick={() => punch("clock_in")}
            >
              <wa-icon slot="start" name="play"></wa-icon>
              Clock in
            </wa-button>
            <wa-button
              appearance="plain"
              variant="neutral"
              size="s"
              onClick={() => setEarlierOpen(true)}
            >
              <wa-icon slot="start" name="clock-rotate-left"></wa-icon>
              Started earlier
            </wa-button>
          </>
        ) : null}
        {actions.primary === "back" ? (
          <wa-button
            variant="brand"
            size="l"
            className="sg-now-primary"
            onClick={() => punch("back")}
          >
            <wa-icon slot="start" name="play"></wa-icon>
            Back to work
          </wa-button>
        ) : null}
        {actions.stepOut ? (
          <div className="sg-now-row wa-gap-s">
            {actions.lunch ? (
              <wa-button
                appearance="outlined"
                variant="neutral"
                size="l"
                onClick={() => punch("lunch")}
              >
                <wa-icon slot="start" name="utensils"></wa-icon>
                Lunch
              </wa-button>
            ) : null}
            <wa-button
              appearance="outlined"
              variant="neutral"
              size="l"
              onClick={() => punch("step_out")}
            >
              <wa-icon slot="start" name="door-open"></wa-icon>
              Step out
            </wa-button>
            <wa-button appearance="filled" variant="neutral" size="l" onClick={() => punch("done")}>
              <wa-icon slot="start" name="flag-checkered"></wa-icon>
              Done for today
            </wa-button>
          </div>
        ) : null}
        {actions.stepOut ? (
          <wa-button
            appearance="plain"
            variant="neutral"
            size="s"
            disabled={!editable}
            onClick={() =>
              setEditing({
                kind: "absence",
                row: null,
                focus: "start",
                tagId: lunchAvailable ? view.lunch.tagId : null,
              })
            }
          >
            <wa-icon slot="start" name="clock-rotate-left"></wa-icon>
            {lunchAvailable ? "Lunch or break started earlier" : "Break started earlier"}
          </wa-button>
        ) : null}
        {actions.primary === "back" && openAbsence ? (
          <wa-button
            appearance="plain"
            variant="neutral"
            size="s"
            disabled={!editable}
            onClick={() => setEditing({ kind: "absence", row: openAbsence, focus: "end" })}
          >
            <wa-icon slot="start" name="clock-rotate-left"></wa-icon>
            Came back earlier
          </wa-button>
        ) : null}
        {actions.quietBack ? (
          <wa-button appearance="outlined" variant="neutral" onClick={() => punch("clock_in")}>
            <wa-icon slot="start" name="play"></wa-icon>
            Back to work
          </wa-button>
        ) : null}
      </div>

      {today.state === "away" || today.state === "lunch" ? (
        <AbsenceEditor day={todayDto} tags={sheetTags} lunch={today.state === "lunch"} />
      ) : null}

      <Timeline day={todayDto} now={now} tags={tags} settings={settings} />

      <section className="wa-stack wa-gap-s" aria-labelledby="sg-now-schedule">
        <h2 id="sg-now-schedule" className="wa-heading-s">
          Today's schedule
        </h2>
        <StretchList
          day={todayDto}
          now={now}
          tags={tags}
          clock={settings.display.clockFormat}
          editable={editable}
          onEdit={setEditing}
        />
      </section>

      {outbox.queue.length > 0 ? (
        <p className="sg-now-sync wa-caption-m sg-quiet" role="status">
          <wa-icon name="cloud-arrow-up"></wa-icon>{" "}
          {outbox.offline || !online
            ? `Offline. ${outbox.queue.length === 1 ? "1 punch" : `${outbox.queue.length} punches`} will sync when you're back.`
            : "Saving…"}
        </p>
      ) : null}

      <p className="wa-visually-hidden" aria-live="polite">
        {announcement}
      </p>

      {sheet ? (
        <TagSheet
          key={sheet.key}
          open={sheet.open}
          label={sheet.label}
          tags={sheetTags}
          chipsLabel="Reason"
          initial={{ tagId: null, note: "" }}
          onClose={() => setSheet((s) => (s ? { ...s, open: false } : s))}
          onSave={(value) => saveSheet(sheet, value)}
        />
      ) : null}

      <SegmentDialog
        open={editing?.kind === "segment"}
        day={todayDto}
        segment={editing?.kind === "segment" ? editing.row : null}
        tags={tags}
        rolloverHour={settings.rolloverHour}
        clock={settings.display.clockFormat}
        focus={editing?.focus ?? "start"}
        onClose={closeEdit("segment")}
        onFinishBreak={(row) => setEditing({ kind: "absence", row, focus: "end" })}
      />
      <AbsenceDialog
        open={editing?.kind === "absence"}
        day={todayDto}
        absence={editing?.kind === "absence" ? editing.row : null}
        tags={tags}
        rolloverHour={settings.rolloverHour}
        clock={settings.display.clockFormat}
        focus={editing?.focus ?? "start"}
        initialTagId={editing?.tagId ?? null}
        onClose={closeEdit("absence")}
      />

      <StartedEarlierDialog
        open={earlierOpen}
        onClose={() => setEarlierOpen(false)}
        onPick={(at) => {
          setEarlierOpen(false);
          punch("clock_in", { at, backdated: true });
        }}
        now={now}
        date={todayDto.date}
        timeZone={todayDto.timeZone}
        settings={settings}
        expectedStart={expectedStart}
        notBefore={today.lastOut}
      />
    </div>
  );

  function saveSheet(s: Sheet, value: TagNoteValue): Promise<void> {
    const input = { tagId: value.tagId, note: value.note.trim() || null };
    if (s.kind === "absence") return saveAbsenceNote(qc, s.absenceId, input);
    return saveShortfall(qc, s.date, input, s.doneClientId);
  }
}

function announce(t: DayTotals, hero: string): string {
  if (hero === "over" && t.state === "working") return "Full day spent. Extra time started.";
  if (hero === "final") return "Last 30 minutes in hand.";
  switch (t.state) {
    case "working":
      return "Clocked in.";
    case "lunch":
      return "At lunch.";
    case "away":
      return "Stepped out.";
    case "done":
      return "Wrapped for today.";
    default:
      return "";
  }
}

/**
 * The open absence's tag chips and note under "Back to work", still
 * editable. Chips save on tap; the note saves when it changes.
 */
function AbsenceEditor({
  day,
  tags,
  lunch,
}: {
  day: WorkDayDto;
  tags: readonly TagDto[];
  lunch: boolean;
}) {
  const qc = useQueryClient();
  const open = day.absences.find((a) => a.end === null);
  const [value, setValue] = useState<TagNoteValue>({
    tagId: open?.tagId ?? null,
    note: open?.note ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const openId = open?.id ?? null;
  const lastId = useRef(openId);
  useEffect(() => {
    // A new absence (or the server's id for a pending one) starts from its own values.
    if (lastId.current === openId) return;
    lastId.current = openId;
    setValue({ tagId: open?.tagId ?? null, note: open?.note ?? "" });
  }, [openId, open?.tagId, open?.note]);
  if (!open) return null;

  const save = (next: TagNoteValue, changed: "tag" | "note") => {
    setError(null);
    const input = changed === "tag" ? { tagId: next.tagId } : { note: next.note.trim() || null };
    saveAbsenceNote(qc, open.id, input).catch((e: unknown) => setError(errorMessage(e)));
  };

  return (
    <section className="sg-now-absence wa-stack wa-gap-s" aria-label="This break">
      {lunch ? (
        <wa-input
          label="Note"
          size="s"
          maxlength={280}
          value={value.note}
          onInput={(e) =>
            setValue({ ...value, note: String((e.target as HTMLInputElement).value ?? "") })
          }
          onChange={() => save(value, "note")}
        ></wa-input>
      ) : (
        <TagNoteFields
          tags={tags}
          value={value}
          chipsLabel="Why are you out?"
          onChange={(next) => {
            const tagChanged = next.tagId !== value.tagId;
            setValue(next);
            if (tagChanged) save(next, "tag");
          }}
        />
      )}
      {!lunch ? (
        <wa-button
          size="s"
          appearance="plain"
          variant="neutral"
          className="sg-now-save-note"
          onClick={() => save(value, "note")}
        >
          Save note
        </wa-button>
      ) : null}
      {error ? (
        <p className="wa-caption-m sg-now-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
