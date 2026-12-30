import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { TagDto, WorkDayDto } from "../../src/shared/api";
import { createDatabase } from "../../src/worker/db/client";
import { segments, workDays } from "../../src/worker/db/schema";
import { newId } from "../../src/worker/lib/ids";
import { resetNow, setNow, signUp, type TestClient, userIdOf } from "../helpers";

afterEach(resetNow);

const H = 3_600_000;
const at = (iso: string) => Date.parse(iso);

/** Amsterdam is UTC+1 in December: 09:00 local = 08:00Z. */
async function withDay(client: TestClient, date = "2026-12-01") {
  return client.json<WorkDayDto>("POST", `/api/days/${date}/segments`, {
    start: at(`${date}T08:00:00Z`),
    end: at(`${date}T12:00:00Z`),
  });
}

describe("adding a missed day by hand", () => {
  it("creates a manual day with a hand-entered, edited segment", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    const day = await withDay(client);
    expect(day.exists).toBe(true);
    expect(day.manual).toBe(true);
    expect(day.edited).toBe(true);
    expect(day.segments).toHaveLength(1);
    expect(day.segments[0]).toMatchObject({ source: "manual", edited: true, originalStart: null });
    expect(day.totals.workedMs).toBe(4 * H);
    expect(day.targetMinutes).toBe(540);
  });

  it("POST /days/:date creates an empty manual day, but not in the future", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    const day = await client.json<WorkDayDto>("POST", "/api/days/2026-11-30");
    expect(day).toMatchObject({ exists: true, manual: true });
    await client.error("POST", "/api/days/2026-12-03", undefined, 400);
  });
});

describe("validation", () => {
  it("refuses end-before-start, future times and times outside the day", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    await withDay(client);
    const add = (start: string, end: string) =>
      client.error(
        "POST",
        "/api/days/2026-12-01/segments",
        { start: at(start), end: at(end) },
        400,
      );

    const backwards = await add("2026-12-01T15:00:00Z", "2026-12-01T14:00:00Z");
    expect(backwards.error.message).toBe("The end is before the start.");
    const future = await client.error(
      "POST",
      "/api/days/2026-12-02/segments",
      { start: at("2026-12-02T09:00:00Z"), end: at("2026-12-02T11:00:00Z") },
      400,
    );
    expect(future.error.message).toBe("That time is in the future.");
    // 02:00 local on the 1st belongs to the 30th (04:00 rollover).
    const otherDay = await add("2026-12-01T01:00:00Z", "2026-12-01T02:00:00Z");
    expect(otherDay.error.fields?.start).toBeDefined();
    // Touching ends are fine; work until 01:30 belongs to the day.
    const late = await client.json<WorkDayDto>("POST", "/api/days/2026-12-01/segments", {
      start: at("2026-12-01T12:00:00Z"),
      end: at("2026-12-02T00:30:00Z"),
    });
    expect(late.segments).toHaveLength(2);
  });
});

describe("editing", () => {
  it("marks punched segments edited and keeps the first original values", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    const userId = await userIdOf(client);
    const db = createDatabase(env.DB);
    const day = await client.json<WorkDayDto>("POST", "/api/days/2026-12-01");
    const wd = await db
      .select()
      .from(workDays)
      .where(and(eq(workDays.userId, userId), eq(workDays.date, day.date)))
      .get();
    if (!wd) throw new Error("no day");
    const id = newId();
    await db.insert(segments).values({
      id,
      userId,
      workDayId: wd.id,
      startAt: at("2026-12-01T08:00:00Z"),
      endAt: at("2026-12-01T17:00:00Z"),
      startZone: "Europe/Amsterdam",
      endZone: "Europe/Amsterdam",
      source: "punch",
      edited: false,
      originalStartAt: null,
      originalEndAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const first = await client.json<WorkDayDto>("PATCH", `/api/days/2026-12-01/segments/${id}`, {
      start: at("2026-12-01T07:30:00Z"),
    });
    expect(first.segments[0]).toMatchObject({
      source: "edit",
      edited: true,
      start: at("2026-12-01T07:30:00Z"),
      originalStart: at("2026-12-01T08:00:00Z"),
      originalEnd: at("2026-12-01T17:00:00Z"),
    });
    const second = await client.json<WorkDayDto>("PATCH", `/api/days/2026-12-01/segments/${id}`, {
      end: at("2026-12-01T16:00:00Z"),
    });
    expect(second.segments[0]).toMatchObject({
      end: at("2026-12-01T16:00:00Z"),
      originalStart: at("2026-12-01T08:00:00Z"),
      originalEnd: at("2026-12-01T17:00:00Z"),
    });
    expect(second.totals.workedMs).toBe(8.5 * H);

    const gone = await client.json<WorkDayDto>("DELETE", `/api/days/2026-12-01/segments/${id}`);
    expect(gone.segments).toHaveLength(0);
    await client.error("DELETE", `/api/days/2026-12-01/segments/${id}`, undefined, 404);
  });

  it("adds absences; the Lunch tag draws on the allowance once; tag edits aren't record edits", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    const tags = await client.json<TagDto[]>("GET", "/api/tags");
    const lunch = tags.find((t) => t.builtin === "lunch");
    const errand = tags.find((t) => t.name === "Errand");
    await client.json("POST", "/api/days/2026-12-01/segments", {
      start: at("2026-12-01T08:00:00Z"),
      end: at("2026-12-01T11:00:00Z"),
    });
    await client.json("POST", "/api/days/2026-12-01/segments", {
      start: at("2026-12-01T11:45:00Z"),
      end: at("2026-12-01T17:00:00Z"),
    });
    const day = await client.json<WorkDayDto>("POST", "/api/days/2026-12-01/absences", {
      start: at("2026-12-01T11:00:00Z"),
      end: at("2026-12-01T11:45:00Z"),
      tagId: lunch?.id,
      note: "  ",
    });
    const absence = day.absences[0];
    expect(absence).toMatchObject({ kind: "lunch", source: "manual", note: null });
    expect(absence?.allowanceId).not.toBeNull();
    expect(day.totals.allowanceMs).toBe(0.5 * H);
    expect(day.totals.lostMs).toBe(0.25 * H);

    const retagged = await client.json<WorkDayDto>(
      "PATCH",
      `/api/days/2026-12-01/absences/${absence?.id}`,
      { tagId: errand?.id, note: "Bank" },
    );
    expect(retagged.absences[0]).toMatchObject({ tagId: errand?.id, note: "Bank" });
    expect(retagged.absences[0]?.originalStart).toBeNull();

    await client.error(
      "PATCH",
      `/api/days/2026-12-01/absences/${absence?.id}`,
      { tagId: "not-mine" },
      400,
    );
  });

  it("scopes edits to the owner", async () => {
    setNow("2026-12-02T10:00:00Z");
    const a = await signUp();
    const b = await signUp();
    const day = await withDay(a);
    const id = day.segments[0]?.id;
    await b.error("DELETE", `/api/days/2026-12-01/segments/${id}`, undefined, 404);
    await b.error("PATCH", `/api/days/2026-12-01/segments/${id}`, { end: Date.now() }, 404);
  });
});

describe("changing a break", () => {
  const D = "2026-12-01";
  const t = (hm: string) => at(`${D}T${hm}:00Z`);

  /** Clocked in 08:00, lunch at 14:30, never back; looked at two days later. */
  async function forgottenLunch() {
    const client = await signUp();
    const punch = (action: string, hm: string) => {
      setNow(`${D}T${hm}:00Z`);
      return client.json("POST", "/api/punch", { clientId: newId(), action, at: t(hm) });
    };
    await punch("clock_in", "08:00");
    await punch("lunch", "14:30");
    setNow("2026-12-03T10:00:00Z");
    const day = await client.json<WorkDayDto>("GET", `/api/days/${D}`);
    const segment = day.segments[0];
    const lunch = day.absences[0];
    if (!segment || !lunch) throw new Error("no lunch");
    return { client, segment, lunch };
  }

  it("finishes a lunch never clocked back in from, with the work after it", async () => {
    const { client, lunch } = await forgottenLunch();
    const path = `/api/days/${D}/absences/${lunch.id}`;
    await client.error("PATCH", path, { workedUntil: t("17:00") }, 400);
    await client.error("PATCH", path, { end: t("15:00"), workedUntil: t("14:45") }, 400);
    // A refused write changes nothing.
    const before = await client.json<WorkDayDto>("GET", `/api/days/${D}`);
    expect(before.absences[0]?.end).toBeNull();
    expect(before.segments).toHaveLength(1);

    const day = await client.json<WorkDayDto>("PATCH", path, {
      end: t("15:00"),
      workedUntil: t("17:00"),
    });
    expect(day.absences[0]).toMatchObject({ start: t("14:30"), end: t("15:00"), edited: true });
    expect(day.segments[1]).toMatchObject({
      start: t("15:00"),
      end: t("17:00"),
      source: "manual",
    });
    expect(day.totals.lastOut).toBe(t("17:00"));
    expect(day.totals.workedMs).toBe(8.5 * H);
    expect(day.totals.allowanceMs).toBe(0.5 * H);
    // Only a break without an end can be finished.
    await client.error("PATCH", path, { end: t("15:00"), workedUntil: t("18:00") }, 400);
  });

  it("moves the work touching it, keeping punched originals, and removes work it covers", async () => {
    const { client, segment, lunch } = await forgottenLunch();
    const path = `/api/days/${D}/absences/${lunch.id}`;
    await client.json("PATCH", path, { end: t("15:00"), workedUntil: t("17:00") });
    const day = await client.json<WorkDayDto>("PATCH", path, {
      start: t("12:00"),
      end: t("12:45"),
    });
    expect(day.segments.map((s) => [s.start, s.end])).toEqual([
      [t("08:00"), t("12:00")],
      [t("12:45"), t("17:00")],
    ]);
    expect(day.segments[0]).toMatchObject({
      id: segment.id,
      edited: true,
      originalEnd: t("14:30"),
    });
    const swallowed = await client.json<WorkDayDto>("PATCH", path, { end: t("17:30") });
    expect(swallowed.segments.map((s) => [s.start, s.end])).toEqual([[t("08:00"), t("12:00")]]);
  });

  it("leaves work that doesn't touch it alone until it reaches it", async () => {
    const { client, lunch } = await forgottenLunch();
    const path = `/api/days/${D}/absences/${lunch.id}`;
    await client.json("PATCH", path, { end: t("15:00") });
    await client.json("POST", `/api/days/${D}/segments`, { start: t("15:30"), end: t("17:00") });
    const day = await client.json<WorkDayDto>("PATCH", path, { end: t("15:15") });
    expect(day.segments[1]?.start).toBe(t("15:30"));
    const reached = await client.json<WorkDayDto>("PATCH", path, { end: t("16:00") });
    expect(reached.segments[1]).toMatchObject({ start: t("16:00"), end: t("17:00") });
  });
});

describe("an edit replaces what it overlaps", () => {
  const D = "2026-12-01";
  const t = (hm: string) => at(`${D}T${hm}:00Z`);
  const times = (rows: { start: number; end: number | null }[]) =>
    [...rows].sort((a, b) => a.start - b.start).map((r) => [r.start, r.end]);

  /** Clocked in 08:00 on the day and still working at `now`. */
  async function working(now: string) {
    const client = await signUp();
    setNow(`${D}T08:00:00Z`);
    await client.json("POST", "/api/punch", {
      clientId: newId(),
      action: "clock_in",
      at: t("08:00"),
    });
    setNow(`${D}T${now}:00Z`);
    const tags = await client.json<TagDto[]>("GET", "/api/tags");
    return { client, lunchTag: tags.find((x) => x.builtin === "lunch")?.id };
  }

  it("splits closed work around time away", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    await client.json("POST", `/api/days/${D}/segments`, { start: t("08:00"), end: t("17:00") });
    const day = await client.json<WorkDayDto>("POST", `/api/days/${D}/absences`, {
      start: t("14:00"),
      end: t("14:55"),
    });
    expect(times(day.segments)).toEqual([
      [t("08:00"), t("14:00")],
      [t("14:55"), t("17:00")],
    ]);
    expect(day.totals.workedMs).toBe(8 * H + (5 * H) / 60);
  });

  it("splits running work, which keeps running", async () => {
    const { client } = await working("15:00");
    const day = await client.json<WorkDayDto>("POST", `/api/days/${D}/absences`, {
      start: t("14:00"),
      end: t("14:55"),
    });
    expect(times(day.segments)).toEqual([
      [t("08:00"), t("14:00")],
      [t("14:55"), null],
    ]);
    expect(day.totals.state).toBe("working");
    expect(day.segments[0]).toMatchObject({ edited: true, originalStart: t("08:00") });
    // The split row is the one a later punch closes.
    await client.json("POST", "/api/punch", { clientId: newId(), action: "done", at: t("15:00") });
    const done = await client.json<WorkDayDto>("GET", `/api/days/${D}`);
    expect(times(done.segments)[1]).toEqual([t("14:55"), t("15:00")]);
  });

  it("starts a lunch in the past, still running, and takes it back", async () => {
    const { client, lunchTag } = await working("12:20");
    const day = await client.json<WorkDayDto>("POST", `/api/days/${D}/absences`, {
      start: t("12:00"),
      end: null,
      tagId: lunchTag,
    });
    expect(times(day.segments)).toEqual([[t("08:00"), t("12:00")]]);
    expect(day.absences[0]).toMatchObject({ kind: "lunch", start: t("12:00"), end: null });
    expect(day.totals.state).toBe("lunch");
    expect(day.totals.allowanceMs).toBe(H / 3);

    // Deleting it says you never stopped.
    const back = await client.json<WorkDayDto>(
      "DELETE",
      `/api/days/${D}/absences/${day.absences[0]?.id}`,
    );
    expect(times(back.segments)).toEqual([[t("08:00"), null]]);
    expect(back.totals.state).toBe("working");
  });

  it("starts a lunch before a break already recorded, replacing it", async () => {
    const { client, lunchTag } = await working("13:00");
    await client.json("POST", `/api/days/${D}/absences`, {
      start: t("12:10"),
      end: t("12:20"),
      tagId: lunchTag,
    });
    const day = await client.json<WorkDayDto>("POST", `/api/days/${D}/absences`, {
      start: t("12:00"),
      end: null,
      tagId: lunchTag,
    });
    expect(times(day.absences)).toEqual([[t("12:00"), null]]);
    expect(times(day.segments)).toEqual([[t("08:00"), t("12:00")]]);
    // The replaced lunch gave its allowance back.
    expect(day.absences[0]?.allowanceId).not.toBeNull();
  });

  it("only leaves time away running while the day is", async () => {
    setNow(`${D}T12:00:00Z`);
    const client = await signUp();
    await client.error("POST", `/api/days/${D}/absences`, { start: t("11:00"), end: null }, 400);
    const { client: other } = await working("12:00");
    setNow("2026-12-02T10:00:00Z");
    await other.error("POST", `/api/days/${D}/absences`, { start: t("11:00"), end: null }, 400);
  });

  it("frees the slot of a break left running on an earlier day", async () => {
    const { client } = await working("12:00");
    await client.json("POST", "/api/punch", {
      clientId: newId(),
      action: "step_out",
      at: t("12:00"),
    });
    const next = "2026-12-02";
    setNow(`${next}T08:00:00Z`);
    await client.json("POST", "/api/punch", {
      clientId: newId(),
      action: "clock_in",
      at: at(`${next}T08:00:00Z`),
    });
    setNow(`${next}T10:00:00Z`);
    const day = await client.json<WorkDayDto>("POST", `/api/days/${next}/absences`, {
      start: at(`${next}T09:30:00Z`),
      end: null,
    });
    expect(day.totals.state).toBe("away");
    const earlier = await client.json<WorkDayDto>("GET", `/api/days/${D}`);
    expect(earlier.absences).toHaveLength(0);
  });

  it("ends a running break in the past and goes on working", async () => {
    const { client } = await working("12:00");
    await client.json("POST", "/api/punch", {
      clientId: newId(),
      action: "lunch",
      at: t("12:00"),
    });
    setNow(`${D}T13:00:00Z`);
    const away = await client.json<WorkDayDto>("GET", `/api/days/${D}`);
    const day = await client.json<WorkDayDto>(
      "PATCH",
      `/api/days/${D}/absences/${away.absences[0]?.id}`,
      { end: t("12:30"), backToWork: true },
    );
    expect(times(day.absences)).toEqual([[t("12:00"), t("12:30")]]);
    expect(times(day.segments)).toEqual([
      [t("08:00"), t("12:00")],
      [t("12:30"), null],
    ]);
  });

  it("joins the work on both sides of a deleted break", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    await client.json("POST", `/api/days/${D}/segments`, { start: t("08:00"), end: t("17:00") });
    const split = await client.json<WorkDayDto>("POST", `/api/days/${D}/absences`, {
      start: t("12:00"),
      end: t("12:30"),
    });
    const day = await client.json<WorkDayDto>(
      "DELETE",
      `/api/days/${D}/absences/${split.absences[0]?.id}`,
    );
    expect(times(day.segments)).toEqual([[t("08:00"), t("17:00")]]);
  });

  it("lets work replace a break it is stretched over", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    await client.json("POST", `/api/days/${D}/segments`, { start: t("08:00"), end: t("12:00") });
    await client.json("POST", `/api/days/${D}/absences`, { start: t("12:00"), end: t("12:30") });
    const before = await client.json<WorkDayDto>("GET", `/api/days/${D}`);
    const day = await client.json<WorkDayDto>(
      "PATCH",
      `/api/days/${D}/segments/${before.segments[0]?.id}`,
      { end: t("13:00") },
    );
    expect(day.absences).toHaveLength(0);
    expect(times(day.segments)).toEqual([[t("08:00"), t("13:00")]]);
  });
});

describe("day overrides", () => {
  it("PTO credits the scheduled target, holiday zeroes it, custom sets it; overrides need no work day", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    const pto = await client.json<WorkDayDto>("PUT", "/api/days/2026-12-03/override", {
      type: "pto",
    });
    expect(pto.exists).toBe(false);
    expect(pto.override).toEqual({
      type: "pto",
      targetMinutes: null,
      creditedMinutes: 540,
      note: null,
    });
    expect(pto.totals.overrideCreditMs).toBe(9 * H);
    expect(pto.totals.exportMs).toBe(0);

    const holiday = await client.json<WorkDayDto>("PUT", "/api/days/2026-12-03/override", {
      type: "holiday",
      targetMinutes: 300,
    });
    expect(holiday.override?.targetMinutes).toBe(0);
    expect(holiday.totals.targetMs).toBe(0);

    const custom = await client.json<WorkDayDto>("PUT", "/api/days/2026-12-04/override", {
      type: "custom",
      targetMinutes: 120,
      note: "Half day",
    });
    expect(custom.totals.targetMs).toBe(2 * H);
    expect(custom.override?.note).toBe("Half day");

    const cleared = await client.json<WorkDayDto>("DELETE", "/api/days/2026-12-04/override");
    expect(cleared.override).toBeNull();
    expect(cleared.totals.targetMs).toBe(4 * H);
    await client.error("PUT", "/api/days/2026-12-04/override", { type: "vacation" }, 400);
  });
});

describe("submitted periods", () => {
  it("warns (409) before changing a day in a submitted period, then accepts with confirmation", async () => {
    setNow("2026-12-02T10:00:00Z");
    const client = await signUp();
    await client.json("POST", "/api/timesheet/2026-11-23/submitted");
    const err = await client.error("PUT", "/api/days/2026-11-30/override", { type: "sick" }, 409);
    expect(err.error.code).toBe("period_submitted");
    const ok = await client.json<WorkDayDto>(
      "PUT",
      "/api/days/2026-11-30/override?confirmSubmitted=1",
      { type: "sick" },
    );
    expect(ok.override?.type).toBe("sick");
    // The next period is untouched.
    await client.json("PUT", "/api/days/2026-12-07/override", { type: "pto" });
  });
});
