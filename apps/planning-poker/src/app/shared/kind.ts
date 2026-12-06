// A voting kind: what people choose between, how the choices are shown and summed up, and what
// happens when the round closes. A kind is data (schema 1): core kinds live in
// src/app/kinds/core, plugin kinds in apps/planning-poker/plugins/<id>/kind.json.
//
// Shared by the Angular client, the Durable Object (party/server.ts) and
// scripts/check-plugins.ts, which Node runs as it is: keep this file free of imports and of
// anything but erasable TypeScript syntax.

/** A kind's stable identity. History and `next` rules refer to it; the title is free to change. */
export const KIND_ID = /^[a-z][a-z0-9-]{1,31}$/;

/**
 * The start of a saved voting type's id (`custom-` + 20 hex characters, `CUSTOM_KIND_ID` in
 * team-api.ts). No plugin folder and no manifest id may start with it, so a saved type can never
 * collide with a core, plugin or other person's kind.
 */
export const CUSTOM_KIND_PREFIX = "custom-";

export const KIND_LIMITS = {
  title: 40,
  prompt: 120,
  options: 24,
  /** A vote value, and so also an option typed into a `list` setting. */
  value: 40,
  label: 40,
  icon: 8,
  settings: 6,
  /** A `text` or `url` setting's value. */
  text: 200,
  rules: 4,
  /** How deep `next` may nest once the kinds it names are inlined. */
  depth: 3,
  /** A manifest (`kind.json`), in bytes. */
  bytes: 4096,
  /** Plugin kinds in the plugins folder. */
  kinds: 24,
  /** A `timer`'s length, in whole seconds. */
  timerMin: 10,
  timerMax: 600,
  /** A `timer` with `autostart`: its shortest length, in whole seconds. */
  autostartMin: 3,
  // Scripted kinds (games, docs/planning-poker/scripted-kinds.md)
  /** A game's `script.scenes`. */
  scenes: 40,
  /** A game's `script.vars`. */
  vars: 8,
  /** A scene's `script.rules`. */
  scriptRules: 8,
  /** Conditions in one rule's `when`. */
  conditions: 4,
  /** Assignments in one rule's `set`. */
  sets: 4,
  /** Every number a script holds or computes stays within ±intMax. */
  intMax: 1_000_000,
  /** A game's `script.maxSteps` (gotos per run); SCRIPT_MAX_STEPS when left out. */
  maxSteps: 1000,
  /** A `script.roll`: draws 1..N, N from 2 to rollMax. */
  rollMax: 100,
  /** A prompt in a game (root and scenes), instead of `prompt`. */
  scenePrompt: 300,
  /**
   * A game's manifest, in bytes of its minified JSON (`JSON.stringify`), instead of `bytes`,
   * which counts the file (or the canonical text) as it is.
   */
  gameBytes: 32 * 1024,
} as const;

/** A game's `maxSteps` when it doesn't say. */
export const SCRIPT_MAX_STEPS = 300;

/** Names a script reads but no variable may take (see `ScriptOperand`). */
export const SCRIPT_RESERVED = ["roll", "votes", "mean", "count"] as const;

/** One field of the form the room fills in for a round. */
export type SettingField =
  | {
      readonly key: string;
      readonly label: string;
      readonly type: "text" | "url";
      /** Without it the round can't be voted on until the field is filled in. */
      readonly optional?: boolean;
      readonly placeholder?: string;
    }
  | {
      readonly key: string;
      readonly label: string;
      /** A list of short texts; the round needs at least `min` of them. */
      readonly type: "list";
      readonly min: number;
      readonly max: number;
    }
  | { readonly key: string; readonly label: string; readonly type: "checkbox" };

export type SettingValue = string | boolean | readonly string[];
export type Settings = Readonly<Record<string, SettingValue>>;

export interface KindOption {
  /** The stored vote. Unique within the kind; never reuse one for a different meaning. */
  readonly value: string;
  readonly label: string;
  /** An emoji, shown before the label. */
  readonly icon?: string;
  /** Counts toward the mean. Left out, the option is excluded from it ("?", "not sure"). */
  readonly weight?: number;
}

/** After a round the server closed: the first rule that matches decides what is played next. */
export interface NextRule<Ref> {
  /** Every vote, or at least one, is this value. Left out, the rule always matches. */
  readonly when?: { readonly all: string } | { readonly any: string };
  readonly kind: Ref;
}

/** When the server closes a round on its own (see `KindDef.closeWhen`). */
export type CloseWhen = "all-answered" | { readonly all: string };

/**
 * A kind. `Ref` is how `next` names a kind: its id in a manifest, the whole definition once
 * resolved (what a room stores, so every client and the server play the same rules whatever
 * version they run).
 */
export interface KindDef<Ref = string> {
  readonly schema: 1;
  readonly id: string;
  readonly title: string;
  /** Shown above the ballot; may be empty. `{key}` stands for the `text` setting `key`. */
  readonly prompt: string;
  readonly settings?: readonly SettingField[];
  /** Fixed, or whatever the room typed into a `list` setting. */
  readonly options: readonly KindOption[] | { readonly fromSetting: string };
  /** `cards` suit labels of a few characters; `radios` anything longer. */
  readonly ballot: "cards" | "radios";
  /** Cards only: choosing the chosen card again takes the vote back. */
  readonly reclickClears?: boolean;
  /** Counted, when the round is revealed, for everyone present who hasn't chosen. */
  readonly defaultValue?: string;
  /** `hidden`: votes show when the round closes. `live`: as they are cast. */
  readonly visibility: "hidden" | "live";
  /** Never say who voted what, while this `checkbox` setting is ticked. */
  readonly anonymous?: { readonly whenSetting: string };
  readonly results: {
    /** `per-option` adds a count (and the voters) per option to the per-person list. */
    readonly layout: "per-person" | "per-option";
    readonly stat: "mean" | "mode" | "none";
    /** Confetti when at least two counted votes all agree. */
    readonly celebrate?: "unanimous";
  };
  /**
   * The server closes the round once everyone present has chosen (`all-answered`), or has
   * chosen this one option (`{ all }`). Left out: someone reveals.
   */
  readonly closeWhen?: CloseWhen;
  /**
   * Only with `closeWhen`. The ballot stays locked until someone starts the countdown; when it
   * runs out the server closes the round, counting `defaultValue` for whoever hasn't chosen.
   */
  readonly timer?: {
    readonly seconds: number;
    /**
     * The server starts the countdown itself as soon as the round is being voted on and someone
     * is connected. `seconds` may then be as short as KIND_LIMITS.autostartMin.
     */
    readonly autostart?: true;
  };
  /** `false`: the round never reaches the history. */
  readonly record?: false;
  /** Only with `closeWhen`. No rule matches: the round is revealed as usual. */
  readonly next?: readonly NextRule<Ref>[];
  /**
   * Makes the kind a game, or a scene of one (docs/planning-poker/scripted-kinds.md). A kind
   * with `script` never has `next`.
   */
  readonly script?: KindScript;
}

export type ResolvedKind = KindDef<ResolvedKind>;

// --- Scripts (games) ----------------------------------------------------------------------

/**
 * A scene of a game: a complete kind that can't have `next` (hence `never`), and whose own
 * `script` holds only `roll` and `rules`.
 */
export type SceneDef = KindDef<never>;

/**
 * An integer (within ±KIND_LIMITS.intMax) or a name: a declared variable, `roll` (the last roll,
 * 0 before any), `votes` (ballots counted), `mean` (their weighted mean, rounded; 0 when none)
 * or `count.<value>` (ballots for that fixed option of the scene).
 */
export type ScriptOperand = number | string;
export type CompareOp = "=" | "!=" | "<" | "<=" | ">" | ">=";
/** `/` truncates toward zero; `/` and `%` by 0 give 0. Results are clamped to ±intMax. */
export type SetOp = "=" | "+" | "-" | "*" | "/" | "%";
export const COMPARE_OPS: readonly CompareOp[] = ["=", "!=", "<", "<=", ">", ">="];
export const SET_OPS: readonly SetOp[] = ["=", "+", "-", "*", "/", "%"];

/** Over the round's ballots (`all`, `any`, `top`: a fixed option of the scene), or a comparison. */
export type ScriptCondition =
  | { readonly all: string }
  | { readonly any: string }
  /** That option alone is the most chosen (a tie never matches). */
  | { readonly top: string }
  | { readonly is: readonly [ScriptOperand, CompareOp, ScriptOperand] };

/** `[variable, op, operand]`: the variable becomes `variable op operand`. */
export type ScriptSet = readonly [string, SetOp, ScriptOperand];

export interface ScriptRule {
  /** Every condition holds (a manifest may give one alone; it is stored as a list). Left out: always. */
  readonly when?: readonly ScriptCondition[];
  /** Applied in order when the rule matches. */
  readonly set?: readonly ScriptSet[];
  /** A scene of the game (never the root). Left out: the round is revealed; the game ends. */
  readonly goto?: string;
}

/**
 * A kind's `script`. A game's root has `scenes` (and may have `vars`, `maxSteps`); every scene,
 * root included, may have `roll` and `rules`. A kind whose script has no `scenes` is a scene
 * on its own ("scene form", how a room stores the scene being played).
 */
export interface KindScript {
  /** Root only: the variables and their start values (integers). */
  readonly vars?: Readonly<Record<string, number>>;
  /** Root only: the other scenes. Their ids are local to the game. */
  readonly scenes?: readonly SceneDef[];
  /** Root only: gotos per run of the game; SCRIPT_MAX_STEPS when left out. */
  readonly maxSteps?: number;
  /**
   * Root only: what the room shows of the game's state, in order: variables and `roll`. Left
   * out: every variable, then the last roll.
   */
  readonly show?: readonly string[];
  /** At close, before the rules: draw 1..roll into the variable `roll`. */
  readonly roll?: number;
  /** Needs `closeWhen`. The first rule that matches is applied. */
  readonly rules?: readonly ScriptRule[];
}

export interface Summary {
  /** The result on its own ("5.3", "🟢 Fits"); empty when there is none. */
  readonly outcome: string;
  /** One line for the action bar and the history ("Avg: 5.3", "🟢 Fits (3 of 5)"). */
  readonly line: string;
  readonly celebrate: boolean;
}

// --- Reading untrusted data ---------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isText = (v: unknown, max: number, min = 1): v is string =>
  typeof v === "string" && v.length >= min && v.length <= max && v === v.trim();

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const SETTING_KEY = /^[a-z][a-zA-Z0-9]{0,23}$/;
const PLACEHOLDER = /\{([^{}]*)\}/g;
/** Every key a kind may have, by where it goes. A manifest with any other is refused. */
export const KIND_KEYS = {
  kind: [
    "schema",
    "id",
    "title",
    "prompt",
    "settings",
    "options",
    "ballot",
    "reclickClears",
    "defaultValue",
    "visibility",
    "anonymous",
    "results",
    "closeWhen",
    "timer",
    "record",
    "next",
    "script",
  ],
  setting: ["key", "label", "type", "optional", "placeholder", "min", "max"],
  option: ["value", "label", "icon", "weight"],
  typedOptions: ["fromSetting"],
  anonymous: ["whenSetting"],
  results: ["layout", "stat", "celebrate"],
  rule: ["when", "kind"],
  when: ["all", "any"],
  closeWhen: ["all"],
  timer: ["seconds", "autostart"],
  script: ["vars", "scenes", "maxSteps", "show", "roll", "rules"],
  scriptRule: ["when", "set", "goto"],
  scriptCondition: ["all", "any", "top", "is"],
};

type RefReader<Ref> = (raw: unknown, at: string, problems: string[]) => Ref | null;

/**
 * The names a game's scripts may use. `null`: not known here (a scene read on its own, as a
 * room stores the scene being played): any well-formed name passes.
 */
interface ScriptScope {
  readonly vars: ReadonlySet<string> | null;
  readonly scenes: ReadonlySet<string> | null;
}

const UNKNOWN_SCOPE: ScriptScope = { vars: null, scenes: null };
const isInt = (v: unknown): v is number =>
  isNumber(v) && Number.isInteger(v) && Math.abs(v) <= KIND_LIMITS.intMax;
const isReserved = (name: string): boolean => (SCRIPT_RESERVED as readonly string[]).includes(name);
const ROOT_ONLY = ["vars", "scenes", "maxSteps", "show"] as const;

/** A scene can't have `next`: what its rules would name. */
const noRef: RefReader<never> = (_, at, found) => {
  found.push(`${at}: a scene can't have "next"`);
  return null;
};

/**
 * Reads a kind, adding what is wrong with it to `problems`; the result is only to be used when
 * nothing was added. `strict` (manifests) also refuses keys the schema doesn't know. `scene`:
 * the kind is one of a game's `script.scenes`, read with the game's names.
 */
function read<Ref>(
  raw: unknown,
  readRef: RefReader<Ref>,
  strict: boolean,
  problems: string[],
  at = "",
  scene?: ScriptScope,
): KindDef<Ref> | null {
  const say = (message: string): void => {
    problems.push(at + message);
  };
  if (!isRecord(raw)) {
    say("the kind must be an object");
    return null;
  }
  /** `value` as an object with nothing but `keys` (others are reported when strict). */
  const fields = (value: unknown, where: string, keys: string[]): Record<string, unknown> => {
    if (!isRecord(value)) {
      say(`${where} must be an object`);
      return {};
    }
    for (const key of strict ? Object.keys(value) : []) {
      if (!keys.includes(key)) say(`${where} has an unknown key "${key}"`);
    }
    return value;
  };
  const items = (value: unknown, where: string, min: number, max: number): unknown[] => {
    if (Array.isArray(value) && value.length >= min && value.length <= max) return value;
    say(`${where} must be a list of ${min} to ${max}`);
    return [];
  };

  fields(raw, "the kind", KIND_KEYS.kind);
  if (raw["schema"] !== 1) say('"schema" must be 1');
  const { id, title, prompt } = raw;
  // A game, or a scene of one: its variables and scenes, before the prompt names them
  const rawScript = raw["script"];
  const script = rawScript === undefined ? {} : fields(rawScript, '"script"', KIND_KEYS.script);
  const inGame = scene !== undefined || rawScript !== undefined;
  const isRoot = scene === undefined && script["scenes"] !== undefined;
  let vars: Record<string, number> | undefined;
  const sceneIds = new Set<string>();
  if (isRoot) {
    if (script["vars"] !== undefined) {
      vars = {};
      const rawVars = isRecord(script["vars"]) ? script["vars"] : {};
      const count = Object.keys(rawVars).length;
      if (!isRecord(script["vars"]) || count < 1 || count > KIND_LIMITS.vars) {
        say(`"script.vars" must be an object of 1 to ${KIND_LIMITS.vars} variables`);
      }
      for (const [name, value] of Object.entries(rawVars)) {
        if (!SETTING_KEY.test(name)) {
          say(`script.vars: "${name}" must be a short camelCase name`);
        } else if (isReserved(name)) {
          say(`script.vars: "${name}" is a reserved name (${SCRIPT_RESERVED.join(", ")})`);
        } else if (!isInt(value)) {
          say(
            `script.vars.${name} must be a whole number within ±${KIND_LIMITS.intMax} (its start value)`,
          );
        } else {
          vars[name] = value;
        }
      }
    }
    const rawScenes = Array.isArray(script["scenes"]) ? script["scenes"] : [];
    for (const item of rawScenes) {
      const sceneId = isRecord(item) ? item["id"] : undefined;
      if (typeof sceneId === "string" && KIND_ID.test(sceneId)) sceneIds.add(sceneId);
    }
    if (typeof id === "string") sceneIds.delete(id);
  } else {
    for (const key of ROOT_ONLY) {
      if (script[key] === undefined) continue;
      if (scene) say(`"script.${key}": only the game itself (not a scene) may have it`);
      else say(`"script.${key}" needs "script.scenes"`);
    }
    if (rawScript !== undefined && strict && !scene) {
      say('"script" needs "scenes": a script makes the kind a game');
    }
  }
  const scope: ScriptScope =
    scene ??
    (isRoot ? { vars: new Set(Object.keys(vars ?? {})), scenes: sceneIds } : UNKNOWN_SCOPE);
  /** A variable a `set` may change, or a prompt name (well-formed when the scope doesn't know). */
  const isVar = (name: string): boolean =>
    scope.vars ? scope.vars.has(name) : SETTING_KEY.test(name) && !isReserved(name);

  if (typeof id !== "string" || !KIND_ID.test(id)) {
    say('"id" must be 2 to 32 lowercase letters, digits or dashes, starting with a letter');
  }
  if (!isText(title, KIND_LIMITS.title))
    say(`"title" must be 1 to ${KIND_LIMITS.title} characters`);
  const promptMax = inGame ? KIND_LIMITS.scenePrompt : KIND_LIMITS.prompt;
  if (!isText(prompt, promptMax, 0)) {
    say(`"prompt" must be a text of up to ${promptMax} characters (it may be empty)`);
  }

  const settings: SettingField[] = [];
  const rawSettings =
    raw["settings"] === undefined
      ? []
      : items(raw["settings"], '"settings"', 1, KIND_LIMITS.settings);
  for (const [i, item] of rawSettings.entries()) {
    const where = `settings[${i}]`;
    const { key, label, type, optional, placeholder, min, max } = fields(
      item,
      where,
      KIND_KEYS.setting,
    );
    if (typeof key !== "string" || !SETTING_KEY.test(key)) {
      say(`${where}.key must be a short camelCase name`);
    } else if (settings.some((s) => s.key === key)) {
      say(`setting "${key}" appears twice`);
    } else if (!isText(label, KIND_LIMITS.label)) {
      say(`${where}.label must be 1 to ${KIND_LIMITS.label} characters`);
    } else if (type === "checkbox") {
      settings.push({ key, label, type });
    } else if (type === "list") {
      const whole =
        isNumber(min) && isNumber(max) && Number.isInteger(min) && Number.isInteger(max);
      if (whole && min >= 1 && max >= min && max <= KIND_LIMITS.options) {
        settings.push({ key, label, type, min, max });
      } else {
        say(`${where} needs whole numbers 1 ≤ min ≤ max ≤ ${KIND_LIMITS.options}`);
      }
    } else if (type === "text" || type === "url") {
      if (optional !== undefined && typeof optional !== "boolean") {
        say(`${where}.optional must be true or false`);
      }
      if (placeholder !== undefined && !isText(placeholder, KIND_LIMITS.label)) {
        say(`${where}.placeholder must be 1 to ${KIND_LIMITS.label} characters`);
      }
      settings.push({
        key,
        label,
        type,
        ...(optional === true ? { optional } : {}),
        ...(isText(placeholder, KIND_LIMITS.label) ? { placeholder } : {}),
      });
    } else {
      say(`${where}.type must be "text", "url", "list" or "checkbox"`);
    }
  }
  const hasSetting = (key: unknown, type: SettingField["type"]): key is string =>
    settings.some((s) => s.key === key && s.type === type);
  for (const [, key] of typeof prompt === "string" ? prompt.matchAll(PLACEHOLDER) : []) {
    if (hasSetting(key, "text")) continue;
    if (!inGame) say(`"prompt": {${key}} must name a "text" setting`);
    else if (key !== "roll" && !(key !== undefined && isVar(key))) {
      say(`"prompt": {${key}} must name a "text" setting, a variable of the game or "roll"`);
    }
  }
  for (const field of scope.vars ? settings : []) {
    if (scope.vars?.has(field.key)) say(`setting "${field.key}" has the name of a variable`);
  }

  const fixed: KindOption[] = [];
  let options: KindDef["options"] = fixed;
  if (Array.isArray(raw["options"])) {
    const rawOptions = items(raw["options"], '"options"', 2, KIND_LIMITS.options);
    for (const [i, item] of rawOptions.entries()) {
      const where = `options[${i}]`;
      const { value, label, icon, weight } = fields(item, where, KIND_KEYS.option);
      if (!isText(value, KIND_LIMITS.value)) {
        say(`${where}.value must be 1 to ${KIND_LIMITS.value} characters, no outer spaces`);
      } else if (fixed.some((o) => o.value === value)) {
        say(`option value "${value}" appears twice`);
      } else if (!isText(label, KIND_LIMITS.label)) {
        say(`${where}.label must be 1 to ${KIND_LIMITS.label} characters, no outer spaces`);
      } else {
        if (icon !== undefined && !isText(icon, KIND_LIMITS.icon)) {
          say(`${where}.icon must be one emoji`);
        }
        if (weight !== undefined && !isNumber(weight)) say(`${where}.weight must be a number`);
        fixed.push({
          value,
          label,
          ...(isText(icon, KIND_LIMITS.icon) ? { icon } : {}),
          ...(isNumber(weight) ? { weight } : {}),
        });
      }
    }
  } else {
    const { fromSetting } = fields(raw["options"], '"options"', KIND_KEYS.typedOptions);
    if (hasSetting(fromSetting, "list")) options = { fromSetting };
    else say('"options" must be a list of options, or { "fromSetting": <a "list" setting> }');
  }
  const isValue = (v: unknown): v is string => fixed.some((o) => o.value === v);

  const { ballot, reclickClears, defaultValue, visibility, closeWhen, record } = raw;
  if (ballot !== "cards" && ballot !== "radios") say('"ballot" must be "cards" or "radios"');
  if (reclickClears !== undefined && typeof reclickClears !== "boolean") {
    say('"reclickClears" must be true or false');
  }
  if (defaultValue !== undefined && !isValue(defaultValue)) {
    say('"defaultValue" must be the value of one of the fixed options');
  }
  if (visibility !== "hidden" && visibility !== "live") {
    say('"visibility" must be "hidden" or "live"');
  }

  let anonymous: KindDef["anonymous"];
  if (raw["anonymous"] !== undefined) {
    const { whenSetting } = fields(raw["anonymous"], '"anonymous"', KIND_KEYS.anonymous);
    if (!hasSetting(whenSetting, "checkbox")) {
      say('"anonymous" must be { "whenSetting": <a "checkbox" setting> }');
    } else if (visibility === "live") {
      say('"anonymous" needs "visibility": "hidden"');
    } else {
      anonymous = { whenSetting };
    }
  }

  const results = fields(raw["results"], '"results"', KIND_KEYS.results);
  const { layout, stat, celebrate } = results;
  if (layout !== "per-person" && layout !== "per-option") {
    say('"results.layout" must be "per-person" or "per-option"');
  }
  if (stat !== "mean" && stat !== "mode" && stat !== "none") {
    say('"results.stat" must be "mean", "mode" or "none"');
  }
  if (stat === "mean" && !fixed.some((o) => o.weight !== undefined)) {
    say('"results.stat": "mean" needs options with a "weight"');
  }
  if (celebrate !== undefined && celebrate !== "unanimous") {
    say('"results.celebrate" can only be "unanimous"');
  }

  let close: CloseWhen | undefined;
  if (closeWhen === "all-answered") {
    close = closeWhen;
  } else if (closeWhen !== undefined) {
    const { all } = isRecord(closeWhen)
      ? fields(closeWhen, '"closeWhen"', KIND_KEYS.closeWhen)
      : {};
    if (isValue(all)) close = { all };
    else say('"closeWhen" must be "all-answered" or { "all": <option value> }');
  }

  let timer: KindDef["timer"];
  if (raw["timer"] !== undefined) {
    const { seconds, autostart } = fields(raw["timer"], '"timer"', KIND_KEYS.timer);
    const { timerMax } = KIND_LIMITS;
    const timerMin = autostart === true ? KIND_LIMITS.autostartMin : KIND_LIMITS.timerMin;
    if (autostart !== undefined && autostart !== true) {
      say('"timer.autostart" can only be true');
    } else if (
      !isNumber(seconds) ||
      !Number.isInteger(seconds) ||
      seconds < timerMin ||
      seconds > timerMax
    ) {
      say(`"timer.seconds" must be a whole number from ${timerMin} to ${timerMax}`);
    } else if (closeWhen === undefined) {
      say('"timer" needs "closeWhen"');
    } else if (autostart === true && rawSettings.length > 0) {
      // The countdown starts before anyone could fill the form in, and locks it while it runs
      say('"timer.autostart" can\'t go with "settings"');
    } else {
      timer = { seconds, ...(autostart === true ? { autostart } : {}) };
    }
  }
  if (record !== undefined && typeof record !== "boolean") say('"record" must be true or false');

  let next: NextRule<Ref>[] | undefined;
  if (raw["next"] !== undefined) {
    if (closeWhen === undefined) say('"next" needs "closeWhen"');
    if (rawScript !== undefined) say('"next" can\'t go with "script" (use its rules\' "goto")');
    next = [];
    for (const [i, item] of items(raw["next"], '"next"', 1, KIND_LIMITS.rules).entries()) {
      const where = `next[${i}]`;
      const rule = fields(item, where, KIND_KEYS.rule);
      let when: NextRule<Ref>["when"];
      if (rule["when"] !== undefined) {
        const { all, any } = fields(rule["when"], `${where}.when`, KIND_KEYS.when);
        if (isValue(all) && any === undefined) when = { all };
        else if (isValue(any) && all === undefined) when = { any };
        else say(`${where}.when must be { "all": <option value> } or { "any": <option value> }`);
      }
      const kind = readRef(rule["kind"], `${at}${where}.kind`, problems);
      if (kind !== null) next.push({ ...(when ? { when } : {}), kind });
    }
  }

  // The script's own part: roll and rules (any scene), then the root's scenes and maxSteps
  let readScript: KindScript | undefined;
  if (rawScript !== undefined) {
    const { roll, maxSteps } = script;
    if (roll !== undefined && !(isInt(roll) && roll >= 2 && roll <= KIND_LIMITS.rollMax)) {
      say(`"script.roll" must be a whole number from 2 to ${KIND_LIMITS.rollMax}`);
    }
    if (
      isRoot &&
      maxSteps !== undefined &&
      !(isInt(maxSteps) && maxSteps >= 1 && maxSteps <= KIND_LIMITS.maxSteps)
    ) {
      say(`"script.maxSteps" must be a whole number from 1 to ${KIND_LIMITS.maxSteps}`);
    }
    const show: string[] = [];
    if (isRoot && script["show"] !== undefined) {
      const rawShow = items(script["show"], '"script.show"', 0, KIND_LIMITS.vars + 1);
      for (const [i, name] of rawShow.entries()) {
        if (typeof name !== "string" || !(name === "roll" || isVar(name))) {
          say(`script.show[${i}] must be a variable of the game or "roll"`);
        } else if (show.includes(name)) {
          say(`"script.show": "${name}" appears twice`);
        } else {
          show.push(name);
        }
      }
    }

    /** A number or a name the script can read, in this scene. */
    const isOperand = (v: unknown): boolean => {
      if (typeof v === "number") return isInt(v);
      if (typeof v !== "string") return false;
      if (v === "roll" || v === "votes" || v === "mean") return true;
      if (v.startsWith("count.")) return isValue(v.slice("count.".length));
      return isVar(v);
    };
    const operandText = `an integer within ±${KIND_LIMITS.intMax}, a variable, "roll", "votes", "mean" or "count.<option value>"`;

    const rules: ScriptRule[] = [];
    if (script["rules"] !== undefined) {
      if (closeWhen === undefined) say('"script.rules" needs "closeWhen"');
      const rawRules = items(script["rules"], '"script.rules"', 1, KIND_LIMITS.scriptRules);
      for (const [i, item] of rawRules.entries()) {
        const where = `script.rules[${i}]`;
        const rule = fields(item, where, KIND_KEYS.scriptRule);
        const when: ScriptCondition[] = [];
        if (rule["when"] !== undefined) {
          const list = Array.isArray(rule["when"])
            ? items(rule["when"], `${where}.when`, 1, KIND_LIMITS.conditions)
            : [rule["when"]];
          for (const [j, entry] of list.entries()) {
            const w = Array.isArray(rule["when"]) ? `${where}.when[${j}]` : `${where}.when`;
            const cond = fields(entry, w, KIND_KEYS.scriptCondition);
            const known = KIND_KEYS.scriptCondition.filter((key) => cond[key] !== undefined);
            const [key] = known;
            if (known.length !== 1 || key === undefined) {
              say(`${w} must be one of { "all" }, { "any" }, { "top" } or { "is" }`);
            } else if (key === "is") {
              const is = cond["is"];
              const [a, op, b] = Array.isArray(is) ? is : [];
              if (!Array.isArray(is) || is.length !== 3 || !COMPARE_OPS.includes(op)) {
                say(`${w}.is must be [a, op, b] with op one of ${COMPARE_OPS.join(" ")}`);
              } else if (!isOperand(a) || !isOperand(b)) {
                say(`${w}.is: each side must be ${operandText}`);
              } else {
                when.push({ is: [a as ScriptOperand, op as CompareOp, b as ScriptOperand] });
              }
            } else {
              const value = cond[key];
              if (isValue(value)) {
                when.push(
                  key === "all" ? { all: value } : key === "any" ? { any: value } : { top: value },
                );
              } else {
                say(`${w}.${key} must be the value of one of the fixed options`);
              }
            }
          }
        }
        const sets: ScriptSet[] = [];
        if (rule["set"] !== undefined) {
          for (const [j, entry] of items(
            rule["set"],
            `${where}.set`,
            1,
            KIND_LIMITS.sets,
          ).entries()) {
            const w = `${where}.set[${j}]`;
            const [name, op, value] = Array.isArray(entry) ? entry : [];
            if (!Array.isArray(entry) || entry.length !== 3 || !SET_OPS.includes(op)) {
              say(`${w} must be [variable, op, operand] with op one of ${SET_OPS.join(" ")}`);
            } else if (typeof name !== "string" || !isVar(name)) {
              say(`${w}: "${String(name)}" is not a variable of the game`);
            } else if (!isOperand(value)) {
              say(`${w}: the operand must be ${operandText}`);
            } else {
              sets.push([name, op as SetOp, value as ScriptOperand]);
            }
          }
        }
        const target = rule["goto"];
        const goesTo =
          typeof target === "string" &&
          (scope.scenes ? scope.scenes.has(target) : KIND_ID.test(target));
        if (target !== undefined && !goesTo) {
          say(`${where}.goto must be the id of one of the game's scenes (not the game's own)`);
        }
        rules.push({
          ...(when.length > 0 ? { when } : {}),
          ...(sets.length > 0 ? { set: sets } : {}),
          ...(goesTo ? { goto: target } : {}),
        });
      }
    }

    const scenes: SceneDef[] = [];
    if (isRoot) {
      const rawScenes = items(script["scenes"], '"script.scenes"', 1, KIND_LIMITS.scenes);
      const seen = new Set<string>();
      for (const [i, item] of rawScenes.entries()) {
        const where = `script.scenes[${i}]`;
        const sceneId = isRecord(item) ? item["id"] : undefined;
        if (typeof sceneId === "string") {
          if (sceneId === id) say(`${where}.id "${sceneId}" is the game's own id`);
          else if (seen.has(sceneId)) say(`scene id "${sceneId}" appears twice`);
          seen.add(sceneId);
        }
        const read1 = read(item, noRef, strict, problems, `${at}${where}: `, scope);
        if (read1) scenes.push(read1);
      }
    }

    readScript = {
      ...(isRoot && vars ? { vars } : {}),
      ...(isRoot ? { scenes } : {}),
      ...(isRoot && isInt(maxSteps) ? { maxSteps } : {}),
      ...(isRoot && script["show"] !== undefined ? { show } : {}),
      ...(isInt(roll) ? { roll } : {}),
      ...(script["rules"] !== undefined ? { rules } : {}),
    };
  }

  return {
    schema: 1,
    id: id as string,
    title: title as string,
    prompt: prompt as string,
    ...(settings.length > 0 ? { settings } : {}),
    options,
    ballot: ballot as KindDef["ballot"],
    ...(reclickClears === true ? { reclickClears } : {}),
    ...(isValue(defaultValue) ? { defaultValue } : {}),
    visibility: visibility as KindDef["visibility"],
    ...(anonymous ? { anonymous } : {}),
    results: {
      layout: layout as KindDef["results"]["layout"],
      stat: stat as KindDef["results"]["stat"],
      ...(celebrate === "unanimous" ? { celebrate } : {}),
    },
    ...(close ? { closeWhen: close } : {}),
    ...(timer ? { timer } : {}),
    ...(record === false ? { record } : {}),
    ...(next ? { next } : {}),
    ...(readScript ? { script: readScript } : {}),
  };
}

/**
 * Checks a manifest (a `kind.json`): the kind, or everything that is wrong with it. Strict, so
 * a mistyped key is reported instead of being ignored.
 */
export function checkManifest(
  raw: unknown,
): { readonly kind: KindDef; readonly problems: null } | { readonly problems: string[] } {
  const problems: string[] = [];
  const readId: RefReader<string> = (ref, at, found) => {
    if (typeof ref === "string" && KIND_ID.test(ref)) return ref;
    found.push(`${at} must be the id of a kind`);
    return null;
  };
  const kind = read(raw, readId, true, problems);
  return kind && problems.length === 0 ? { kind, problems: null } : { problems };
}

/**
 * A resolved kind as a room stores it, or null for anything that isn't one. Never throws:
 * whatever a client wrote there, the room keeps working. A game comes whole (scenes included);
 * a kind whose `script` has no `scenes` is one scene of a game on its own ("scene form", see
 * `sceneOf` in kind-script.ts), whose variable names and gotos can't be checked against the game
 * here: any well-formed name passes.
 */
export function parseKind(raw: unknown): ResolvedKind | null {
  const problems: string[] = [];
  const nested =
    (depth: number): RefReader<ResolvedKind> =>
    (inner, at, found) => {
      if (depth >= KIND_LIMITS.depth) {
        found.push(`${at} is nested too deep`);
        return null;
      }
      const kind = read(inner, nested(depth + 1), false, found, `${at}: `);
      if (kind?.script) found.push(`${at} is a scripted kind, which "next" can't lead to`);
      return kind;
    };
  const kind = read(raw, nested(1), false, problems);
  return kind && problems.length === 0 ? kind : null;
}

/**
 * Inlines the kinds a manifest's `next` rules name. Null when one is missing, leads to a kind
 * with `script`, or the chain is longer than a room may store (which a loop always is). A game
 * (which has no `next`) resolves to itself.
 */
export function resolveKind(
  kind: KindDef,
  find: (id: string) => KindDef | undefined,
  depth = 1,
): ResolvedKind | null {
  const { next: rules, ...rest } = kind;
  if (!rules) return rest;
  const next: NextRule<ResolvedKind>[] = [];
  for (const rule of rules) {
    const target = depth < KIND_LIMITS.depth ? find(rule.kind) : undefined;
    const resolved = target && !target.script ? resolveKind(target, find, depth + 1) : null;
    if (!resolved) return null;
    next.push({ ...rule, kind: resolved });
  }
  return { ...rest, next };
}

/**
 * What is wrong with one kind of a set, by its index in the list given to `checkKindSet`.
 * Findings, not sentences: the plugins check, the Worker and the editor each word them.
 * - `reserved`: its id is one of the reserved ids (the built-in kinds').
 * - `prefix`: its id starts with CUSTOM_KIND_PREFIX.
 * - `taken`: an earlier kind of the list has its id.
 * - `missing`: `next[rule]` names `id`, which no kind of the set (nor of `builtIn`) has.
 * - `chain`: its `next` rules chain more than KIND_LIMITS.depth kinds, or loop.
 */
export type KindSetFinding =
  | { readonly index: number; readonly problem: "reserved" | "prefix" | "taken" }
  | {
      readonly index: number;
      readonly problem: "missing";
      readonly rule: number;
      readonly id: string;
    }
  | { readonly index: number; readonly problem: "chain" };

/**
 * The rules for a set of kinds whose `next` rules name each other (the plugins folder, or one
 * person's saved voting types): ids are unique, not reserved and don't start with
 * CUSTOM_KIND_PREFIX; every `next` names a kind of the set; every chain resolves. A kind refused
 * for its id is left out of the set: nothing can lead to it, and it isn't checked further.
 * Findings about ids come first, then the others, each in the order of `kinds`.
 */
export function checkKindSet(
  kinds: readonly KindDef[],
  reserved: readonly string[],
  builtIn: readonly KindDef[] = [],
): KindSetFinding[] {
  const findings: KindSetFinding[] = [];
  const set = new Map<string, KindDef>();
  kinds.forEach((kind, index) => {
    if (reserved.includes(kind.id)) findings.push({ index, problem: "reserved" });
    else if (kind.id.startsWith(CUSTOM_KIND_PREFIX)) findings.push({ index, problem: "prefix" });
    else if (set.has(kind.id)) findings.push({ index, problem: "taken" });
    else set.set(kind.id, kind);
  });
  const find = (id: string): KindDef | undefined =>
    set.get(id) ?? builtIn.find((kind) => kind.id === id);
  kinds.forEach((kind, index) => {
    if (set.get(kind.id) !== kind) return;
    let missing = false;
    (kind.next ?? []).forEach((rule, i) => {
      if (find(rule.kind)) return;
      missing = true;
      findings.push({ index, problem: "missing", rule: i, id: rule.kind });
    });
    if (!missing && !resolveKind(kind, find)) findings.push({ index, problem: "chain" });
  });
  return findings;
}

// --- A round of a kind --------------------------------------------------------------------

/** Coerces whatever is stored as a round's settings into values for the kind's fields. */
export function parseSettings(kind: ResolvedKind, raw: unknown): Settings {
  const stored = isRecord(raw) ? raw : {};
  const settings: Record<string, SettingValue> = {};
  for (const field of kind.settings ?? []) {
    const value: unknown = stored[field.key];
    if (field.type === "checkbox") {
      if (value === true) settings[field.key] = true;
    } else if (field.type === "list") {
      if (Array.isArray(value)) {
        settings[field.key] = value
          .slice(0, field.max)
          .map((item: unknown) =>
            typeof item === "string" ? item.slice(0, KIND_LIMITS.value) : "",
          );
      }
    } else if (typeof value === "string" && value !== "") {
      settings[field.key] = value.slice(0, KIND_LIMITS.text);
    }
  }
  return settings;
}

/** A `list` setting as typed, minus blanks and repeats. */
function listItems(settings: Settings, key: string): string[] {
  const typed = settings[key];
  const items = (Array.isArray(typed) ? typed : []).map((item) => item.trim()).filter(Boolean);
  return [...new Set(items)];
}

/** What can be voted for in this round. */
export function optionsOf(kind: ResolvedKind, settings: Settings): readonly KindOption[] {
  if (!("fromSetting" in kind.options)) return kind.options;
  return listItems(settings, kind.options.fromSetting).map((value) => ({ value, label: value }));
}

/** Labels of the settings still to fill in before the round can be voted on. */
export function missingSettings(kind: ResolvedKind, settings: Settings): string[] {
  return (kind.settings ?? [])
    .filter((field) => {
      if (field.type === "checkbox") return false;
      if (field.type === "list") return listItems(settings, field.key).length < field.min;
      const value = settings[field.key];
      return !field.optional && !(typeof value === "string" && value.trim());
    })
    .map((field) => field.label);
}

/**
 * The kind's prompt for this round, with its `{key}` placeholders filled in: from the `text`
 * setting `key`, else (a game) from the script variable `key` (`vars`, e.g. `scriptVars`), else
 * nothing.
 */
export function promptOf(
  kind: ResolvedKind,
  settings: Settings,
  vars?: Readonly<Record<string, number>>,
): string {
  return kind.prompt
    .replace(PLACEHOLDER, (_, key: string) => {
      const value = settings[key];
      if (typeof value === "string") return value;
      const number = vars && Object.hasOwn(vars, key) ? vars[key] : undefined;
      return typeof number === "number" ? String(number) : "";
    })
    .trim();
}

/** A stored vote as one of the round's options, or null. */
export function parseVote(kind: ResolvedKind, settings: Settings, raw: unknown): string | null {
  return optionsOf(kind, settings).some((o) => o.value === raw) ? (raw as string) : null;
}

export function isAnonymous(kind: ResolvedKind, settings: Settings): boolean {
  return kind.anonymous !== undefined && settings[kind.anonymous.whenSetting] === true;
}

/** An option as text: its emoji, if any, then its label. */
export const optionText = (option: KindOption): string =>
  option.icon ? `${option.icon} ${option.label}` : option.label;

/** Vote value → text, for the round's options. */
export function optionLabels(kind: ResolvedKind, settings: Settings): Record<string, string> {
  return Object.fromEntries(optionsOf(kind, settings).map((o) => [o.value, optionText(o)]));
}

/** Sums up a round's votes. Anything that isn't one of the round's options is left out. */
export function summarize(
  kind: ResolvedKind,
  settings: Settings,
  votes: readonly unknown[],
): Summary {
  const options = optionsOf(kind, settings);
  const cast = votes.flatMap((vote) => options.find((o) => o.value === vote) ?? []);
  const weighed = options.some((o) => o.weight !== undefined);
  // Options without a weight sit a weighted vote out ("?"): they don't break agreement either
  const counted = weighed ? cast.filter((o) => o.weight !== undefined) : cast;
  const celebrate =
    kind.results.celebrate === "unanimous" &&
    counted.length >= 2 &&
    counted.every((o) => o === counted[0]);

  if (kind.results.stat === "mean") {
    const weights = cast.flatMap((o) => o.weight ?? []);
    if (weights.length === 0) return { outcome: "", line: "No numeric votes", celebrate };
    const mean = weights.reduce((a, b) => a + b, 0) / weights.length;
    const outcome = mean % 1 === 0 ? mean.toString() : mean.toFixed(1);
    return { outcome, line: `Avg: ${outcome}`, celebrate };
  }
  if (kind.results.stat === "mode") {
    if (cast.length === 0) return { outcome: "", line: "No votes", celebrate };
    const count = (option: KindOption): number => cast.filter((o) => o === option).length;
    const top = Math.max(...options.map(count));
    const winners = options.filter((o) => count(o) === top).map(optionText);
    const outcome = winners.join(", ");
    return winners.length === 1
      ? { outcome, line: `${outcome} (${top} of ${cast.length})`, celebrate }
      : { outcome, line: `Tie: ${outcome} (${top} each)`, celebrate };
  }
  return { outcome: "", line: `${cast.length} ${cast.length === 1 ? "vote" : "votes"}`, celebrate };
}

/**
 * Whether the server closes a round of `kind` early: `votes` are those of everyone present (who
 * hasn't chosen: undefined), and at least one is present.
 */
export function closesNow(kind: ResolvedKind, votes: readonly (string | undefined)[]): boolean {
  const when = kind.closeWhen;
  if (when === undefined || votes.length === 0) return false;
  if (when === "all-answered") return votes.every((v) => v !== undefined);
  return votes.every((v) => v === when.all);
}

/** The kind to play after a round of `kind` closed with these votes, per its `next` rules. */
export function nextKind(kind: ResolvedKind, votes: readonly string[]): ResolvedKind | null {
  for (const rule of kind.next ?? []) {
    const when = rule.when;
    if (!when) return rule.kind;
    if ("all" in when) {
      if (votes.length > 0 && votes.every((v) => v === when.all)) return rule.kind;
    } else if (votes.includes(when.any)) {
      return rule.kind;
    }
  }
  return null;
}
