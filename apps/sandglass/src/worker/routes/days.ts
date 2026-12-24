/**
 * Work days: read, edit, hand-add, overrides. OWNED BY THE
 * `timesheet_history` SLICE. The foundation implemented the two reads
 * (GET / and GET /:date); their contract (WorkDayDto) is kept because Now
 * and Stats rely on it.
 *
 * Mounted at /api/days in app.ts. Every write answers with the day's fresh
 * WorkDayDto. Rules (concept §2 "Edits and corrections"):
 * - overlaps, end-before-start and future times are refused (checkInterval);
 *   a stretch belongs to the work day its start falls in and ends by the
 *   day's rollover;
 * - work that touches a break moves with it when the break's times change,
 *   and a break never clocked back in from can be finished in one write
 *   (`workedUntil`);
 * - hand-added rows are `source: "manual"`; edited times set `edited` and
 *   keep the first original values; tag and note changes are not edits of
 *   the record;
 * - a day in a pay period marked as submitted answers 409 period_submitted
 *   unless the request says `?confirmSubmitted=1`.
 */

import { badRequest, HttpError } from "@workspace/accounts/app";
import { diffDays, type LocalDate } from "@workspace/dates";
import { and, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { WorkDayDto } from "../../shared/api";
import { CONFIRM_SUBMITTED_PARAM, PERIOD_SUBMITTED } from "../../shared/api/timesheet";
import {
  type AbsenceKind,
  availableAllowance,
  checkInterval,
  type DayOverride,
  defaultOverride,
  findOverlap,
  INTERVAL_PROBLEM_MESSAGES,
  type Instant,
  payPeriodContaining,
  scheduledTargetMinutes,
  type TimeInterval,
  workDateOf,
  workDayWindow,
} from "../../shared/domain";
import { entityId, localDate } from "../../shared/schemas/common";
import {
  addAbsenceSchema,
  addSegmentSchema,
  editAbsenceSchema,
  editSegmentSchema,
  setOverrideSchema,
} from "../../shared/schemas/timesheet";
import { type UserContext, userContext } from "../context";
import {
  type DayRecord,
  ensureWorkDay,
  loadDay,
  loadDays,
  MAX_RANGE_DAYS,
  toWorkDayDto,
} from "../days";
import { absences, dayOverrides, payPeriodSubmissions, segments, tags } from "../db/schema";
import type { AppEnv } from "../env";
import { newId } from "../lib/ids";
import { parseBody, parseValue } from "../lib/validation";
import { requireUser } from "../middleware";
import { payPeriodOf } from "../settings";

const rangeQuery = z.object({ from: localDate, to: localDate });

type Ctx = Context<AppEnv>;

/* ── Helpers ──────────────────────────────────────────────────────────── */

async function respondDay(c: Ctx, user: UserContext, date: LocalDate) {
  const record = await loadDay(c.var.db, user.ctx, date);
  return c.json<WorkDayDto>(toWorkDayDto(record, user.ctx, Date.now()));
}

/** Refuses a write to a submitted pay period unless the client confirmed it. */
async function guardSubmitted(c: Ctx, user: UserContext, date: LocalDate): Promise<void> {
  if (c.req.query(CONFIRM_SUBMITTED_PARAM) === "1") return;
  const period = payPeriodContaining(date, payPeriodOf(user.row));
  const submission = await c.var.db
    .select()
    .from(payPeriodSubmissions)
    .where(
      and(
        eq(payPeriodSubmissions.userId, c.var.user.id),
        eq(payPeriodSubmissions.periodStart, period.start),
      ),
    )
    .get();
  if (submission) {
    throw new HttpError(
      409,
      PERIOD_SUBMITTED,
      "This day is in a pay period you marked as submitted. Change it anyway?",
    );
  }
}

/** Every segment and absence of the day, as intervals. */
function intervalsOf(record: DayRecord): TimeInterval[] {
  return [
    ...record.segments.map((s) => ({ id: s.id, start: s.startAt, end: s.endAt })),
    ...record.absences.map((a) => ({ id: a.id, start: a.startAt, end: a.endAt })),
  ];
}

/**
 * Throws a 400 when `candidate` can't be part of `record`'s day: outside
 * the day's window, in the future, ending before it starts, or overlapping
 * another stretch.
 */
function assertInterval(
  record: DayRecord,
  candidate: TimeInterval,
  user: UserContext,
  now: Instant,
  others: readonly TimeInterval[] = intervalsOf(record),
): void {
  const window = workDayWindow(record.date, record.day.timeZone, user.ctx.rolloverHour);
  if (candidate.start < window.start || candidate.start >= window.end) {
    throw badRequest("That start time isn't on this day.", { start: "Not on this day" });
  }
  const problem = checkInterval(candidate, others, now);
  if (problem) {
    // An open break runs until now, so it blocks everything after it.
    const blocker = problem === "overlap" ? findOverlap(candidate, others, now) : null;
    if (blocker?.end === null && record.absences.some((a) => a.id === blocker.id)) {
      throw badRequest("That runs into time away that was never ended. Give it an end first.", {
        start: problem,
      });
    }
    const field = problem === "overlap" ? "start" : "end";
    throw badRequest(INTERVAL_PROBLEM_MESSAGES[problem], { [field]: problem });
  }
  if (candidate.end !== null && candidate.end > window.end) {
    throw badRequest("A stretch has to end before the day rolls over.", {
      end: "After the rollover",
    });
  }
}

async function assertOwnTag(c: Ctx, tagId: string | null | undefined): Promise<void> {
  if (!tagId) return;
  const tag = await c.var.db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.id, tagId), eq(tags.userId, c.var.user.id)))
    .get();
  if (!tag) throw badRequest("No such tag", { tagId: "No such tag" });
}

const notFound = (what: string) => new HttpError(404, "not_found", `No such ${what} on this day`);

/**
 * First known values: a hand-entered row has no original. Others keep any
 * original already recorded and fill in the missing ones from the current
 * times, so late or review-closed punches (edited, but with no originals
 * yet) keep their punched times through the first hand edit.
 */
function originals(row: {
  source: string;
  startAt: Instant;
  endAt: Instant | null;
  originalStartAt: Instant | null;
  originalEndAt: Instant | null;
}) {
  if (row.source === "manual") {
    return { originalStartAt: row.originalStartAt, originalEndAt: row.originalEndAt };
  }
  return {
    originalStartAt: row.originalStartAt ?? row.startAt,
    originalEndAt: row.originalEndAt ?? row.endAt,
  };
}

const emptyToNull = (s: string | null | undefined) =>
  s === undefined ? undefined : s === null || s === "" ? null : s;

/* ── Routes ───────────────────────────────────────────────────────────── */

export const dayRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // Every date in [from, to] inclusive, oldest first.
  .get("/", async (c) => {
    const { from, to } = parseValue(rangeQuery, c.req.query());
    if (to < from) throw badRequest("`to` is before `from`");
    if (diffDays(from, to) >= MAX_RANGE_DAYS) {
      throw badRequest(`At most ${MAX_RANGE_DAYS} days at a time`);
    }
    const { ctx } = await userContext(c);
    const now = Date.now();
    const records = await loadDays(c.var.db, ctx, from, to);
    return c.json<WorkDayDto[]>(records.map((r) => toWorkDayDto(r, ctx, now)));
  })

  .get("/:date", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const { ctx } = await userContext(c);
    const record = await loadDay(c.var.db, ctx, date);
    return c.json<WorkDayDto>(toWorkDayDto(record, ctx, Date.now()));
  })

  // Add a missed day by hand (its target and allowances are snapshotted now).
  .post("/:date", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const user = await userContext(c);
    const today = workDateOf(Date.now(), user.ctx.timeZone, user.ctx.rolloverHour);
    if (date > today) throw badRequest("That day hasn't happened yet.");
    await guardSubmitted(c, user, date);
    await ensureWorkDay(c.var.db, user.ctx, date, user.ctx.timeZone, { manual: true });
    return respondDay(c, user, date);
  })

  /* Segments */

  .post("/:date/segments", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const body = await parseBody(c, addSegmentSchema);
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    const now = Date.now();
    const record = await loadDay(c.var.db, user.ctx, date);
    assertInterval(record, { id: "", start: body.start, end: body.end }, user, now);
    const day = await ensureWorkDay(c.var.db, user.ctx, date, user.ctx.timeZone, {
      manual: true,
    });
    await c.var.db.insert(segments).values({
      id: newId(),
      userId: c.var.user.id,
      workDayId: day.id,
      startAt: body.start,
      endAt: body.end,
      startZone: day.timeZone,
      endZone: day.timeZone,
      source: "manual",
      edited: true,
      originalStartAt: null,
      originalEndAt: null,
      createdAt: now,
      updatedAt: now,
    });
    return respondDay(c, user, date);
  })

  .patch("/:date/segments/:id", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const id = parseValue(entityId, c.req.param("id"));
    const body = await parseBody(c, editSegmentSchema);
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    const now = Date.now();
    const record = await loadDay(c.var.db, user.ctx, date);
    const row = record.segments.find((s) => s.id === id);
    if (!row) throw notFound("stretch of work");
    const start = body.start ?? row.startAt;
    const end = body.end ?? row.endAt;
    if (start === row.startAt && end === row.endAt) {
      // Saving a forgotten clock-out's automatic end unchanged confirms it.
      if (row.needsReview) {
        await c.var.db
          .update(segments)
          .set({ needsReview: false, updatedAt: now })
          .where(and(eq(segments.id, id), eq(segments.userId, c.var.user.id)));
      }
      return respondDay(c, user, date);
    }
    assertInterval(record, { id, start, end }, user, now);
    await c.var.db
      .update(segments)
      .set({
        startAt: start,
        endAt: end,
        endZone: end === null ? null : (row.endZone ?? record.day.timeZone),
        source: row.source === "manual" ? "manual" : "edit",
        edited: true,
        needsReview: false,
        ...originals(row),
        updatedAt: now,
      })
      .where(and(eq(segments.id, id), eq(segments.userId, c.var.user.id)));
    return respondDay(c, user, date);
  })

  .delete("/:date/segments/:id", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const id = parseValue(entityId, c.req.param("id"));
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    const record = await loadDay(c.var.db, user.ctx, date);
    if (!record.segments.some((s) => s.id === id)) throw notFound("stretch of work");
    await c.var.db
      .delete(segments)
      .where(and(eq(segments.id, id), eq(segments.userId, c.var.user.id)));
    return respondDay(c, user, date);
  })

  /* Absences */

  .post("/:date/absences", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const body = await parseBody(c, addAbsenceSchema);
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    await assertOwnTag(c, body.tagId);
    const now = Date.now();
    const record = await loadDay(c.var.db, user.ctx, date);
    assertInterval(record, { id: "", start: body.start, end: body.end }, user, now);
    // Tagged with an allowance's tag (Lunch) and a use left: it draws on it,
    // as if the button had been pressed.
    const tagId = body.tagId ?? null;
    const rule = tagId ? record.day.allowances.find((a) => a.tagId === tagId) : undefined;
    const allowance = rule ? availableAllowance(record.day, rule.id) : null;
    const kind: AbsenceKind = allowance?.rule.builtin === "lunch" ? "lunch" : "away";
    const day = await ensureWorkDay(c.var.db, user.ctx, date, user.ctx.timeZone, {
      manual: true,
    });
    await c.var.db.insert(absences).values({
      id: newId(),
      userId: c.var.user.id,
      workDayId: day.id,
      kind,
      startAt: body.start,
      endAt: body.end,
      tagId,
      note: emptyToNull(body.note) ?? null,
      allowanceId: allowance?.rule.id ?? null,
      source: "manual",
      edited: true,
      originalStartAt: null,
      originalEndAt: null,
      createdAt: now,
      updatedAt: now,
    });
    return respondDay(c, user, date);
  })

  .patch("/:date/absences/:id", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const id = parseValue(entityId, c.req.param("id"));
    const body = await parseBody(c, editAbsenceSchema);
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    await assertOwnTag(c, body.tagId);
    const now = Date.now();
    const record = await loadDay(c.var.db, user.ctx, date);
    const row = record.absences.find((a) => a.id === id);
    if (!row) throw notFound("time away");
    const start = body.start ?? row.startAt;
    const end = body.end ?? row.endAt;
    const timesChanged = start !== row.startAt || end !== row.endAt;
    // Work that touches the break moves with it, so changing a lunch is one
    // edit rather than three that each collide with the next.
    const moved = timesChanged
      ? record.segments.flatMap((s) => {
          const next = {
            row: s,
            start: row.endAt !== null && s.startAt === row.endAt && end !== null ? end : s.startAt,
            end: s.endAt === row.startAt ? start : s.endAt,
          };
          return next.start === s.startAt && next.end === s.endAt ? [] : [next];
        })
      : [];
    const added =
      body.workedUntil !== undefined && end !== null
        ? { id: newId(), start: end, end: body.workedUntil }
        : null;
    if (added && row.endAt !== null) {
      throw badRequest("That time away already has an end. Add the work after it instead.");
    }
    if (timesChanged) {
      const changed: TimeInterval[] = [
        { id, start, end },
        ...moved.map((m) => ({ id: m.row.id, start: m.start, end: m.end })),
        ...(added ? [added] : []),
      ];
      const after = [
        ...intervalsOf(record).filter((i) => !changed.some((x) => x.id === i.id)),
        ...changed,
      ];
      // The break itself first: its own problems explain the rest.
      assertInterval(record, { id, start, end }, user, now, []);
      if (moved.some((m) => m.end !== null && m.end <= m.start)) {
        throw badRequest(
          "That would cover all of the work next to it. Change or delete that work first.",
          { start: "overlap" },
        );
      }
      for (const interval of changed) assertInterval(record, interval, user, now, after);
    }
    const note = emptyToNull(body.note);
    const updateAbsence = c.var.db
      .update(absences)
      .set({
        ...(body.tagId !== undefined ? { tagId: body.tagId } : {}),
        ...(note !== undefined ? { note } : {}),
        ...(timesChanged
          ? {
              startAt: start,
              endAt: end,
              source: row.source === "manual" ? ("manual" as const) : ("edit" as const),
              edited: true,
              ...originals(row),
            }
          : {}),
        updatedAt: now,
      })
      .where(and(eq(absences.id, id), eq(absences.userId, c.var.user.id)));
    const moveWork = moved.map((m) =>
      c.var.db
        .update(segments)
        .set({
          startAt: m.start,
          endAt: m.end,
          source: m.row.source === "manual" ? "manual" : "edit",
          edited: true,
          ...originals(m.row),
          updatedAt: now,
        })
        .where(and(eq(segments.id, m.row.id), eq(segments.userId, c.var.user.id))),
    );
    const addWork = added
      ? [
          c.var.db.insert(segments).values({
            id: added.id,
            userId: c.var.user.id,
            workDayId: row.workDayId,
            startAt: added.start,
            endAt: added.end,
            startZone: record.day.timeZone,
            endZone: record.day.timeZone,
            source: "manual",
            edited: true,
            originalStartAt: null,
            originalEndAt: null,
            createdAt: now,
            updatedAt: now,
          }),
        ]
      : [];
    // One transaction: the break and the work around it change together.
    await c.var.db.batch([updateAbsence, ...moveWork, ...addWork]);
    return respondDay(c, user, date);
  })

  .delete("/:date/absences/:id", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const id = parseValue(entityId, c.req.param("id"));
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    const record = await loadDay(c.var.db, user.ctx, date);
    if (!record.absences.some((a) => a.id === id)) throw notFound("time away");
    await c.var.db
      .delete(absences)
      .where(and(eq(absences.id, id), eq(absences.userId, c.var.user.id)));
    return respondDay(c, user, date);
  })

  /* Day type (override): may exist without a work day, e.g. PTO booked ahead. */

  .put("/:date/override", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const body = await parseBody(c, setOverrideSchema);
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    const record = await loadDay(c.var.db, user.ctx, date);
    const scheduled = record.row?.targetMinutes ?? scheduledTargetMinutes(user.ctx.schedule, date);
    const base = defaultOverride(body.type, scheduled);
    const override: DayOverride = {
      type: body.type,
      targetMinutes:
        body.type === "holiday"
          ? 0
          : body.targetMinutes !== undefined
            ? body.targetMinutes
            : base.targetMinutes,
      creditedMinutes: body.creditedMinutes ?? base.creditedMinutes,
      note: emptyToNull(body.note) ?? null,
    };
    if (override.type === "custom" && override.targetMinutes === null) {
      throw badRequest("A custom target needs a number of hours.", { targetMinutes: "Required" });
    }
    const now = Date.now();
    await c.var.db
      .insert(dayOverrides)
      .values({
        id: newId(),
        userId: c.var.user.id,
        date,
        ...override,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [dayOverrides.userId, dayOverrides.date],
        set: { ...override, updatedAt: now },
      });
    return respondDay(c, user, date);
  })

  .delete("/:date/override", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    await c.var.db
      .delete(dayOverrides)
      .where(and(eq(dayOverrides.userId, c.var.user.id), eq(dayOverrides.date, date)));
    return respondDay(c, user, date);
  });
