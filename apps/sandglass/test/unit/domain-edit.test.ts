import { describe, expect, it } from "vitest";
import { MINUTE, planEdit, planRemoval, type Stretch } from "../../src/shared/domain";

const T0 = Date.UTC(2026, 11, 1);
/** Decimal hours of the day. */
const h = (hours: number) => T0 + hours * 60 * MINUTE;
const work = (id: string, start: number, end: number | null): Stretch => ({
  id,
  kind: "work",
  start: h(start),
  end: end === null ? null : h(end),
});
const away = (id: string, start: number, end: number | null): Stretch => ({
  ...work(id, start, end),
  kind: "away",
});
const running = { rolledOver: false };
const over = { rolledOver: true };

describe("planEdit", () => {
  it("leaves stretches that only touch alone", () => {
    const plan = planEdit([work("a", 9, 12), work("b", 13, 17)], away("", 12, 13), over);
    expect(plan).toEqual({ updated: [], added: [], removed: [] });
  });

  it("splits, shortens and removes", () => {
    expect(planEdit([work("a", 9, 17)], away("", 15, 16), over)).toEqual({
      updated: [work("a", 9, 15)],
      added: [{ from: "a", kind: "work", start: h(16), end: h(17) }],
      removed: [],
    });
    expect(
      planEdit(
        [work("a", 9, 12), away("x", 12, 12.5), work("b", 12.5, 17)],
        work("", 11, 13),
        over,
      ),
    ).toEqual({
      updated: [work("a", 9, 11), work("b", 13, 17)],
      added: [],
      removed: [{ id: "x", merged: false }],
    });
  });

  it("drops seconds left over at an edge", () => {
    const punched = { ...work("a", 9, 12), end: h(12) + 40_000 };
    const plan = planEdit([punched], away("", 11, 12), over);
    expect(plan).toEqual({ updated: [work("a", 9, 11)], added: [], removed: [] });
  });

  it("lets running time go on after the edit, but not time away on a day that is over", () => {
    expect(planEdit([work("a", 9, null)], away("", 12, 13), running).added).toEqual([
      { from: "a", kind: "work", start: h(13), end: null },
    ]);
    const lunch = [work("a", 9, 12), away("x", 12, null)];
    expect(planEdit(lunch, work("", 13, 14), running).added).toHaveLength(1);
    expect(planEdit(lunch, work("", 13, 14), over)).toEqual({
      updated: [away("x", 12, 13)],
      added: [],
      removed: [],
    });
  });

  it("gives a moved break's old time back to the work around it", () => {
    const rows = [work("a", 8, 14.5), away("x", 14.5, 15), work("b", 15, 17)];
    expect(planEdit(rows, away("x", 12, 12.75), over).updated).toEqual([
      work("a", 8, 12),
      work("b", 12.75, 17),
    ]);
    // Moved past all of the work: the work is one stretch.
    expect(planEdit(rows, away("x", 17, 17.5), over)).toEqual({
      updated: [work("a", 8, 17)],
      added: [],
      removed: [{ id: "b", merged: true }],
    });
  });

  it("doesn't pull work over something else when a break moves away", () => {
    const rows = [work("a", 8, 12), away("x", 12, 13), away("y", 13, 14)];
    expect(planEdit(rows, away("x", 14.5, 15), over).updated).toEqual([work("a", 8, 13)]);
  });

  it("keeps work after a break moved into the middle of it", () => {
    const rows = [work("a", 8, 12), away("x", 12, 13)];
    expect(planEdit(rows, away("x", 10, 10.5), over)).toMatchObject({
      updated: [work("a", 8, 10)],
      added: [{ from: "a", start: h(10.5), end: h(12) }],
    });
  });
});

describe("planRemoval", () => {
  const rows = [work("a", 9, 12), away("x", 12, 13), work("b", 13, null)];
  it("joins work across a deleted break", () => {
    expect(planRemoval(rows, "x", running)).toEqual({
      updated: [work("a", 9, null)],
      added: [],
      removed: [{ id: "b", merged: true }],
    });
  });
  it("runs the work on when the break was still running", () => {
    const lunch = [work("a", 9, 12), away("x", 12, null)];
    expect(planRemoval(lunch, "x", running).updated).toEqual([work("a", 9, null)]);
    expect(planRemoval(lunch, "x", over).updated).toEqual([]);
  });
  it("leaves the time of deleted work empty", () => {
    expect(planRemoval(rows, "a", running).updated).toEqual([]);
  });
});
