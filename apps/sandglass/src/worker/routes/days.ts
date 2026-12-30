/**
 * Work days: read, edit, hand-add, overrides. OWNED BY THE
 * `timesheet_history` SLICE. The foundation implemented the two reads
 * (GET / and GET /:date); their contract (WorkDayDto) is kept because Now
 * and Stats rely on it.
 *
 * Mounted at /api/days in app.ts. Every write answers with the day's fresh
 * WorkDayDto. Rules (concept §2 "Edits and corrections"):
 * - end-before-start and future times are refused; a stretch belongs to the
 *   work day its start falls in and ends by the day's rollover;
 * - a new or changed stretch replaces what it overlaps: the rest of the day is
 *   shortened, split or removed around it, in the same transaction
 *   (shared/domain/edit.ts, which the edit dialogs preview);
 * - work that touches a break moves with it when the break's times change,
 *   and joins up when the break is deleted;
 * - a break never clocked back in from can be finished in one write, with the
 *   work after it (`workedUntil`) or still working (`backToWork`);
 * - time away may be added without an end while the day is running: you are
 *   still away;
 * - hand-added rows are `source: "manual"`; edited times set `edited` and
 *   keep the first original values; tag and note changes are not edits of
 *   the record;
 * - a day in a pay period marked as submitted answers 409 period_submitted
 *   unless the request says `?confirmSubmitted=1`.
 */

import { badRequest, conflict, HttpError } from "@workspace/accounts/app";
import { diffDays, type LocalDate } from "@workspace/dates";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { WorkDayDto } from "../../shared/api";
import { CONFIRM_SUBMITTED_PARAM, PERIOD_SUBMITTED } from "../../shared/api/timesheet";
import {
  type AbsenceKind,
  availableAllowance,
  type DayOverride,
  defaultOverride,
  type EditPlan,
  findOverlap,
  INTERVAL_PROBLEM_MESSAGES,
  type Instant,
  intervalProblem,
  payPeriodContaining,
  planEdit,
  planRemoval,
  type Stretch,
  scheduledTargetMinutes,
  type TimeInterval,
  workDateOf,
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
  windowOf,
} from "../days";
import {
  absences,
  dayOverrides,
  payPeriodSubmissions,
  segments,
  tags,
  workDays,
} from "../db/schema";
import type { AppEnv } from "../env";
import { isUniqueViolation } from "../lib/db-errors";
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

/** Every segment and absence of the day, as the domain's edit plans take them. */
function stretchesOf(record: DayRecord): Stretch[] {
  return [
    ...record.segments.map((s) => ({
      id: s.id,
      kind: "work" as const,
      start: s.startAt,
      end: s.endAt,
    })),
    ...record.absences.map((a) => ({
      id: a.id,
      kind: "away" as const,
      start: a.startAt,
      end: a.endAt,
    })),
  ];
}

const isRolledOver = (record: DayRecord, user: UserContext, now: Instant) =>
  now >= windowOf(record, user.ctx).end;

/**
 * Throws a 400 when these times can't be part of `record`'s day: outside the
 * day's window, in the future, or ending before they start.
 */
function assertTimes(
  record: DayRecord,
  times: Pick<TimeInterval, "start" | "end">,
  user: UserContext,
  now: Instant,
): void {
  const window = windowOf(record, user.ctx);
  if (times.start < window.start || times.start >= window.end) {
    throw badRequest("That start time isn't on this day.", { start: "Not on this day" });
  }
  const problem = intervalProblem(times, now);
  if (problem) throw badRequest(INTERVAL_PROBLEM_MESSAGES[problem], { end: problem });
  if (times.end !== null && times.end > window.end) {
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

type Op = BatchItem<"sqlite">;

/** Runs the writes as one transaction: an edit and the stretches around it change together. */
async function runEdit(c: Ctx, ops: Op[]): Promise<void> {
  const [first, ...rest] = ops;
  if (!first) return;
  try {
    await c.var.db.batch([first, ...rest]);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    throw conflict("Something else is still running. Reload and try again.");
  }
}

/**
 * The writes that carry out a plan. Deletes come first, then changes, then new
 * rows, so the one open segment (and absence) a user may have is closed
 * before another opens.
 */
function planOps(c: Ctx, record: DayRecord, plan: EditPlan, now: Instant): Op[] {
  const db = c.var.db;
  const userId = c.var.user.id;
  const deletes: Op[] = [];
  const updates: Op[] = [];
  const inserts: Op[] = [];
  const zone = record.day.timeZone;
  const sourceOf = (row: { source: string }) => (row.source === "manual" ? "manual" : "edit");

  for (const { id } of plan.removed) {
    const table = record.segments.some((s) => s.id === id) ? segments : absences;
    deletes.push(db.delete(table).where(and(eq(table.id, id), eq(table.userId, userId))));
  }
  for (const { id, start, end } of plan.updated) {
    const seg = record.segments.find((s) => s.id === id);
    const abs = record.absences.find((a) => a.id === id);
    if (seg) {
      updates.push(
        db
          .update(segments)
          .set({
            startAt: start,
            endAt: end,
            endZone: end === null ? null : (seg.endZone ?? zone),
            source: sourceOf(seg),
            edited: true,
            // An automatic end still wants confirming unless this edit replaced it.
            needsReview: seg.needsReview && end === seg.endAt,
            ...originals(seg),
            updatedAt: now,
          })
          .where(and(eq(segments.id, id), eq(segments.userId, userId))),
      );
    } else if (abs) {
      updates.push(
        db
          .update(absences)
          .set({
            startAt: start,
            endAt: end,
            source: sourceOf(abs),
            edited: true,
            ...originals(abs),
            updatedAt: now,
          })
          .where(and(eq(absences.id, id), eq(absences.userId, userId))),
      );
    }
  }
  for (const { from, start, end } of plan.added) {
    const seg = record.segments.find((s) => s.id === from);
    const abs = record.absences.find((a) => a.id === from);
    if (seg) {
      inserts.push(
        db.insert(segments).values({
          ...seg,
          id: newId(),
          startAt: start,
          endAt: end,
          startZone: zone,
          source: sourceOf(seg),
          edited: true,
          ...originals(seg),
          createdAt: now,
          updatedAt: now,
        }),
      );
    } else if (abs) {
      inserts.push(
        db.insert(absences).values({
          ...abs,
          id: newId(),
          startAt: start,
          endAt: end,
          // One use of an allowance is one continuous absence: the first part keeps it.
          allowanceId: null,
          source: sourceOf(abs),
          edited: true,
          ...originals(abs),
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
  }
  return [...deletes, ...updates, ...inserts];
}

/** A stretch of work entered by hand. */
function insertWork(
  c: Ctx,
  workDayId: string,
  zone: string,
  start: Instant,
  end: Instant | null,
  now: Instant,
): Op {
  return c.var.db.insert(segments).values({
    id: newId(),
    userId: c.var.user.id,
    workDayId,
    startAt: start,
    endAt: end,
    startZone: zone,
    endZone: end === null ? null : zone,
    source: "manual",
    edited: true,
    originalStartAt: null,
    originalEndAt: null,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * Frees the one open absence a user may have when it was left on an earlier
 * day: that day ended at the step-out and its tag explains the shortfall, as
 * the next Lunch or Step out would record it (routes/now.ts).
 */
async function dropStaleAbsence(c: Ctx, date: LocalDate, now: Instant): Promise<Op[]> {
  const db = c.var.db;
  const userId = c.var.user.id;
  const open = await db
    .select({ abs: absences, day: workDays })
    .from(absences)
    .innerJoin(workDays, eq(absences.workDayId, workDays.id))
    .where(and(eq(absences.userId, userId), isNull(absences.endAt), ne(workDays.date, date)))
    .get();
  if (!open) return [];
  return [
    db.delete(absences).where(and(eq(absences.id, open.abs.id), eq(absences.userId, userId))),
    db
      .update(workDays)
      .set({
        shortfallTagId: open.day.shortfallTagId ?? open.abs.tagId,
        shortfallNote: open.day.shortfallNote ?? open.abs.note,
        updatedAt: now,
      })
      .where(and(eq(workDays.id, open.day.id), eq(workDays.userId, userId))),
  ];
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
    assertTimes(record, body, user, now);
    const plan = planEdit(
      stretchesOf(record),
      { id: "", kind: "work", start: body.start, end: body.end },
      { rolledOver: isRolledOver(record, user, now) },
    );
    const day = await ensureWorkDay(c.var.db, user.ctx, date, user.ctx.timeZone, {
      manual: true,
    });
    await runEdit(c, [
      ...planOps(c, record, plan, now),
      insertWork(c, day.id, day.timeZone, body.start, body.end, now),
    ]);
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
    assertTimes(record, { start, end }, user, now);
    const claim: Stretch = { id, kind: "work", start, end };
    const plan = planEdit(stretchesOf(record), claim, {
      rolledOver: isRolledOver(record, user, now),
    });
    await runEdit(c, [
      ...planOps(c, record, plan, now),
      c.var.db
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
        .where(and(eq(segments.id, id), eq(segments.userId, c.var.user.id))),
    ]);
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
    assertTimes(record, body, user, now);
    const rolledOver = isRolledOver(record, user, now);
    const rows = stretchesOf(record);
    if (body.end === null && (rolledOver || !rows.some((r) => r.end === null))) {
      throw badRequest("Enter when it ended too: you're not clocked in.", { end: "Required" });
    }
    const plan = planEdit(
      rows,
      { id: "", kind: "away", start: body.start, end: body.end },
      { rolledOver },
    );
    // Tagged with an allowance's tag (Lunch) and a use left: it draws on it,
    // as if the button had been pressed. Time away it replaces frees its use.
    const kept = record.day.absences.filter((a) => !plan.removed.some((r) => r.id === a.id));
    const tagId = body.tagId ?? null;
    const rule = tagId ? record.day.allowances.find((a) => a.tagId === tagId) : undefined;
    const allowance = rule ? availableAllowance({ ...record.day, absences: kept }, rule.id) : null;
    const kind: AbsenceKind = allowance?.rule.builtin === "lunch" ? "lunch" : "away";
    const day = await ensureWorkDay(c.var.db, user.ctx, date, user.ctx.timeZone, {
      manual: true,
    });
    await runEdit(c, [
      ...(body.end === null ? await dropStaleAbsence(c, date, now) : []),
      ...planOps(c, record, plan, now),
      c.var.db.insert(absences).values({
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
      }),
    ]);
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
    const rolledOver = isRolledOver(record, user, now);
    const finishes = body.workedUntil !== undefined || body.backToWork === true;
    if (finishes && row.endAt !== null) {
      throw badRequest("That time away already has an end. Add the work after it instead.");
    }
    if (body.backToWork && rolledOver) {
      throw badRequest("That day is over. Say when you left too.", { workedUntil: "Required" });
    }
    const claim: Stretch = { id, kind: "away", start, end };
    if (timesChanged) assertTimes(record, claim, user, now);
    const plan = timesChanged ? planEdit(stretchesOf(record), claim, { rolledOver }) : null;
    // The work after a break that is being finished.
    const after =
      finishes && end !== null
        ? { id: "", kind: "work" as const, start: end, end: body.workedUntil ?? null }
        : null;
    if (after) {
      assertTimes(record, after, user, now);
      const later = stretchesOf(record).filter((r) => r.id !== id);
      if (findOverlap(after, later, now)) {
        throw badRequest(INTERVAL_PROBLEM_MESSAGES.overlap, { workedUntil: "overlap" });
      }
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
    await runEdit(c, [
      ...(plan ? planOps(c, record, plan, now) : []),
      updateAbsence,
      ...(after
        ? [insertWork(c, row.workDayId, record.day.timeZone, after.start, after.end, now)]
        : []),
    ]);
    return respondDay(c, user, date);
  })

  .delete("/:date/absences/:id", async (c) => {
    const date = parseValue(localDate, c.req.param("date"));
    const id = parseValue(entityId, c.req.param("id"));
    const user = await userContext(c);
    await guardSubmitted(c, user, date);
    const record = await loadDay(c.var.db, user.ctx, date);
    if (!record.absences.some((a) => a.id === id)) throw notFound("time away");
    const now = Date.now();
    const plan = planRemoval(stretchesOf(record), id, {
      rolledOver: isRolledOver(record, user, now),
    });
    await runEdit(c, [
      c.var.db.delete(absences).where(and(eq(absences.id, id), eq(absences.userId, c.var.user.id))),
      ...planOps(c, record, plan, now),
    ]);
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
