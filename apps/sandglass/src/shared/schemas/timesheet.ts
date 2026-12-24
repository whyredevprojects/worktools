/**
 * Request schemas for day editing, overrides and the timesheet.
 */

import { z } from "zod";
import { dayMinutes, entityId, instant, note, overrideType } from "./common";

/** Hand-added stretch of work: always closed. */
export const addSegmentSchema = z.object({ start: instant, end: instant }).strict();

/** Changing a segment's times (an open segment may be given an end). */
export const editSegmentSchema = z
  .object({ start: instant.optional(), end: instant.optional() })
  .strict()
  .refine((v) => v.start !== undefined || v.end !== undefined, "Nothing to change");

export const addAbsenceSchema = z
  .object({
    start: instant,
    end: instant,
    tagId: entityId.nullable().optional(),
    note: note.nullable().optional(),
  })
  .strict();

/**
 * Changing time away. `workedUntil` finishes a break that was never clocked
 * back in from: with `end` (when you came back) it also adds the work from
 * there until you left.
 */
export const editAbsenceSchema = z
  .object({
    start: instant.optional(),
    end: instant.optional(),
    workedUntil: instant.optional(),
    tagId: entityId.nullable().optional(),
    note: note.nullable().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change")
  .refine((v) => v.workedUntil === undefined || v.end !== undefined, {
    path: ["workedUntil"],
    message: "Say when you came back too",
  });

/**
 * "Set day type". Missing values come from defaultOverride(type, the day's
 * scheduled target): PTO and sick credit the full target, holiday is 0.
 */
export const setOverrideSchema = z
  .object({
    type: overrideType,
    targetMinutes: dayMinutes.nullable().optional(),
    creditedMinutes: dayMinutes.optional(),
    note: note.nullable().optional(),
  })
  .strict();

export type AddSegmentInput = z.input<typeof addSegmentSchema>;
export type EditSegmentInput = z.input<typeof editSegmentSchema>;
export type AddAbsenceInput = z.input<typeof addAbsenceSchema>;
export type EditAbsenceInput = z.input<typeof editAbsenceSchema>;
export type SetOverrideInput = z.input<typeof setOverrideSchema>;
