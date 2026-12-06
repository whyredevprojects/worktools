// Playing a game (kind-script.ts): scene form, script state and runScript's semantics.
import { describe, expect, it } from "vitest";
import {
  checkManifest,
  KIND_LIMITS,
  parseKind,
  type ResolvedKind,
  resolveKind,
  SCRIPT_MAX_STEPS,
} from "./kind";
import { roomKind, SCRIPTS_ENABLED } from "./kind-room";
import {
  initialScriptState,
  isGame,
  parseScriptState,
  rootScene,
  runScript,
  type ScriptState,
  sceneOf,
  scriptVars,
} from "./kind-script";

const options = (prefix: string, weights: number[] = []) =>
  ["a", "b", "c"].map((v, i) => ({
    value: `${prefix}-${v}`,
    label: v.toUpperCase(),
    ...(weights[i] !== undefined ? { weight: weights[i] } : {}),
  }));

const scene = (id: string, more: Record<string, unknown> = {}) => ({
  schema: 1,
  id,
  title: id,
  prompt: "",
  options: options(id, [1, 2, 6]),
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-person", stat: "none" },
  closeWhen: "all-answered",
  ...more,
});

/** A manifest as a room gets it. */
function resolved(raw: unknown): ResolvedKind {
  const checked = checkManifest(raw);
  if (checked.problems) throw new Error(checked.problems.join("; "));
  const kind = resolveKind(checked.kind, () => undefined);
  if (!kind) throw new Error("does not resolve");
  return kind;
}

/** A game whose root runs `rules` (on options r-a, r-b, r-c weighing 1, 2, 6). */
function game(rules: unknown[], script: Record<string, unknown> = {}): ResolvedKind {
  return resolved({
    ...scene("root"),
    options: options("r", [1, 2, 6]),
    prompt: "{x} {y}",
    script: {
      vars: { x: 10, y: -3 },
      scenes: [
        scene("one", { script: { roll: 6 } }),
        scene("two"),
        scene("end", { closeWhen: undefined }),
      ],
      ...(rules.length > 0 ? { rules } : {}),
      ...script,
    },
  });
}

const start = (g: ResolvedKind): ScriptState => initialScriptState(g);
/** An rng that must not be called. */
const noRng = (): number => {
  throw new Error("rng called");
};

/** The value of x after the root's rules ran with these ballots. */
function xAfter(rules: unknown[], ballots: string[] = [], vars: Record<string, number> = {}) {
  const g = game(rules);
  const state = { vars: { ...start(g).vars, ...vars }, steps: 0 };
  return runScript(g, g, state, ballots, noRng).state.vars["x"];
}

describe("games and scenes", () => {
  it("SCR-01: isGame: a kind whose script has scenes", () => {
    const g = game([{ goto: "one" }]);
    expect(isGame(g)).toBe(true);
    expect(isGame(sceneOf(g, "one") as ResolvedKind)).toBe(false);
    expect(isGame({ ...g, script: undefined })).toBe(false);
  });

  it("SCR-02: sceneOf gives a scene with only roll and rules; it round-trips through parseKind", () => {
    const g = game([{ goto: "one" }], { roll: 4, maxSteps: 9 });
    expect(sceneOf(g, "one")?.script).toEqual({ roll: 6 });
    expect(sceneOf(g, "two")?.script).toEqual({});
    expect(sceneOf(g, "attic")).toBeNull();
    const root = rootScene(g);
    expect(root.script).toEqual({ roll: 4, rules: [{ goto: "one" }] });
    expect(sceneOf(g, "root")).toEqual(root);
    for (const id of ["root", "one", "two", "end"]) {
      const stage = sceneOf(g, id);
      expect(parseKind(JSON.parse(JSON.stringify(stage))), id).toEqual(stage);
    }
    // A scene keeps the game's longer prompt and its variable placeholders
    const long = game([{ goto: "one" }]);
    const withPrompt = {
      ...long,
      script: {
        ...long.script,
        scenes: [{ ...long.script?.scenes?.[0], prompt: `${"x".repeat(200)} {x}` }],
      },
    };
    const stage = sceneOf(withPrompt as ResolvedKind, "one");
    expect(parseKind(JSON.parse(JSON.stringify(stage)))).toEqual(stage);
  });
});

describe("script state", () => {
  it("SCR-03: a fresh state: start values, roll 0, no steps", () => {
    expect(start(game([]))).toEqual({ vars: { x: 10, y: -3, roll: 0 }, steps: 0 });
  });

  it("SCR-04: parseScriptState keeps every declared variable and roll, and nothing else", () => {
    const g = game([]);
    expect(parseScriptState(g, { vars: { x: 2, roll: 5, z: 1 }, steps: 4 })).toEqual({
      vars: { x: 2, y: -3, roll: 5 },
      steps: 4,
    });
    expect(parseScriptState(g, { vars: { x: 1.5, y: 5_000_000, roll: "6" }, steps: -1 })).toEqual({
      vars: { x: 10, y: KIND_LIMITS.intMax, roll: 0 },
      steps: 0,
    });
    for (const raw of [undefined, null, 3, "x", [], { vars: [1] }, { vars: null, steps: "2" }]) {
      expect(parseScriptState(g, raw)).toEqual(start(g));
    }
  });

  it("SCR-05: scriptVars shows the start values until a stage is played", () => {
    const g = game([]);
    const stored = { vars: { x: 1, y: 2, roll: 3 }, steps: 1 };
    expect(scriptVars(g, undefined, stored)).toEqual({ x: 10, y: -3, roll: 0 });
    expect(scriptVars(g, null, stored)).toEqual({ x: 10, y: -3, roll: 0 });
    expect(scriptVars(g, sceneOf(g, "one"), stored)).toEqual({ x: 1, y: 2, roll: 3 });
    expect(Object.keys(scriptVars(g, undefined, stored))).toEqual(["x", "y", "roll"]);
  });
});

describe("runScript", () => {
  it("SCR-06: the first matching rule applies its sets and goes to its scene, one step on", () => {
    const g = game([
      { when: { any: "r-c" }, set: [["x", "=", 1]], goto: "two" },
      { set: [["x", "+", 5]], goto: "one" },
      { goto: "two" },
    ]);
    const { state, next } = runScript(g, g, start(g), ["r-a"], noRng);
    expect(state).toEqual({ vars: { x: 15, y: -3, roll: 0 }, steps: 1 });
    expect(next).toEqual(sceneOf(g, "one"));
  });

  it("SCR-07: no rule matches, or the rule has no goto: reveal (sets still apply, no step)", () => {
    const g = game([{ when: { all: "r-c" }, goto: "one" }]);
    expect(runScript(g, g, start(g), ["r-a"], noRng)).toEqual({ state: start(g), next: null });
    const h = game([{ set: [["y", "*", 2]] }]);
    expect(runScript(h, h, start(h), [], noRng)).toEqual({
      state: { vars: { x: 10, y: -6, roll: 0 }, steps: 0 },
      next: null,
    });
  });

  it("SCR-08: all / any over the ballots; all needs at least one", () => {
    const rule = (when: unknown) => [{ when, set: [["x", "=", 1]] }];
    expect(xAfter(rule({ all: "r-a" }), ["r-a", "r-a"])).toBe(1);
    expect(xAfter(rule({ all: "r-a" }), ["r-a", "r-b"])).toBe(10);
    expect(xAfter(rule({ all: "r-a" }), [])).toBe(10);
    expect(xAfter(rule({ any: "r-b" }), ["r-a", "r-b"])).toBe(1);
    expect(xAfter(rule({ any: "r-c" }), ["r-a", "r-b"])).toBe(10);
  });

  it("SCR-09: top: the sole most-chosen option; a tie or no ballots never match", () => {
    const rule = [{ when: { top: "r-a" }, set: [["x", "=", 1]] }];
    expect(xAfter(rule, ["r-a", "r-a", "r-b"])).toBe(1);
    expect(xAfter(rule, ["r-a"])).toBe(1);
    expect(xAfter(rule, ["r-a", "r-b"])).toBe(10);
    expect(xAfter(rule, ["r-a", "r-b", "r-b"])).toBe(10);
    expect(xAfter(rule, [])).toBe(10);
  });

  it("SCR-10: every comparison", () => {
    const cases: [string, number, boolean][] = [
      ["=", 10, true],
      ["=", 9, false],
      ["!=", 9, true],
      ["!=", 10, false],
      ["<", 11, true],
      ["<", 10, false],
      ["<=", 10, true],
      ["<=", 9, false],
      [">", 9, true],
      [">", 10, false],
      [">=", 10, true],
      [">=", 11, false],
    ];
    for (const [op, b, holds] of cases) {
      expect(xAfter([{ when: { is: ["x", op, b] }, set: [["x", "=", 1]] }]), `x ${op} ${b}`).toBe(
        holds ? 1 : 10,
      );
    }
  });

  it("SCR-11: every condition of a list must hold", () => {
    const rule = (when: unknown[]) => [{ when, set: [["x", "=", 1]] }];
    expect(xAfter(rule([{ is: ["x", ">", 0] }, { any: "r-a" }]), ["r-a"])).toBe(1);
    expect(xAfter(rule([{ is: ["x", ">", 0] }, { any: "r-b" }]), ["r-a"])).toBe(10);
  });

  it("SCR-12: every assignment, applied in order, integers only", () => {
    const set = (op: string, b: unknown, x = 10) => xAfter([{ set: [["x", op, b]] }], [], { x });
    expect(set("=", 7)).toBe(7);
    expect(set("+", 7)).toBe(17);
    expect(set("-", 7)).toBe(3);
    expect(set("*", -2)).toBe(-20);
    expect(set("/", 3)).toBe(3);
    expect(set("/", 3, -10)).toBe(-3); // toward zero
    expect(set("/", -4, 3)).toBe(0);
    expect(Object.is(set("/", -4, 3), -0)).toBe(false);
    expect(set("%", 3)).toBe(1);
    expect(set("%", 3, -10)).toBe(-1);
    expect(set("/", 0)).toBe(0);
    expect(set("%", 0)).toBe(0);
    expect(set("/", "y")).toBe(-3); // 10 / -3
    // In order: each set sees the ones before it
    expect(
      xAfter([
        {
          set: [
            ["x", "+", 1],
            ["x", "*", "x"],
            ["y", "=", "x"],
          ],
        },
      ]),
    ).toBe(121);
  });

  it("SCR-13: results are clamped to ±intMax", () => {
    const max = KIND_LIMITS.intMax;
    expect(xAfter([{ set: [["x", "*", max]] }], [], { x: max })).toBe(max);
    expect(xAfter([{ set: [["x", "-", max]] }], [], { x: -max })).toBe(-max);
    expect(xAfter([{ set: [["x", "+", 1]] }], [], { x: max })).toBe(max);
  });

  it("SCR-14: votes, count.<value> and the rounded mean of the ballots", () => {
    const ballots = ["r-a", "r-c", "r-c", "r-b"];
    expect(xAfter([{ set: [["x", "=", "votes"]] }], ballots)).toBe(4);
    expect(xAfter([{ set: [["x", "=", "count.r-c"]] }], ballots)).toBe(2);
    expect(xAfter([{ set: [["x", "=", "count.r-b"]] }], [])).toBe(0);
    // (1 + 6 + 6 + 2) / 4 = 3.75
    expect(xAfter([{ set: [["x", "=", "mean"]] }], ballots)).toBe(4);
    // (1 + 2) / 2 = 1.5 rounds up
    expect(xAfter([{ set: [["x", "=", "mean"]] }], ["r-a", "r-b"])).toBe(2);
    expect(xAfter([{ set: [["x", "=", "mean"]] }], [])).toBe(0);
    // Ballots that aren't options count as votes, never for the mean
    expect(xAfter([{ set: [["x", "=", "mean"]] }], ["r-c", "zz"])).toBe(6);
    expect(xAfter([{ set: [["x", "=", "votes"]] }], ["r-c", "zz"])).toBe(2);
  });

  it("SCR-14b: all, any and top never match without ballots", () => {
    for (const when of [{ all: "r-a" }, { any: "r-a" }, { top: "r-a" }]) {
      expect(xAfter([{ when, set: [["x", "=", 1]] }], []), JSON.stringify(when)).toBe(10);
    }
  });

  it("SCR-15: roll draws 1..N before the rules; without it, roll keeps its last value", () => {
    const g = game([{ when: { is: ["roll", "=", 6] }, set: [["x", "=", "roll"]], goto: "one" }]);
    const asked: number[] = [];
    const one = sceneOf(g, "one") as ResolvedKind;
    const { state } = runScript(g, one, start(g), [], (n) => {
      asked.push(n);
      return n;
    });
    expect(asked).toEqual([6]);
    expect(state.vars["roll"]).toBe(6);
    // The root has no roll: the 6 stays, and its rule sees it
    const after = runScript(g, g, state, [], noRng);
    expect(after.state.vars).toEqual({ x: 6, y: -3, roll: 6 });
    expect(after.next).toEqual(one);
    // An rng out of range is held to 1..N
    expect(runScript(g, one, start(g), [], () => 99).state.vars["roll"]).toBe(6);
    expect(runScript(g, one, start(g), [], () => 0).state.vars["roll"]).toBe(1);
  });

  it("SCR-16: past maxSteps the rule isn't applied: state unchanged, the round is revealed", () => {
    const g = game([{ set: [["x", "+", 1]], goto: "two" }], { maxSteps: 2 });
    const two = sceneOf(g, "two");
    expect(runScript(g, g, { ...start(g), steps: 1 }, [], noRng)).toEqual({
      state: { vars: { x: 11, y: -3, roll: 0 }, steps: 2 },
      next: two,
    });
    const done = { vars: { x: 11, y: -3, roll: 4 }, steps: 2 };
    expect(runScript(g, g, done, [], noRng)).toEqual({ state: done, next: null });
    // Not even the roll is drawn into it
    const one = sceneOf(g, "one") as ResolvedKind;
    const rolled = runScript(
      g,
      { ...one, script: { roll: 6, rules: [{ goto: "two" }] } },
      done,
      [],
      () => 6,
    );
    expect(rolled).toEqual({ state: done, next: null });
    // A rule without goto still applies its sets then
    const k = game([{ set: [["x", "+", 1]] }], { maxSteps: 1 });
    expect(runScript(k, k, { ...start(k), steps: 1 }, [], noRng).state.vars["x"]).toBe(11);
    // Left out: SCRIPT_MAX_STEPS
    const h = game([{ goto: "two" }]);
    expect(runScript(h, h, { ...start(h), steps: SCRIPT_MAX_STEPS - 1 }, [], noRng).next).toEqual(
      sceneOf(h, "two"),
    );
    expect(runScript(h, h, { ...start(h), steps: SCRIPT_MAX_STEPS }, [], noRng).next).toBeNull();
  });

  it("SCR-17: a scene's own rules run (stage in scene form); a self-loop is a move", () => {
    const g = resolved({
      ...scene("root"),
      script: {
        vars: { hp: 2 },
        scenes: [
          scene("fight", {
            script: {
              rules: [{ when: { is: ["hp", ">", 0] }, set: [["hp", "-", 1]], goto: "fight" }],
            },
          }),
        ],
        rules: [{ goto: "fight" }],
      },
    });
    const fight = JSON.parse(JSON.stringify(sceneOf(g, "fight")));
    const stage = parseKind(fight) as ResolvedKind;
    let run = runScript(g, g, start(g), [], noRng);
    expect(run.next).toEqual(stage);
    run = runScript(g, stage, run.state, [], noRng);
    expect(run).toEqual({ state: { vars: { hp: 1, roll: 0 }, steps: 2 }, next: stage });
    run = runScript(g, stage, run.state, [], noRng);
    run = runScript(g, stage, run.state, [], noRng);
    expect(run).toEqual({ state: { vars: { hp: 0, roll: 0 }, steps: 3 }, next: null });
  });

  it("SCR-18: a fresh state starts the game over; the input state is never changed", () => {
    const g = game([{ set: [["x", "+", 1]], goto: "one" }]);
    const stored = Object.freeze({ vars: Object.freeze({ x: 50, y: 0, roll: 4 }), steps: 7 });
    expect(runScript(g, g, stored, [], noRng).state).toEqual({
      vars: { x: 51, y: 0, roll: 4 },
      steps: 8,
    });
    expect(runScript(g, g, initialScriptState(g), [], noRng).state).toEqual({
      vars: { x: 11, y: -3, roll: 0 },
      steps: 1,
    });
  });

  it("SCR-19: a stale stage's names the game doesn't know change nothing", () => {
    const g = game([{ goto: "one" }]);
    const stale = parseKind({
      ...scene("one"),
      script: {
        rules: [
          {
            set: [
              ["mana", "=", 3],
              ["x", "=", "gold"],
            ],
            goto: "attic",
          },
        ],
      },
    }) as ResolvedKind;
    expect(runScript(g, stale, start(g), [], noRng)).toEqual({
      state: { vars: { x: 0, y: -3, roll: 0 }, steps: 0 },
      next: null,
    });
  });
});

describe("SCRIPTS_ENABLED", () => {
  it("SCR-20: off, a room refuses every kind with a script, and nothing else", () => {
    const g = JSON.parse(JSON.stringify(game([{ goto: "one" }])));
    const stage = JSON.parse(JSON.stringify(sceneOf(g, "two")));
    expect(SCRIPTS_ENABLED).toBe(true);
    expect(roomKind(g)).toEqual(g);
    expect(roomKind(stage)).toEqual(stage);
    expect(roomKind(g, false)).toBeNull();
    expect(roomKind(stage, false)).toBeNull();
    const plain = scene("plain");
    expect(roomKind(plain, false)).toEqual(roomKind(plain));
    expect(roomKind(plain, false)).not.toBeNull();
  });
});
