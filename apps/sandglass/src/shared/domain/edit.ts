/**
 * Making room for an edit. A stretch entered or changed by hand is the
 * truth about its own times, so whatever the day already had there gives
 * way: it is shortened, split in two, or removed when nothing is left of it.
 * Pure: the Worker applies the plan, and the edit dialogs show the same
 * plan before it is saved.
 */

import { type Instant, MINUTE } from "./time";
import type { TimeInterval } from "./validate";

export interface Stretch extends TimeInterval {
  kind: "work" | "away";
}

export interface EditPlan {
  /** Existing stretches with their new times. */
  updated: Stretch[];
  /** The later part of a stretch split in two; `from` is the one it came from. */
  added: (Omit<Stretch, "id"> & { from: string })[];
  /** Existing stretches to delete. `merged`: another stretch now covers its time. */
  removed: { id: string; merged: boolean }[];
}

export interface EditContext {
  /** The day is over, so time away with no end doesn't go on after an edit. */
  rolledOver: boolean;
}

interface Span {
  start: Instant;
  end: Instant | null;
}

/** What is left of `row` on either side of `claim`; null when they don't overlap. */
function around(row: Stretch, claim: Span, ctx: EditContext): Span[] | null {
  const startsBeforeClaimEnds = claim.end === null || row.start < claim.end;
  const endsAfterClaimStarts = row.end === null || row.end > claim.start;
  if (!startsBeforeClaimEnds || !endsAfterClaimStarts) return null;
  const left: Span = { start: row.start, end: claim.start };
  const rest: Span[] = [left];
  if (claim.end !== null && (row.end === null || row.end > claim.end)) {
    const goesOn = row.end !== null || row.kind === "work" || !ctx.rolledOver;
    if (goesOn) rest.push({ start: claim.end, end: row.end });
  }
  // Times are typed to the minute but punched to the millisecond: seconds
  // left over at an edge are not a stretch anyone meant to keep.
  return rest.filter((s) => s.end === null || s.end - s.start >= MINUTE);
}

/**
 * How the rest of the day changes when `claim` is saved. A claim whose id is
 * among `rows` changes that stretch; any other id adds one. The claim itself
 * is not part of the plan.
 *
 * Work touching a break that moves follows it, so the time the break leaves
 * becomes work again.
 */
export function planEdit(rows: readonly Stretch[], claim: Stretch, ctx: EditContext): EditPlan {
  const plan: EditPlan = { updated: [], added: [], removed: [] };
  const before = rows.find((r) => r.id === claim.id);
  const originals = rows.filter((r) => r.id !== claim.id);
  let others = originals.map((r) => ({ ...r }));
  /** Work joined to the stretch with this id: it takes the later part of a split. */
  const joined = new Map<string, string>();

  if (
    before?.kind === "away" &&
    claim.kind === "away" &&
    (before.start !== claim.start || before.end !== claim.end)
  ) {
    const left = others.find((r) => r.kind === "work" && r.end === before.start);
    const right =
      before.end === null
        ? undefined
        : others.find((r) => r.kind === "work" && r.start === before.end);
    if (left && right) {
      left.end = right.end;
      joined.set(left.id, right.id);
      others = others.filter((r) => r !== right);
    } else if (left && claim.start > before.start) {
      const next = others.filter((r) => r.start >= before.start).map((r) => r.start);
      left.end = Math.min(claim.start, ...next);
    } else if (right && claim.end !== null && claim.end < right.start) {
      const previous = others.flatMap((r) =>
        r.end !== null && r.end <= before.start ? [r.end] : [],
      );
      right.start = Math.max(claim.end, ...previous);
    }
  }

  const put = (row: Stretch) => {
    const was = originals.find((r) => r.id === row.id);
    if (was && (was.start !== row.start || was.end !== row.end)) plan.updated.push(row);
  };
  for (const row of others) {
    const other = joined.get(row.id);
    const [first, second] = around(row, claim, ctx) ?? [row];
    if (!first) plan.removed.push({ id: row.id, merged: false });
    else put({ ...row, start: first.start, end: first.end });
    if (second && other) put({ id: other, kind: row.kind, ...second });
    else if (second) plan.added.push({ from: row.id, kind: row.kind, ...second });
    else if (other) plan.removed.push({ id: other, merged: first !== undefined });
  }
  return plan;
}

/**
 * How the rest of the day changes when a stretch is deleted. Deleting a break
 * says it wasn't one, so work on both sides joins up; if it is still running,
 * the work before it runs on. Deleting work leaves its time empty.
 */
export function planRemoval(rows: readonly Stretch[], id: string, ctx: EditContext): EditPlan {
  const plan: EditPlan = { updated: [], added: [], removed: [] };
  const row = rows.find((r) => r.id === id);
  if (row?.kind !== "away") return plan;
  const left = rows.find((r) => r.kind === "work" && r.end === row.start);
  if (!left) return plan;
  if (row.end === null) {
    if (!ctx.rolledOver) plan.updated.push({ ...left, end: null });
    return plan;
  }
  const right = rows.find((r) => r.kind === "work" && r.start === row.end);
  if (right) {
    plan.updated.push({ ...left, end: right.end });
    plan.removed.push({ id: right.id, merged: true });
  }
  return plan;
}
