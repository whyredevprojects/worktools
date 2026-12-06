// Games (scripted kinds, docs/planning-poker/scripted-kinds.md) and `timer.autostart`, as the
// Durable Object plays them. The games here are the tests' own, so a plugin change can't break
// these.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkManifest, parseKind, type ResolvedKind } from "../src/app/shared/kind";
import { revealedResult } from "../src/app/shared/kind-room";
import { sceneOf } from "../src/app/shared/kind-script";
import { randomInt } from "./server";
import { T0 } from "./test/clock";
import { asConn, createHarness, type Harness, internals, type PlayerHandle } from "./test/harness";

vi.mock("partyserver", async () => await import("./test/fake-partyserver"));

/** A manifest as a room stores it, checked like a plugin's `kind.json` first. */
function game(raw: Record<string, unknown>): ResolvedKind {
  const checked = checkManifest(raw);
  if (checked.problems) throw new Error(checked.problems.join("\n"));
  const kind = parseKind(raw);
  if (!kind) throw new Error("not a valid kind");
  return kind;
}

const common = {
  schema: 1,
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-person", stat: "none" },
  closeWhen: "all-answered",
} as const;
const opts = (...values: string[]) => values.map((value) => ({ value, label: value }));

const HALL_SECONDS = 5;
/**
 * The root: everyone going in (`top`) earns a gold and goes to the hall; a tie or staying
 * reveals the round. The hall starts its own countdown (not answering is fleeing): a fight
 * with a roll of 4+ earns the roll in gold, else costs a hit point, and either way stays in the
 * hall (a self-loop); everyone fleeing goes to the end, which has no rules (reveal).
 */
const QUEST = game({
  ...common,
  id: "quest",
  title: "Quest",
  prompt: "HP {hp}, gold {gold}. A door.",
  options: opts("q-go", "q-stay"),
  script: {
    vars: { hp: 3, gold: 0 },
    rules: [{ when: { top: "q-go" }, set: [["gold", "+", 1]], goto: "hall" }],
    scenes: [
      {
        ...common,
        id: "hall",
        title: "Hall",
        prompt: "Rolled {roll}.",
        options: opts("h-fight", "h-flee"),
        defaultValue: "h-flee",
        timer: { seconds: HALL_SECONDS, autostart: true },
        script: {
          roll: 6,
          rules: [
            {
              when: [{ any: "h-fight" }, { is: ["roll", ">=", 4] }],
              set: [["gold", "+", "roll"]],
              goto: "hall",
            },
            { when: { any: "h-fight" }, set: [["hp", "-", 1]], goto: "hall" },
            { when: { all: "h-flee" }, goto: "end" },
          ],
        },
      },
      { ...common, id: "end", title: "End", prompt: "", options: opts("e-yay", "e-nay") },
    ],
  },
});
const HALL = sceneOf(QUEST, "hall") as ResolvedKind;
const END = sceneOf(QUEST, "end") as ResolvedKind;

let h: Harness;
let ann: PlayerHandle;
let bob: PlayerHandle;

const votes = () => h.doc.getMap<unknown>("votes");
const vote = (peerId: string, value: string) => h.clientWrite(() => votes().set(peerId, value));
const both = (a: string, b = a) =>
  h.clientWrite(() => {
    votes().set("p1", a);
    votes().set("p2", b);
  });
const pick = (kind: unknown) =>
  h.clientWrite(() => {
    h.session.set("kind", kind);
    h.session.delete("stage");
    h.session.set("round", `pick-${Math.random()}`);
  });
/** New Round as a client writes it: back to the root, a fresh round, the countdown cleared. */
const newRound = () =>
  h.clientWrite(() => {
    h.session.delete("stage");
    h.session.set("round", `new-${Math.random()}`);
    h.session.set("timerState", "idle");
    h.session.set("timerEndTime", null);
    for (const peerId of Array.from(votes().keys())) votes().delete(peerId);
  });
const stage = () => h.session.get("stage") as ResolvedKind | undefined;
const script = () => h.session.get("script");
const round = () => (h.session.get("round") as string | undefined) ?? "";
const result = () => revealedResult(h.session.get("round"), h.session.get("result"));
const reveal = (kind: string, rnd = round()) =>
  h.request(ann.conn, { type: "close", kind, round: rnd });
const rolls = (...values: number[]) => {
  const rng = vi.spyOn(internals(h.server), "rng");
  for (const v of values) rng.mockReturnValueOnce(v);
  return rng;
};
/** Moves the clock to the armed alarm and fires it. */
const fireArmed = async (): Promise<void> => {
  const at = h.storage.alarm;
  if (at === null) throw new Error("no alarm armed");
  vi.setSystemTime(at);
  await h.fireAlarm();
};
const timer = () => ({
  state: h.session.get("timerState"),
  end: h.session.get("timerEndTime"),
});

beforeEach(async () => {
  h = await createHarness({ now: T0 });
  ann = await h.addPlayer("p1", "Ann");
  bob = await h.addPlayer("p2", "Bob");
  h.doc.transact(() => {
    h.doc.getMap("names").set("p1", "Ann");
    h.doc.getMap("names").set("p2", "Bob");
  }, "seed");
});

describe("a game's scene closing on its own", () => {
  it("SRV-GAME-01: `top` goes to the scene, applies its sets and stores the state", async () => {
    await pick(QUEST);
    const before = round();
    await both("q-go", "q-stay");
    // A tie: no rule matches, the round is revealed; the state is stored all the same
    expect(result()?.votes).toEqual({ p1: "q-go", p2: "q-stay" });
    expect(stage()).toBeUndefined();
    expect(script()).toEqual({ vars: { hp: 3, gold: 0, roll: 0 }, steps: 0 });

    await newRound();
    await both("q-go");
    expect(stage()).toEqual(HALL);
    expect(round()).not.toBe(before);
    expect(result()).toBeNull();
    expect(votes().size).toBe(0);
    expect(script()).toEqual({ vars: { hp: 3, gold: 1, roll: 0 }, steps: 1 });
    expect(h.history()).toMatchObject([
      { kindId: "quest", votes: { p1: "q-go", p2: "q-go" } },
      { kindId: "quest", votes: { p1: "q-go", p2: "q-stay" } },
    ]);
  });

  it("SRV-GAME-02: a self-loop is a new round of the same scene; the roll steers the rules", async () => {
    await pick(QUEST);
    await both("q-go");
    const rng = rolls(5, 2);
    const first = round();
    await both("h-fight", "h-flee");
    expect(rng).toHaveBeenLastCalledWith(6);
    expect(stage()).toEqual(HALL);
    expect(round()).not.toBe(first);
    expect(votes().size).toBe(0);
    expect(script()).toEqual({ vars: { hp: 3, gold: 6, roll: 5 }, steps: 2 });
    await both("h-fight");
    expect(script()).toEqual({ vars: { hp: 2, gold: 6, roll: 2 }, steps: 3 });
    expect(stage()).toEqual(HALL);
    expect(h.history().map((e) => e.kindId)).toEqual(["hall", "hall", "quest"]);
  });

  it("SRV-GAME-03: no rule matching reveals the round and ends the game", async () => {
    await pick(QUEST);
    await both("q-go");
    rolls(1);
    await both("h-flee");
    expect(stage()).toEqual(END);
    expect(script()).toEqual({ vars: { hp: 3, gold: 1, roll: 1 }, steps: 2 });
    await both("e-yay", "e-nay");
    expect(stage()).toEqual(END);
    expect(result()?.votes).toEqual({ p1: "e-yay", p2: "e-nay" });
    expect(script()).toEqual({ vars: { hp: 3, gold: 1, roll: 1 }, steps: 2 });
  });

  it("SRV-GAME-04: Reveal is refused on a scene with rules; an ending reveals as usual", async () => {
    await pick(QUEST);
    await vote("p1", "q-go");
    const rng = rolls(6);
    await reveal("quest");
    // Refused: the root moves on by itself, a Reveal would end the game for everyone
    expect(result()).toBeNull();
    expect(stage()).toBeUndefined();
    expect(script()).toBeUndefined();
    expect(h.history()).toHaveLength(0);

    await vote("p2", "q-go");
    await both("h-flee");
    expect(stage()).toEqual(END);
    rng.mockClear();
    await vote("p1", "e-yay");
    await reveal("end");
    expect(rng).not.toHaveBeenCalled();
    expect(result()?.votes).toEqual({ p1: "e-yay" });
  });

  it("SRV-GAME-05: New Round starts the game over with fresh variables", async () => {
    await pick(QUEST);
    await both("q-go");
    rolls(6);
    await both("h-fight");
    expect(script()).toEqual({ vars: { hp: 3, gold: 7, roll: 6 }, steps: 2 });
    await newRound();
    expect(stage()).toBeUndefined();
    await both("q-go");
    expect(script()).toEqual({ vars: { hp: 3, gold: 1, roll: 0 }, steps: 1 });
  });

  it("SRV-GAME-06: a stored state that isn't valid reads as start values", async () => {
    await pick(QUEST);
    await both("q-go");
    await h.clientWrite(() => h.session.set("script", { vars: { hp: "x", gold: 2.5 }, steps: -1 }));
    rolls(1);
    await both("h-fight");
    expect(script()).toEqual({ vars: { hp: 2, gold: 0, roll: 1 }, steps: 1 });
  });
});

describe("timer.autostart", () => {
  const D = HALL_SECONDS * 1000;

  it("SRV-AUTO-01: a move to a scene with autostart starts its countdown and arms the alarm", async () => {
    await pick(QUEST);
    expect(timer()).toEqual({ state: undefined, end: undefined });
    vi.setSystemTime(T0 + 1000);
    await both("q-go");
    expect(timer()).toEqual({ state: "running", end: T0 + 1000 + D });
    expect(h.session.get("timerRemainingOnPause")).toBe(0);
    expect(h.storage.alarm).toBe(T0 + 1000 + D);
  });

  it("SRV-AUTO-02: picking a kind with autostart starts it; a self-loop starts it again", async () => {
    await pick(HALL);
    expect(timer()).toEqual({ state: "running", end: T0 + D });
    expect(h.storage.alarm).toBe(T0 + D);
    // The hall as a picked kind (scene form) has no game around it: its rules aren't run
    vi.setSystemTime(T0 + 2000);
    await both("h-fight");
    expect(result()?.votes).toEqual({ p1: "h-fight", p2: "h-fight" });
    expect(script()).toBeUndefined();

    await pick(QUEST);
    await both("q-go");
    rolls(1);
    vi.setSystemTime(T0 + 3000);
    await both("h-fight");
    expect(timer()).toEqual({ state: "running", end: T0 + 3000 + D });
    expect(h.storage.alarm).toBe(T0 + 3000 + D);
  });

  it("SRV-AUTO-03: at expiry the default counts for everyone silent, then the rules run", async () => {
    await pick(QUEST);
    await both("q-go");
    await fireArmed();
    expect(h.history()[0]).toMatchObject({
      kindId: "hall",
      votes: { p1: "h-flee", p2: "h-flee" },
    });
    expect(stage()).toEqual(END);
    expect(timer()).toEqual({ state: "idle", end: null });
  });

  it("SRV-AUTO-04: an empty room doesn't restart it until someone connects", async () => {
    await pick(QUEST);
    await both("q-go");
    await h.disconnect(ann.conn);
    await h.disconnect(bob.conn);
    await fireArmed();
    expect(h.history()).toHaveLength(1);
    expect(stage()).toEqual(HALL);
    expect(timer()).toEqual({ state: "idle", end: null });
    expect(h.storage.alarm).toBeNull();
    await h.clientWrite(() => h.session.set("storyName", "still nobody"));
    expect(timer().state).toBe("idle");
    expect(h.storage.alarm).toBeNull();

    vi.setSystemTime(T0 + 60_000);
    await h.addPlayer("p3", "Cy");
    expect(timer()).toEqual({ state: "running", end: T0 + 60_000 + D });
    expect(h.storage.alarm).toBe(T0 + 60_000 + D);
  });

  it("SRV-AUTO-05: nobody connected when it is picked: it starts with the first player", async () => {
    const empty = await createHarness({ now: T0 });
    empty.doc.transact(() => empty.session.set("kind", HALL), "client");
    await new Promise<void>((r) => setImmediate(r));
    expect(empty.session.get("timerState")).toBeUndefined();
    expect(empty.storage.alarm).toBeNull();
    await empty.addPlayer("p1", "Ann");
    expect(empty.session.get("timerState")).toBe("running");
    expect(empty.storage.alarm).toBe(T0 + D);
  });

  it("SRV-AUTO-06: a revealed round doesn't start it", async () => {
    await pick(HALL);
    await reveal("hall");
    expect(timer()).toEqual({ state: "idle", end: null });
    await h.addPlayer("p3", "Cy");
    expect(timer()).toEqual({ state: "idle", end: null });
  });
});

describe("races", () => {
  const D = HALL_SECONDS * 1000;

  it("SRV-RACE-01: an alarm armed for an earlier deadline doesn't close the next scene early", async () => {
    await pick(QUEST);
    await both("q-go");
    expect(h.storage.alarm).toBe(T0 + D);
    rolls(1);
    vi.setSystemTime(T0 + 2000);
    await both("h-fight");
    expect(h.storage.alarm).toBe(T0 + 2000 + D);
    // The old alarm fires anyway (a DO alarm already on its way)
    vi.setSystemTime(T0 + D);
    await h.fireAlarm();
    expect(h.history()).toHaveLength(2);
    expect(result()).toBeNull();
    expect(h.storage.alarm).toBe(T0 + 2000 + D);
    await fireArmed();
    expect(h.history()).toHaveLength(3);
  });

  it("SRV-RACE-02: a Reveal racing the close closes once (Reveal first)", async () => {
    await pick(QUEST);
    const rnd = round();
    // The ballots land and the Reveal arrives before the server evaluated them
    h.doc.transact(() => {
      votes().set("p1", "q-go");
      votes().set("p2", "q-go");
    }, "client");
    await h.server.onCustomMessage(
      asConn(ann.conn),
      JSON.stringify({ type: "close", kind: "quest", round: rnd }),
    );
    await h.clientWrite(() => undefined);
    // The Reveal is refused (the root has rules); the close moves on, once
    expect(h.history()).toHaveLength(1);
    expect(stage()).toEqual(HALL);
    expect(result()).toBeNull();
  });

  it("SRV-RACE-03: a Reveal racing the close closes once (close first)", async () => {
    await pick(QUEST);
    const rnd = round();
    await both("q-go");
    await reveal("quest", rnd);
    await reveal("hall", rnd);
    expect(h.history()).toHaveLength(1);
    expect(stage()).toEqual(HALL);
    expect(result()).toBeNull();
  });
});

describe("maxSteps", () => {
  /** Loops forever, a gold per loop; at most two gotos per run. */
  const LOOP = game({
    ...common,
    id: "loop-game",
    title: "Loop",
    prompt: "",
    options: opts("a-go", "a-no"),
    script: {
      vars: { gold: 0 },
      maxSteps: 2,
      rules: [{ goto: "loop" }],
      scenes: [
        {
          ...common,
          id: "loop",
          title: "Loop",
          prompt: "",
          options: opts("l-go", "l-no"),
          script: { roll: 6, rules: [{ set: [["gold", "+", 1]], goto: "loop" }] },
        },
      ],
    },
  });

  it("SRV-GAME-07: past maxSteps the rule isn't applied and the round is revealed", async () => {
    await pick(LOOP);
    await both("a-go");
    rolls(3, 4, 5);
    await both("l-go");
    expect(script()).toEqual({ vars: { gold: 1, roll: 3 }, steps: 2 });
    const rnd = round();
    await both("l-go");
    expect(round()).toBe(rnd);
    expect(result()?.votes).toEqual({ p1: "l-go", p2: "l-go" });
    expect(script()).toEqual({ vars: { gold: 1, roll: 3 }, steps: 2 });
  });
});

describe("a game nobody plays", () => {
  /** Every scene starts its own countdown and counts silence as its default; it loops forever. */
  const IDLE = game({
    ...common,
    id: "idle-game",
    title: "Idle",
    prompt: "{n}",
    options: opts("i-a", "i-b"),
    defaultValue: "i-a",
    timer: { seconds: 3, autostart: true },
    script: {
      vars: { n: 0 },
      maxSteps: 50,
      rules: [{ goto: "spin" }],
      scenes: [
        {
          ...common,
          id: "spin",
          title: "Spin",
          prompt: "{n}",
          options: opts("s-a", "s-b"),
          defaultValue: "s-a",
          timer: { seconds: 3, autostart: true },
          script: { rules: [{ when: { all: "s-a" }, set: [["n", "+", 1]], goto: "spin" }] },
        },
      ],
    },
  });

  it("SRV-GAME-08: runs on alarms alone until maxSteps, then stops", async () => {
    await h.disconnect(bob.conn);
    await pick(IDLE);
    let alarms = 0;
    while (result() === null && alarms < 200) {
      await fireArmed();
      alarms++;
    }
    expect(alarms).toBe(51);
    expect(result()?.votes).toEqual({ p1: "s-a" });
    expect(script()).toEqual({ vars: { n: 49, roll: 0 }, steps: 50 });
    expect(h.history()).toHaveLength(51);
    expect(timer()).toEqual({ state: "idle", end: null });
    // Nothing left to run
    const alarm = h.storage.alarm;
    if (alarm !== null) {
      vi.setSystemTime(alarm);
      await h.fireAlarm();
    }
    expect(h.history()).toHaveLength(51);
  });
});

describe("kinds without a script", () => {
  const SIZE = {
    ...common,
    id: "size",
    title: "Size",
    prompt: "",
    options: opts("s", "l"),
    visibility: "hidden",
  };
  /** Timed, recorded, leading on: everyone saying yes → SIZE, else MOOD. */
  const GATE = parseKind({
    ...common,
    id: "gate",
    title: "Gate",
    prompt: "",
    options: opts("yes", "no"),
    defaultValue: "no",
    timer: { seconds: 30 },
    next: [{ when: { all: "yes" }, kind: SIZE }, { kind: { ...SIZE, id: "mood" } }],
  });

  it("SRV-GAME-09: `next` with a timer writes what it always did, and never the script key", async () => {
    expect(GATE).not.toBeNull();
    await pick(GATE);
    await h.clientWrite(() => {
      h.session.set("timerState", "running");
      h.session.set("timerEndTime", T0 + 30_000);
      h.session.set("timerRemainingOnPause", 0);
      h.session.set("settings", {});
    });
    await vote("p1", "yes");
    const changed = new Set<string>();
    h.session.observe((event) => {
      if (event.transaction.origin === "planning-poker-server") {
        for (const key of event.keysChanged) changed.add(key);
      }
    });
    await fireArmed();
    expect([...changed].sort()).toEqual([
      "round",
      "settings",
      "stage",
      "timerEndTime",
      "timerRemainingOnPause",
      "timerState",
    ]);
    expect(h.session.toJSON()).toEqual({
      kind: GATE,
      stage: GATE?.next?.[1]?.kind,
      settings: {},
      round: "uuid-2",
      timerState: "idle",
      timerEndTime: null,
      timerRemainingOnPause: 0,
    });
    expect(h.history()).toMatchObject([{ id: "uuid-1", kindId: "gate" }]);
    // The next kind has no countdown: nothing is started or armed for it
    expect(h.storage.alarm).toBeNull();
    await both("s");
    expect(h.session.has("script")).toBe(false);
  });
});

describe("randomInt", () => {
  it("SRV-RNG-01: draws 1..n and redraws the biased tail", () => {
    const draws = [2 ** 32 - 1, 2 ** 32 - 4, 11, 0, 2 ** 32 - 5];
    vi.spyOn(crypto, "getRandomValues").mockImplementation(((array: Uint32Array) => {
      array[0] = draws.shift() ?? 0;
      return array;
    }) as never);
    // 2^32 % 6 = 4: the last four values are redrawn
    expect(randomInt(6)).toBe(6); // 2^32-1 and 2^32-4 redrawn, then 11 → 11 % 6 + 1
    expect(randomInt(6)).toBe(1);
    expect(randomInt(6)).toBe(((2 ** 32 - 5) % 6) + 1);
    expect(draws).toEqual([]);
  });

  it("SRV-RNG-02: stays within 1..n with the real source", () => {
    for (const n of [1, 2, 6, 100]) {
      for (let i = 0; i < 200; i++) {
        const x = randomInt(n);
        expect(x >= 1 && x <= n && Number.isInteger(x)).toBe(true);
      }
    }
  });
});
