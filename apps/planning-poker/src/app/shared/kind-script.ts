// Playing a game: a kind whose `script` has `scenes` (docs/planning-poker/scripted-kinds.md).
// Pure functions over the kind contract (kind.ts), shared by the Durable Object, which runs a
// scene's script when it closes the scene's round, and the Angular client, which shows the
// variables. Keep it free of Angular / browser-only imports.
import {
  type CompareOp,
  KIND_LIMITS,
  type KindScript,
  type ResolvedKind,
  SCRIPT_MAX_STEPS,
  type ScriptCondition,
  type ScriptOperand,
  type SetOp,
} from "./kind";

/** A game: a kind whose `script` has `scenes`. Its root is its first scene. */
export function isGame(kind: ResolvedKind): boolean {
  return kind.script?.scenes !== undefined;
}

/** A scene's script as a stored stage carries it: `roll` and `rules` only. */
function sceneScript(script: KindScript | undefined): KindScript {
  const { roll, rules } = script ?? {};
  return { ...(roll !== undefined ? { roll } : {}), ...(rules ? { rules } : {}) };
}

/**
 * The game's root in scene form: the root without `vars`, `scenes`, `maxSteps` and `show`, as the
 * `stage` key would hold it. (A room plays the root while `stage` is unset; this is for code
 * that wants every scene in one form.)
 */
export function rootScene(game: ResolvedKind): ResolvedKind {
  return { ...game, script: sceneScript(game.script) };
}

/**
 * The scene `id` of `game` in scene form (what the server writes to `stage`): the scene with a
 * `script` holding only its `roll` and `rules`, always present (`{}` when it has neither) so that
 * `parseKind` reads it as a game's scene (longer prompt, variable placeholders). The root's id
 * gives `rootScene`. Null when the game has no such scene.
 */
export function sceneOf(game: ResolvedKind, id: string): ResolvedKind | null {
  if (id === game.id) return rootScene(game);
  const scene = game.script?.scenes?.find((s) => s.id === id);
  return scene ? { ...scene, script: sceneScript(scene.script) } : null;
}

/**
 * A game's running state (the `script` session key, `SCRIPT_KEY` in kind-room.ts): every
 * declared variable plus `roll`, and the gotos taken since the game last started fresh.
 */
export interface ScriptState {
  readonly vars: Readonly<Record<string, number>>;
  readonly steps: number;
}

const clamp = (n: number): number =>
  Math.max(-KIND_LIMITS.intMax, Math.min(KIND_LIMITS.intMax, n)) + 0; // + 0: no -0

const isWhole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/** The state a game starts from: its declared start values, `roll` 0, no steps. */
export function initialScriptState(game: ResolvedKind): ScriptState {
  return { vars: { ...game.script?.vars, roll: 0 }, steps: 0 };
}

/**
 * The stored `script` key as the state of `game`: every declared variable (missing or not a
 * whole number → its start value; out of range → clamped) and `roll`; unknown names dropped.
 */
export function parseScriptState(game: ResolvedKind, raw: unknown): ScriptState {
  const initial = initialScriptState(game);
  const record = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
  const stored: unknown = (record as Record<string, unknown>)["vars"];
  const storedVars =
    typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  const vars: Record<string, number> = {};
  for (const [name, start] of Object.entries(initial.vars)) {
    const value = Object.hasOwn(storedVars, name) ? storedVars[name] : undefined;
    vars[name] = isWhole(value) ? clamp(value) : start;
  }
  const steps: unknown = (record as Record<string, unknown>)["steps"];
  return { vars, steps: isWhole(steps) && steps > 0 ? Math.min(steps, KIND_LIMITS.maxSteps) : 0 };
}

/**
 * The variables to show while `game` is played (declared ones in their order, then `roll`):
 * the start values while `stageRaw` (the stored `stage`) is unset, as the server starts fresh
 * then; else the stored `script` key (`raw`).
 */
export function scriptVars(
  game: ResolvedKind,
  stageRaw: unknown,
  raw: unknown,
): Readonly<Record<string, number>> {
  const fresh = stageRaw === undefined || stageRaw === null;
  return (fresh ? initialScriptState(game) : parseScriptState(game, raw)).vars;
}

/** One badge of a game's state, as the room shows it. */
export interface HudItem {
  readonly name: string;
  readonly value: number;
}

/**
 * What the room shows of a game's state (`vars` as `scriptVars` gives them): the names of the
 * game's `script.show` in its order, or every variable then `roll`. A roll shows only once there
 * was one (it is 0 before).
 */
export function hudItems(game: ResolvedKind, vars: Readonly<Record<string, number>>): HudItem[] {
  const names = game.script?.show ?? [...Object.keys(game.script?.vars ?? {}), "roll"];
  return names.flatMap((name) => {
    const value = vars[name];
    if (value === undefined || (name === "roll" && value === 0)) return [];
    return [{ name, value }];
  });
}

/** What the conditions and operands read about the round's ballots. */
interface Tally {
  readonly ballots: readonly string[];
  readonly count: (value: string) => number;
  readonly mean: number;
}

function tally(scene: ResolvedKind, ballots: readonly string[]): Tally {
  const options = "fromSetting" in scene.options ? [] : scene.options;
  const count = (value: string): number => ballots.filter((b) => b === value).length;
  const weights = ballots.flatMap((b) => options.find((o) => o.value === b)?.weight ?? []);
  const mean =
    weights.length === 0
      ? 0
      : clamp(Math.round(weights.reduce((a, b) => a + b, 0) / weights.length));
  return { ballots, count, mean };
}

function operandValue(operand: ScriptOperand, vars: Record<string, number>, t: Tally): number {
  if (typeof operand === "number") return operand;
  if (Object.hasOwn(vars, operand)) return vars[operand] ?? 0;
  if (operand === "votes") return t.ballots.length;
  if (operand === "mean") return t.mean;
  if (operand.startsWith("count.")) return t.count(operand.slice("count.".length));
  return 0;
}

function compare(a: number, op: CompareOp, b: number): boolean {
  switch (op) {
    case "=":
      return a === b;
    case "!=":
      return a !== b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
  }
}

function apply(a: number, op: SetOp, b: number): number {
  switch (op) {
    case "=":
      return clamp(b);
    case "+":
      return clamp(a + b);
    case "-":
      return clamp(a - b);
    case "*":
      return clamp(a * b);
    case "/":
      return b === 0 ? 0 : clamp(Math.trunc(a / b));
    case "%":
      return b === 0 ? 0 : clamp(a % b);
  }
}

function holds(
  condition: ScriptCondition,
  scene: ResolvedKind,
  vars: Record<string, number>,
  t: Tally,
): boolean {
  if ("all" in condition) {
    return t.ballots.length > 0 && t.ballots.every((b) => b === condition.all);
  }
  if ("any" in condition) return t.ballots.includes(condition.any);
  if ("top" in condition) {
    const options = "fromSetting" in scene.options ? [] : scene.options;
    const top = t.count(condition.top);
    return top > 0 && options.every((o) => o.value === condition.top || t.count(o.value) < top);
  }
  const [a, op, b] = condition.is;
  return compare(operandValue(a, vars, t), op, operandValue(b, vars, t));
}

/**
 * Runs `scene`'s script after the server closed its round on its own (never on Reveal):
 * 1. With `roll`, draws `rng(roll)` (1..roll) into the variable `roll`.
 * 2. Picks the first rule whose conditions all hold over `ballots` (the round's ballots, with
 *    `defaultValue` filled in for voters who didn't answer) and the variables. `all`, `any` and
 *    `top` never hold without ballots; `mean` is the weighted mean rounded with `Math.round`.
 * 3. A rule with a `goto` when the game's `maxSteps` gotos were already taken: nothing at all is
 *    applied (not even the roll); returns `state` as it was and `next` null (reveal).
 * 4. Applies its `set`s in order (integers; `/` truncates; `/` and `%` by 0 give 0; clamped).
 * 5. Its `goto`: `steps + 1`, and the target scene in scene form.
 * `next` is null (reveal the round: the game ends there) when no rule matches, the rule has no
 * `goto` (its sets still apply), `maxSteps` is reached or the target doesn't exist. `state` is
 * the state to store either way. `scene` is the kind being played (the game itself while `stage` is unset, else the stage);
 * `state` the stored one, or `initialScriptState(game)` when the round was played with `stage`
 * unset (a fresh start). `rng(n)` returns a whole number from 1 to n (the server's
 * `crypto.getRandomValues`; tests pass a fixed one).
 */
export function runScript(
  game: ResolvedKind,
  scene: ResolvedKind,
  state: ScriptState,
  ballots: readonly string[],
  rng: (n: number) => number,
): { state: ScriptState; next: ResolvedKind | null } {
  const vars: Record<string, number> = { ...state.vars };
  const script = scene.script ?? {};
  if (script.roll !== undefined) {
    const drawn = Math.trunc(rng(script.roll));
    vars["roll"] = Math.max(1, Math.min(script.roll, Number.isFinite(drawn) ? drawn : 1));
  }
  const t = tally(scene, ballots);
  const rule = (script.rules ?? []).find((r) =>
    (r.when ?? []).every((condition) => holds(condition, scene, vars, t)),
  );
  const maxSteps = game.script?.maxSteps ?? SCRIPT_MAX_STEPS;
  // Past maxSteps the rule isn't applied at all: the state stays as it was, the round is revealed
  if (rule?.goto !== undefined && state.steps >= maxSteps) return { state, next: null };
  for (const [name, op, operand] of rule?.set ?? []) {
    // Only declared variables (a stage from another version of the game may name others)
    if (name === "roll" || !Object.hasOwn(game.script?.vars ?? {}, name)) continue;
    vars[name] = apply(vars[name] ?? 0, op, operandValue(operand, vars, t));
  }
  const target = rule?.goto;
  const next = target !== undefined ? sceneOf(game, target) : null;
  // The root isn't a goto target (the check refuses it); a stale stage might still name it
  const moved = next && target !== game.id ? next : null;
  return { state: { vars, steps: moved ? state.steps + 1 : state.steps }, next: moved };
}
