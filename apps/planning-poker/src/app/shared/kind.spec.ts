import { describe, expect, it } from "vitest";
import {
  checkManifest,
  closesNow,
  isAnonymous,
  KIND_KEYS,
  KIND_LIMITS,
  type KindDef,
  missingSettings,
  nextKind,
  optionLabels,
  optionsOf,
  parseKind,
  parseSettings,
  parseVote,
  promptOf,
  type ResolvedKind,
  resolveKind,
  summarize,
} from "./kind";

/** A small kind of each sort, as manifests. */
const SIZE = {
  schema: 1,
  id: "size",
  title: "Size",
  prompt: "How big?",
  options: [
    { value: "s", label: "Small", weight: 1 },
    { value: "l", label: "Large", weight: 4 },
    { value: "?", label: "Not sure" },
  ],
  ballot: "cards",
  reclickClears: true,
  defaultValue: "?",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mean", celebrate: "unanimous" },
};
const MOOD = {
  schema: 1,
  id: "mood",
  title: "Mood",
  prompt: "",
  options: [
    { value: "up", label: "Up", icon: "🟢" },
    { value: "down", label: "Down", icon: "🔴" },
  ],
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-person", stat: "mode" },
};
const POLL = {
  schema: 1,
  id: "poll",
  title: "Poll",
  prompt: "{question}",
  settings: [
    { key: "question", label: "Question", type: "text" },
    { key: "link", label: "Link", type: "url", optional: true, placeholder: "https://…" },
    { key: "choices", label: "Choice", type: "list", min: 2, max: 3 },
    { key: "secret", label: "Anonymous", type: "checkbox" },
  ],
  options: { fromSetting: "choices" },
  ballot: "radios",
  visibility: "hidden",
  anonymous: { whenSetting: "secret" },
  results: { layout: "per-option", stat: "none" },
};
const GATE = {
  schema: 1,
  id: "gate",
  title: "Gate",
  prompt: "Small?",
  options: [
    { value: "yes", label: "Yes" },
    { value: "no", label: "No" },
  ],
  ballot: "radios",
  visibility: "hidden",
  results: { layout: "per-person", stat: "none" },
  closeWhen: "all-answered",
  record: false,
  next: [
    { when: { all: "yes" }, kind: "size" },
    { when: { any: "no" }, kind: "mood" },
  ],
};

/** Closes early once everyone said yes, or when its countdown runs out. */
const TIMED = {
  ...GATE,
  id: "timed",
  defaultValue: "no",
  closeWhen: { all: "yes" },
  timer: { seconds: 60 },
  record: undefined,
  next: undefined,
};

function manifest(raw: unknown): KindDef {
  const checked = checkManifest(raw);
  if (checked.problems) throw new Error(checked.problems.join("; "));
  return checked.kind;
}

function resolved(raw: unknown, others: unknown[] = []): ResolvedKind {
  const all = [raw, ...others].map(manifest);
  const kind = resolveKind(all[0], (id) => all.find((k) => k.id === id));
  if (!kind) throw new Error("does not resolve");
  return kind;
}

const problemsOf = (raw: unknown): string[] => checkManifest(raw).problems ?? [];

const GARBAGE: unknown[] = [
  undefined,
  null,
  0,
  1,
  NaN,
  "",
  "s",
  true,
  [],
  [1],
  {},
  { schema: 2 },
  { value: "s" },
  () => "s",
  Symbol("s"),
  1n,
];

describe("checkManifest", () => {
  it.each([SIZE, MOOD, POLL, GATE])("KIND-01: accepts a valid manifest ($id)", (raw) => {
    expect(problemsOf(raw)).toEqual([]);
    // What comes out is the manifest, key for key
    expect(manifest(raw)).toEqual(raw);
  });

  it("KIND-01b: accepts a timer and closeWhen { all }, with or without next", () => {
    const { record: _, next: __, ...plain } = TIMED;
    expect(manifest(TIMED)).toEqual(plain);
    expect(problemsOf({ ...GATE, closeWhen: { all: "yes" } })).toEqual([]);
    for (const seconds of [KIND_LIMITS.timerMin, KIND_LIMITS.timerMax]) {
      expect(problemsOf({ ...TIMED, timer: { seconds } })).toEqual([]);
    }
  });

  it("KIND-02: drops what only repeats the defaults", () => {
    const kind = manifest({ ...MOOD, reclickClears: false, record: true });
    expect(kind).toEqual(MOOD);
  });

  it.each([
    [{ ...SIZE, schema: 2 }, '"schema" must be 1'],
    [{ ...SIZE, id: "Size" }, '"id" must be'],
    [{ ...SIZE, id: "s" }, '"id" must be'],
    [{ ...SIZE, title: "" }, '"title" must be'],
    [{ ...SIZE, title: "x".repeat(KIND_LIMITS.title + 1) }, '"title" must be'],
    [{ ...SIZE, title: " Size" }, '"title" must be'],
    [{ ...SIZE, prompt: 5 }, '"prompt" must be'],
    [{ ...SIZE, prompt: "{story}" }, '{story} must name a "text" setting'],
    [{ ...SIZE, options: [SIZE.options[0]] }, '"options" must be a list of 2 to 24'],
    [{ ...SIZE, options: "s,l" }, '"options" must be'],
    [{ ...SIZE, options: [SIZE.options[0], SIZE.options[0], SIZE.options[2]] }, "appears twice"],
    [{ ...MOOD, options: [{ value: "up" }, MOOD.options[1]] }, "options[0].label must be"],
    [{ ...MOOD, options: [{ ...MOOD.options[0], icon: "x".repeat(9) }, MOOD.options[1]] }, "icon"],
    [{ ...MOOD, options: [{ ...MOOD.options[0], weight: "1" }, MOOD.options[1]] }, "weight"],
    [{ ...SIZE, options: { fromSetting: "choices" } }, '"options" must be'],
    [{ ...SIZE, ballot: "dropdown" }, '"ballot" must be'],
    [{ ...SIZE, reclickClears: "yes" }, '"reclickClears" must be'],
    [{ ...SIZE, defaultValue: "xl" }, '"defaultValue" must be'],
    [{ ...POLL, defaultValue: "a" }, '"defaultValue" must be'],
    [{ ...SIZE, visibility: "public" }, '"visibility" must be'],
    [{ ...MOOD, results: { layout: "per-person", stat: "mean" } }, 'needs options with a "weight"'],
    [{ ...MOOD, results: { layout: "grid", stat: "mode" } }, '"results.layout" must be'],
    [{ ...MOOD, results: { layout: "per-person", stat: "median" } }, '"results.stat" must be'],
    [{ ...MOOD, results: "mode" }, '"results" must be an object'],
    [{ ...SIZE, results: { ...SIZE.results, celebrate: "always" } }, '"results.celebrate"'],
    [{ ...POLL, anonymous: { whenSetting: "question" } }, '"anonymous" must be'],
    [{ ...POLL, visibility: "live" }, '"anonymous" needs "visibility": "hidden"'],
    [
      { ...POLL, settings: [...POLL.settings, POLL.settings[0]] },
      'setting "question" appears twice',
    ],
    [{ ...POLL, settings: [{ key: "Q", label: "Q", type: "text" }] }, "key must be"],
    [{ ...POLL, settings: [{ key: "q", label: "Q", type: "number" }] }, "type must be"],
    [{ ...POLL, settings: [{ key: "choices", label: "C", type: "list", min: 3, max: 2 }] }, "min"],
    [{ ...POLL, settings: [{ key: "choices", label: "C", type: "list", min: 2, max: 99 }] }, "max"],
    [{ ...POLL, settings: [] }, '"settings" must be a list of 1 to 6'],
    [{ ...GATE, closeWhen: "timeout" }, '"closeWhen" must be "all-answered" or { "all"'],
    [{ ...GATE, closeWhen: { all: "maybe" } }, '"closeWhen" must be'],
    [{ ...GATE, closeWhen: { any: "yes" } }, '"closeWhen" has an unknown key "any"'],
    [{ ...GATE, closeWhen: {} }, '"closeWhen" must be'],
    [{ ...POLL, closeWhen: { all: "a" } }, '"closeWhen" must be'],
    [{ ...TIMED, closeWhen: undefined }, '"timer" needs "closeWhen"'],
    [{ ...TIMED, timer: { seconds: 9 } }, '"timer.seconds" must be a whole number from 10 to 600'],
    [{ ...TIMED, timer: { seconds: 601 } }, '"timer.seconds" must be'],
    [{ ...TIMED, timer: { seconds: 30.5 } }, '"timer.seconds" must be'],
    [{ ...TIMED, timer: { seconds: "60" } }, '"timer.seconds" must be'],
    [{ ...TIMED, timer: 60 }, '"timer" must be an object'],
    [{ ...TIMED, timer: { seconds: 60, pause: true } }, '"timer" has an unknown key'],
    [{ ...GATE, closeWhen: undefined }, '"next" needs "closeWhen"'],
    [{ ...GATE, record: "no" }, '"record" must be'],
    [{ ...GATE, next: [] }, '"next" must be a list of 1 to 4'],
    [{ ...GATE, next: [{ kind: "Size" }] }, "next[0].kind must be the id of a kind"],
    [{ ...GATE, next: [{ when: { all: "maybe" }, kind: "size" }] }, "next[0].when must be"],
    [
      { ...GATE, next: [{ when: { all: "yes", any: "no" }, kind: "size" }] },
      "next[0].when must be",
    ],
  ])("KIND-03: reports what is wrong (%#)", (raw, problem) => {
    const problems = problemsOf(raw);
    expect(problems.join("\n")).toContain(problem);
  });

  it("KIND-04: reports every problem at once", () => {
    expect(problemsOf({ ...SIZE, id: "X", title: "", ballot: "?" }).length).toBe(3);
  });

  it.each([
    [{ ...SIZE, colour: "red" }, 'the kind has an unknown key "colour"'],
    [{ ...MOOD, options: [{ ...MOOD.options[0], wieght: 1 }, MOOD.options[1]] }, '"wieght"'],
    [{ ...POLL, settings: [{ ...POLL.settings[0], required: true }] }, '"required"'],
    [{ ...MOOD, results: { ...MOOD.results, sort: "name" } }, '"sort"'],
    [{ ...POLL, anonymous: { whenSetting: "secret", always: true } }, '"always"'],
    [{ ...GATE, next: [{ kind: "size", otherwise: "x" }] }, '"otherwise"'],
  ])("KIND-05: a manifest may not have keys the schema doesn't know (%#)", (raw, problem) => {
    expect(problemsOf(raw).join("\n")).toContain(problem);
    // A room's stored kind may: a newer client wrote it
    expect(parseKind({ ...MOOD, colour: "red" })).toEqual(MOOD);
  });

  it.each(GARBAGE)("KIND-06: garbage is not a kind (%#)", (raw) => {
    expect(checkManifest(raw).problems).not.toBeNull();
    expect(parseKind(raw)).toBeNull();
  });
});

describe("resolveKind / parseKind", () => {
  it("KIND-07: inlines the kinds that `next` names", () => {
    const gate = resolved(GATE, [SIZE, MOOD]);
    expect(gate.next?.map((rule) => rule.kind.id)).toEqual(["size", "mood"]);
    expect(gate.next?.[0]).toEqual({ when: { all: "yes" }, kind: SIZE });
    // What a room stores reads back as it was written
    expect(parseKind(JSON.parse(JSON.stringify(gate)))).toEqual(gate);
  });

  it("KIND-08: a kind without `next` resolves to itself", () => {
    expect(resolved(SIZE)).toEqual(SIZE);
  });

  it("KIND-09: no kind when a target is missing", () => {
    expect(resolveKind(manifest(GATE), () => undefined)).toBeNull();
  });

  it("KIND-10: no kind for a loop or a chain that is too long", () => {
    const loop = manifest({ ...GATE, next: [{ kind: "gate" }] });
    expect(resolveKind(loop, () => loop)).toBeNull();

    const link = (id: string, to: string) => manifest({ ...GATE, id, next: [{ kind: to }] });
    const chain = [link("aa", "bb"), link("bb", "cc"), link("cc", "size"), manifest(SIZE)];
    const find = (id: string) => chain.find((k) => k.id === id);
    expect(resolveKind(chain[1], find)?.next?.[0].kind.next?.[0].kind.id).toBe("size");
    expect(resolveKind(chain[0], find)).toBeNull();
  });

  it("KIND-11: a stored kind nested deeper than the limit is refused", () => {
    const wrap = (kind: unknown) => ({ ...GATE, next: [{ kind }] });
    expect(parseKind(wrap(wrap(SIZE)))).not.toBeNull();
    expect(parseKind(wrap(wrap(wrap(SIZE))))).toBeNull();
  });

  it("KIND-12: a stored kind with a broken nested kind is refused whole", () => {
    expect(parseKind({ ...GATE, next: [{ kind: { ...SIZE, ballot: "?" } }] })).toBeNull();
    expect(parseKind({ ...GATE, next: [{ kind: "size" }] })).toBeNull();
  });
});

describe("a round's settings", () => {
  const poll = resolved(POLL);

  it("KIND-13: parseSettings keeps what fits the kind's fields", () => {
    const stored = {
      question: "Lunch?",
      link: 5,
      choices: ["Pizza", 7, " Sushi ", "Tacos", "Soup"],
      secret: true,
      extra: "x",
    };
    expect(parseSettings(poll, stored)).toEqual({
      question: "Lunch?",
      // Cut to the field's maximum; what isn't text becomes a blank
      choices: ["Pizza", "", " Sushi "],
      secret: true,
    });
  });

  it("KIND-14: parseSettings cuts overlong values", () => {
    const settings = parseSettings(poll, { question: "q".repeat(500), choices: ["c".repeat(99)] });
    expect(settings["question"]).toHaveLength(KIND_LIMITS.text);
    expect(settings["choices"]).toEqual(["c".repeat(KIND_LIMITS.value)]);
  });

  it.each(GARBAGE)("KIND-15: parseSettings makes nothing of garbage (%#)", (raw) => {
    expect(parseSettings(poll, raw)).toEqual({});
    expect(parseSettings(poll, { link: raw, secret: raw === true ? 1 : raw })).toEqual(
      raw === "s" ? { link: "s" } : {},
    );
  });

  it("KIND-16: options from a list setting: trimmed, no blanks, no repeats", () => {
    const settings = parseSettings(poll, { choices: [" Pizza ", "", "Pizza"] });
    expect(optionsOf(poll, settings)).toEqual([{ value: "Pizza", label: "Pizza" }]);
    expect(optionsOf(poll, {})).toEqual([]);
    expect(optionsOf(resolved(SIZE), {})).toEqual(SIZE.options);
  });

  it("KIND-17: missingSettings names what still has to be filled in", () => {
    expect(missingSettings(poll, {})).toEqual(["Question", "Choice"]);
    expect(missingSettings(poll, { question: "  ", choices: ["A", "A"] })).toEqual([
      "Question",
      "Choice",
    ]);
    expect(missingSettings(poll, { question: "Q", choices: ["A", "B"] })).toEqual([]);
    expect(missingSettings(resolved(SIZE), {})).toEqual([]);
  });

  it("KIND-18: promptOf fills in the placeholders", () => {
    expect(promptOf(poll, { question: "Lunch?" })).toBe("Lunch?");
    expect(promptOf(poll, {})).toBe("");
    expect(promptOf(resolved(SIZE), {})).toBe("How big?");
  });

  it("KIND-19: isAnonymous follows the kind's checkbox", () => {
    expect(isAnonymous(poll, { secret: true })).toBe(true);
    expect(isAnonymous(poll, {})).toBe(false);
    expect(isAnonymous(resolved(SIZE), { secret: true })).toBe(false);
  });
});

describe("parseVote", () => {
  const size = resolved(SIZE);
  const poll = resolved(POLL);

  it("KIND-20: a vote is one of the round's options", () => {
    expect(parseVote(size, {}, "s")).toBe("s");
    expect(parseVote(size, {}, "S")).toBeNull();
    expect(parseVote(poll, { choices: ["A", "B"] }, "A")).toBe("A");
    // The room took the option away: the vote no longer counts
    expect(parseVote(poll, { choices: ["B", "C"] }, "A")).toBeNull();
  });

  it.each(GARBAGE.filter((g) => g !== "s"))("KIND-21: garbage is not a vote (%#)", (raw) => {
    expect(parseVote(size, {}, raw)).toBeNull();
    expect(parseVote(poll, {}, raw)).toBeNull();
  });

  it("KIND-22: optionLabels maps votes to what the round shows", () => {
    expect(optionLabels(resolved(MOOD), {})).toEqual({ up: "🟢 Up", down: "🔴 Down" });
    expect(optionLabels(poll, { choices: ["A"] })).toEqual({ A: "A" });
  });
});

describe("summarize", () => {
  const size = resolved(SIZE);
  const mood = resolved(MOOD);
  const poll = resolved(POLL);

  it.each([
    [["s", "l"], "2.5", "Avg: 2.5"],
    [["s", "s", "l"], "2", "Avg: 2"],
    [["l", "l", "s"], "3", "Avg: 3"],
    [["s", "?"], "1", "Avg: 1"],
    [["?"], "", "No numeric votes"],
    [[], "", "No numeric votes"],
    [["xl", 4, null], "", "No numeric votes"],
  ])("KIND-23: mean of %o", (votes, outcome, line) => {
    expect(summarize(size, {}, votes)).toMatchObject({ outcome, line });
  });

  it("KIND-24: a mean is rounded to one decimal", () => {
    expect(summarize(size, {}, ["s", "s", "l"]).outcome).toBe("2");
    expect(summarize(size, {}, ["s", "l", "l"]).outcome).toBe("3");
    const [small, large, unsure] = SIZE.options;
    const thirds = resolved({ ...SIZE, options: [small, { ...large, weight: 2 }, unsure] });
    expect(summarize(thirds, {}, ["s", "s", "l"]).line).toBe("Avg: 1.3");
  });

  it.each([
    [["up", "up", "down"], "🟢 Up", "🟢 Up (2 of 3)"],
    [["up", "down"], "🟢 Up, 🔴 Down", "Tie: 🟢 Up, 🔴 Down (1 each)"],
    [["down", "sideways"], "🔴 Down", "🔴 Down (1 of 1)"],
    [[], "", "No votes"],
  ])("KIND-25: mode of %o", (votes, outcome, line) => {
    expect(summarize(mood, {}, votes)).toEqual({ outcome, line, celebrate: false });
  });

  it("KIND-26: no statistic: the number of votes", () => {
    const settings = { choices: ["A", "B"] };
    expect(summarize(poll, settings, ["A", "B", "C"]).line).toBe("2 votes");
    expect(summarize(poll, settings, ["A"]).line).toBe("1 vote");
    expect(summarize(poll, {}, ["A"])).toEqual({ outcome: "", line: "0 votes", celebrate: false });
  });

  it.each([
    [["s", "s"], true],
    [["s", "s", "?"], true],
    [["s"], false],
    [["s", "l"], false],
    [["?", "?"], false],
    [[], false],
  ])("KIND-27: celebrates %o: %s", (votes, celebrate) => {
    expect(summarize(size, {}, votes).celebrate).toBe(celebrate);
  });

  it("KIND-28: only a kind that asks for it celebrates", () => {
    expect(summarize(mood, {}, ["up", "up"]).celebrate).toBe(false);
    const cheer = resolved({ ...MOOD, results: { ...MOOD.results, celebrate: "unanimous" } });
    // Without weights every option counts
    expect(summarize(cheer, {}, ["up", "up"]).celebrate).toBe(true);
    expect(summarize(cheer, {}, ["up", "down"]).celebrate).toBe(false);
  });
});

describe("closesNow", () => {
  const timed = resolved(TIMED);
  const gate = resolved(GATE, [SIZE, MOOD]);

  it.each([
    [["yes", "yes"], true],
    [["yes", "no"], false],
    [["yes", undefined], false],
    [[], false],
  ])("KIND-31: closeWhen { all: yes } after %o: %s", (votes, closes) => {
    expect(closesNow(timed, votes)).toBe(closes);
  });

  it.each([
    [["yes", "no"], true],
    [["yes", undefined], false],
    [[], false],
  ])("KIND-32: all-answered after %o: %s", (votes, closes) => {
    expect(closesNow(gate, votes)).toBe(closes);
  });

  it("KIND-33: a kind without closeWhen never closes by itself", () => {
    expect(closesNow(resolved(SIZE), ["s"])).toBe(false);
  });

  it("KIND-34: a stored kind keeps its timer and closeWhen { all }", () => {
    expect(parseKind(JSON.parse(JSON.stringify(timed)))).toEqual(timed);
  });
});

describe("nextKind", () => {
  const gate = resolved(GATE, [SIZE, MOOD]);

  it.each([
    [["yes", "yes"], "size"],
    [["yes", "no"], "mood"],
    [["no"], "mood"],
    [[], undefined],
  ])("KIND-29: after %o comes %s", (votes, id) => {
    expect(nextKind(gate, votes)?.id).toBe(id);
  });

  it("KIND-30: a rule without a condition always matches; the first match wins", () => {
    const either = resolved({ ...GATE, next: [{ kind: "mood" }, { kind: "size" }] }, [SIZE, MOOD]);
    expect(nextKind(either, [])?.id).toBe("mood");
    expect(nextKind(resolved(SIZE), ["s"])).toBeNull();
  });
});

// Every limit of KIND_LIMITS at its boundary (accepted) and one past it (refused), and every rule
// that ties one key to another. KIND-03 has the shapes; these pin the numbers.
describe("checkManifest limits and cross-field rules", () => {
  const L = KIND_LIMITS;
  const x = (n: number) => "x".repeat(n);
  const option = (i: number) => ({ value: `v${i}`, label: `Option ${i}` });
  const options = (n: number) => Array.from({ length: n }, (_, i) => option(i));
  const text = (key: string, more: Record<string, unknown> = {}) => ({
    key,
    label: key,
    type: "text",
    optional: true,
    ...more,
  });
  const list = (min: unknown, max: unknown) => ({ ...POLL.settings[2], min, max });
  const { anonymous: _, ...PLAIN_POLL } = POLL;
  const pollWith = (choices: unknown) => ({ ...PLAIN_POLL, settings: [POLL.settings[0], choices] });
  const rules = (n: number) => Array.from({ length: n }, () => ({ kind: "size" }));

  it.each([
    ["id of 2 characters", { ...MOOD, id: "ab" }],
    ["id of 32 characters", { ...MOOD, id: `a${x(31)}` }],
    ["id with digits and dashes", { ...MOOD, id: "a-1-b2" }],
    [`title of ${L.title}`, { ...MOOD, title: x(L.title) }],
    [`prompt of ${L.prompt}`, { ...MOOD, prompt: x(L.prompt) }],
    ["empty prompt", { ...MOOD, prompt: "" }],
    [`${L.options} options`, { ...MOOD, options: options(L.options) }],
    [`value of ${L.value}`, { ...MOOD, options: [{ value: x(L.value), label: "A" }, option(1)] }],
    [`label of ${L.label}`, { ...MOOD, options: [{ value: "a", label: x(L.label) }, option(1)] }],
    [`icon of ${L.icon}`, { ...MOOD, options: [{ ...option(0), icon: x(L.icon) }, option(1)] }],
    [
      "weights of 0 and below",
      {
        ...SIZE,
        defaultValue: undefined,
        options: [
          { ...option(0), weight: 0 },
          { ...option(1), weight: -2.5 },
        ],
      },
    ],
    [
      `${L.settings} settings`,
      { ...MOOD, settings: Array.from({ length: L.settings }, (_, i) => text(`k${i}`)) },
    ],
    ["setting key of 24", { ...MOOD, settings: [text(`k${x(23)}`)] }],
    [`setting label of ${L.label}`, { ...MOOD, settings: [{ ...text("k"), label: x(L.label) }] }],
    [`placeholder of ${L.label}`, { ...MOOD, settings: [text("k", { placeholder: x(L.label) })] }],
    ["optional: false", { ...MOOD, settings: [text("k", { optional: false })] }],
    ["a list of 1 to 1", pollWith(list(1, 1))],
    [`a list of 1 to ${L.options}`, pollWith(list(1, L.options))],
    [`${L.rules} next rules`, { ...GATE, next: rules(L.rules) }],
    ["a timer with closeWhen all-answered", { ...TIMED, closeWhen: "all-answered" }],
    ["closeWhen { all } with next", { ...GATE, closeWhen: { all: "no" } }],
    [
      "celebrate without a statistic",
      { ...MOOD, results: { layout: "per-option", stat: "none", celebrate: "unanimous" } },
    ],
    [
      "a url setting with a placeholder",
      { ...MOOD, settings: [{ key: "u", label: "U", type: "url", placeholder: "https://…" }] },
    ],
  ])("KIND-35: accepts %s", (_, raw) => {
    expect(problemsOf(raw)).toEqual([]);
  });

  it.each([
    ["id of 1 character", { ...MOOD, id: "a" }, '"id" must be'],
    ["id of 33 characters", { ...MOOD, id: `a${x(32)}` }, '"id" must be'],
    ["id starting with a digit", { ...MOOD, id: "1ab" }, '"id" must be'],
    ["id starting with a dash", { ...MOOD, id: "-ab" }, '"id" must be'],
    ["id with an underscore", { ...MOOD, id: "a_b" }, '"id" must be'],
    ["id that isn't text", { ...MOOD, id: 12 }, '"id" must be'],
    [`title of ${L.title + 1}`, { ...MOOD, title: x(L.title + 1) }, '"title" must be'],
    ["title with an outer space", { ...MOOD, title: "Mood " }, '"title" must be'],
    [`prompt of ${L.prompt + 1}`, { ...MOOD, prompt: x(L.prompt + 1) }, '"prompt" must be'],
    ["prompt with an outer space", { ...MOOD, prompt: " Go" }, '"prompt" must be'],
    [
      `${L.options + 1} options`,
      { ...MOOD, options: options(L.options + 1) },
      '"options" must be a list of 2 to 24',
    ],
    ["no options", { ...MOOD, options: [] }, '"options" must be a list of 2 to 24'],
    [
      `value of ${L.value + 1}`,
      { ...MOOD, options: [{ value: x(L.value + 1), label: "A" }, option(1)] },
      "options[0].value must be",
    ],
    [
      "empty value",
      { ...MOOD, options: [{ value: "", label: "A" }, option(1)] },
      "options[0].value must be",
    ],
    [
      "value with an outer space",
      { ...MOOD, options: [{ value: "a ", label: "A" }, option(1)] },
      "options[0].value must be",
    ],
    [
      "value that isn't text",
      { ...MOOD, options: [{ value: 1, label: "A" }, option(1)] },
      "options[0].value must be",
    ],
    [
      `label of ${L.label + 1}`,
      { ...MOOD, options: [{ value: "a", label: x(L.label + 1) }, option(1)] },
      "options[0].label must be",
    ],
    [
      "empty icon",
      { ...MOOD, options: [{ ...option(0), icon: "" }, option(1)] },
      "options[0].icon must be",
    ],
    [
      "an option that isn't an object",
      { ...MOOD, options: ["a", option(1)] },
      "options[0] must be an object",
    ],
    [
      `${L.settings + 1} settings`,
      { ...MOOD, settings: Array.from({ length: L.settings + 1 }, (_, i) => text(`k${i}`)) },
      '"settings" must be a list of 1 to 6',
    ],
    [
      "settings that aren't a list",
      { ...MOOD, settings: { k: text("k") } },
      '"settings" must be a list',
    ],
    ["setting key of 25", { ...MOOD, settings: [text(`k${x(24)}`)] }, "settings[0].key must be"],
    ["setting key with a dash", { ...MOOD, settings: [text("a-b")] }, "settings[0].key must be"],
    [
      `setting label of ${L.label + 1}`,
      { ...MOOD, settings: [{ ...text("k"), label: x(L.label + 1) }] },
      "settings[0].label must be",
    ],
    [
      "setting without a label",
      { ...MOOD, settings: [{ key: "k", type: "checkbox" }] },
      "settings[0].label must be",
    ],
    [
      `placeholder of ${L.label + 1}`,
      { ...MOOD, settings: [text("k", { placeholder: x(L.label + 1) })] },
      "settings[0].placeholder must be",
    ],
    [
      "optional that isn't true or false",
      { ...MOOD, settings: [text("k", { optional: "yes" })] },
      "settings[0].optional must be",
    ],
    ["a list with min 0", pollWith(list(0, 2)), "settings[1] needs whole numbers"],
    [
      `a list with max ${L.options + 1}`,
      pollWith(list(1, L.options + 1)),
      "settings[1] needs whole numbers",
    ],
    ["a list with a fractional min", pollWith(list(1.5, 3)), "settings[1] needs whole numbers"],
    [
      "a list without bounds",
      pollWith({ key: "choices", label: "C", type: "list" }),
      "settings[1] needs whole numbers",
    ],
    [
      `${L.rules + 1} next rules`,
      { ...GATE, next: rules(L.rules + 1) },
      '"next" must be a list of 1 to 4',
    ],
    ["a next rule that isn't an object", { ...GATE, next: ["size"] }, "next[0] must be an object"],
  ])("KIND-36: refuses %s", (_, raw, problem) => {
    expect(problemsOf(raw).join("\n")).toContain(problem);
  });

  it.each([
    [
      "{key} naming a url setting",
      { ...MOOD, prompt: "{u}", settings: [{ key: "u", label: "U", type: "url" }] },
      '{u} must name a "text" setting',
    ],
    [
      "{key} naming a list setting",
      { ...POLL, prompt: "{choices}" },
      '{choices} must name a "text" setting',
    ],
    [
      "{key} naming a checkbox",
      { ...POLL, prompt: "{secret}" },
      '{secret} must name a "text" setting',
    ],
    ["an empty {}", { ...MOOD, prompt: "Go {}" }, '{} must name a "text" setting'],
    [
      "fromSetting naming a text setting",
      { ...POLL, options: { fromSetting: "question" } },
      '"options" must be a list of options, or { "fromSetting"',
    ],
    [
      "fromSetting naming a checkbox",
      { ...POLL, options: { fromSetting: "secret" } },
      '"options" must be a list of options, or { "fromSetting"',
    ],
    [
      "fromSetting naming no setting",
      { ...POLL, options: { fromSetting: "nope" } },
      '"options" must be a list of options, or { "fromSetting"',
    ],
    [
      "fromSetting with another key",
      { ...POLL, options: { fromSetting: "choices", sort: true } },
      '"options" has an unknown key "sort"',
    ],
    [
      "anonymous naming a list",
      { ...POLL, anonymous: { whenSetting: "choices" } },
      '"anonymous" must be { "whenSetting"',
    ],
    [
      "anonymous naming no setting",
      { ...MOOD, visibility: "hidden", anonymous: { whenSetting: "secret" } },
      '"anonymous" must be { "whenSetting"',
    ],
    [
      "anonymous that isn't an object",
      { ...POLL, anonymous: "secret" },
      '"anonymous" must be an object',
    ],
    [
      "defaultValue that isn't text",
      { ...SIZE, defaultValue: 1 },
      '"defaultValue" must be the value of one of the fixed options',
    ],
    [
      "stat mean with options from a setting",
      { ...PLAIN_POLL, results: { layout: "per-option", stat: "mean" } },
      '"results.stat": "mean" needs options with a "weight"',
    ],
    [
      "closeWhen { all } with options from a setting",
      { ...POLL, closeWhen: { all: "Pizza" } },
      '"closeWhen" must be "all-answered" or { "all"',
    ],
    [
      "closeWhen { all } naming a label, not a value",
      { ...GATE, closeWhen: { all: "Yes" } },
      '"closeWhen" must be',
    ],
    ["closeWhen that is a list", { ...GATE, closeWhen: ["yes"] }, '"closeWhen" must be'],
    ["closeWhen true", { ...GATE, closeWhen: true }, '"closeWhen" must be'],
    [
      "next with closeWhen left out (timer too)",
      { ...TIMED, closeWhen: undefined, next: [{ kind: "size" }] },
      '"next" needs "closeWhen"',
    ],
    [
      "a rule's when { any } naming no option",
      { ...GATE, next: [{ when: { any: "maybe" }, kind: "size" }] },
      "next[0].when must be",
    ],
    [
      "a rule's empty when",
      { ...GATE, next: [{ when: {}, kind: "size" }] },
      "next[0].when must be",
    ],
    [
      "a rule's when that isn't an object",
      { ...GATE, next: [{ when: "yes", kind: "size" }] },
      "next[0].when must be an object",
    ],
    [
      "a rule's when with an unknown key",
      { ...GATE, next: [{ when: { none: "yes" }, kind: "size" }] },
      'next[0].when has an unknown key "none"',
    ],
    [
      "a rule without a kind",
      { ...GATE, next: [{ when: { all: "yes" } }] },
      "next[0].kind must be the id of a kind",
    ],
    [
      "a rule naming a kind by object",
      { ...GATE, next: [{ kind: SIZE }] },
      "next[0].kind must be the id of a kind",
    ],
    [
      "a later rule that is wrong",
      { ...GATE, next: [{ kind: "size" }, { kind: "Mood" }] },
      "next[1].kind must be the id of a kind",
    ],
  ])("KIND-37: cross-field rule: refuses %s", (_, raw, problem) => {
    expect(problemsOf(raw).join("\n")).toContain(problem);
  });

  it("KIND-37b: a rule's when on a kind whose options come from a setting is refused", () => {
    const ask = {
      ...POLL,
      closeWhen: "all-answered",
      next: [{ when: { any: "Pizza" }, kind: "size" }],
    };
    expect(problemsOf(ask).join("\n")).toContain("next[0].when must be");
    // Without a condition it is fine: a typed-in poll can still lead on
    expect(problemsOf({ ...ask, next: [{ kind: "size" }] })).toEqual([]);
  });

  it("KIND-38: a manifest using every key the schema has is accepted as it is", () => {
    const every = {
      ...POLL,
      id: "every",
      settings: [...POLL.settings],
      options: SIZE.options,
      ballot: "cards",
      reclickClears: true,
      defaultValue: "?",
      results: { layout: "per-option", stat: "mean", celebrate: "unanimous" },
      closeWhen: { all: "s" },
      timer: { seconds: 30 },
      record: false,
      next: [
        { when: { all: "s" }, kind: "size" },
        { when: { any: "l" }, kind: "mood" },
      ],
    };
    // Every key but `script`, which can't go with `next` (see KIND-S01 for a game)
    expect(Object.keys(every).sort()).toEqual(KIND_KEYS.kind.filter((k) => k !== "script").sort());
    expect(manifest(every)).toEqual(every);
  });

  it("KIND-39: a stored kind may carry keys a newer client knows, at every level", () => {
    const newer = {
      ...POLL,
      extra: 1,
      settings: POLL.settings.map((s) => ({ ...s, hint: "x" })),
      anonymous: { ...POLL.anonymous, extra: 1 },
      results: { ...POLL.results, sort: "name" },
      options: { ...POLL.options, sort: "name" },
    };
    expect(parseKind(newer)).toEqual(POLL);
    expect(
      parseKind({ ...SIZE, options: SIZE.options.map((o) => ({ ...o, colour: "red" })) }),
    ).toEqual(SIZE);
    // ...but the rules still hold there
    expect(parseKind({ ...TIMED, closeWhen: undefined })).toBeNull();
    expect(parseKind({ ...MOOD, title: x(KIND_LIMITS.title + 1) })).toBeNull();
  });
});

describe("resolveKind / nextKind / closesNow edge cases", () => {
  it("KIND-40: resolveKind leaves the manifest as it was and asks for each rule's kind", () => {
    const gate = manifest(GATE);
    const copy = JSON.parse(JSON.stringify(gate)) as KindDef;
    const asked: string[] = [];
    const all = [manifest(SIZE), manifest(MOOD)];
    resolveKind(gate, (id) => {
      asked.push(id);
      return all.find((k) => k.id === id);
    });
    expect(asked).toEqual(["size", "mood"]);
    expect(gate).toEqual(copy);
  });

  it("KIND-41: resolveKind stops at the first rule that doesn't resolve", () => {
    const asked: string[] = [];
    const gate = manifest({ ...GATE, next: [{ kind: "zz" }, { kind: "size" }] });
    const find = (id: string): undefined => {
      asked.push(id);
    };
    expect(resolveKind(gate, find)).toBeNull();
    expect(asked).toEqual(["zz"]);
  });

  it("KIND-42: a resolved chain of exactly the depth round-trips through a room", () => {
    const link = (id: string, to: string) => manifest({ ...GATE, id, next: [{ kind: to }] });
    const set = [link("aa", "bb"), link("bb", "size"), manifest(SIZE)];
    const kind = resolveKind(set[0], (id) => set.find((k) => k.id === id));
    expect(kind?.next?.[0].kind.next?.[0].kind.id).toBe("size");
    expect(parseKind(JSON.parse(JSON.stringify(kind)))).toEqual(kind);
    // A kind that is itself nested deeper than a room may store is refused, also as a stage
    expect(resolveKind(set[0], (id) => set.find((k) => k.id === id), 2)).toBeNull();
  });

  it.each([
    [["yes"], true],
    [[undefined], false],
    [[undefined, undefined], false],
    [["no", "no"], false],
  ])("KIND-43: closeWhen { all: yes } with one voter set %o: %s", (votes, closes) => {
    expect(closesNow(resolved(TIMED), votes)).toBe(closes);
  });

  it.each([
    [["no"], true],
    [[undefined], false],
  ])("KIND-43b: all-answered with %o: %s", (votes, closes) => {
    expect(closesNow(resolved(GATE, [SIZE, MOOD]), votes)).toBe(closes);
  });

  it("KIND-44: { all } needs at least one vote; { any } needs that vote; else the next rule", () => {
    const rulesOf = (next: unknown[]) => resolved({ ...GATE, next }, [SIZE, MOOD]);
    const allYes = rulesOf([{ when: { all: "yes" }, kind: "size" }, { kind: "mood" }]);
    expect(nextKind(allYes, [])?.id).toBe("mood");
    expect(nextKind(allYes, ["yes"])?.id).toBe("size");
    const anyNo = rulesOf([{ when: { any: "no" }, kind: "size" }]);
    expect(nextKind(anyNo, [])).toBeNull();
    expect(nextKind(anyNo, ["yes", "yes"])).toBeNull();
    expect(nextKind(anyNo, ["yes", "no"])?.id).toBe("size");
  });
});

describe("a round's settings and summaries, edge cases", () => {
  const poll = resolved(POLL);
  const size = resolved(SIZE);

  it("KIND-45: parseSettings: a checkbox is only true; an empty text is no text; a url is cut", () => {
    expect(parseSettings(poll, { secret: "true", question: "" })).toEqual({});
    expect(parseSettings(poll, { secret: false })).toEqual({});
    const long = parseSettings(poll, { link: `https://x.io/${"a".repeat(500)}` });
    expect(long["link"]).toHaveLength(KIND_LIMITS.text);
    // A list that isn't one is left out; an empty list is kept
    expect(parseSettings(poll, { choices: "A,B" })).toEqual({});
    expect(parseSettings(poll, { choices: [] })).toEqual({ choices: [] });
  });

  it("KIND-46: missingSettings: optional texts and checkboxes are never missing", () => {
    expect(missingSettings(poll, { question: "Q", choices: ["A", "B"], secret: false })).toEqual(
      [],
    );
    const required = resolved({
      ...MOOD,
      settings: [
        { key: "u", label: "Ticket", type: "url" },
        { key: "t", label: "Topic", type: "text", optional: true },
      ],
    });
    expect(missingSettings(required, {})).toEqual(["Ticket"]);
    expect(missingSettings(required, { u: "https://x.io" })).toEqual([]);
    // A list counts what remains once blanks and repeats are gone
    expect(missingSettings(poll, { question: "Q", choices: [" A ", "A ", " "] })).toEqual([
      "Choice",
    ]);
  });

  it("KIND-47: promptOf fills in every placeholder, and nothing for what isn't text", () => {
    const two = resolved({
      ...MOOD,
      prompt: "{a} or {b}?",
      settings: [
        { key: "a", label: "A", type: "text" },
        { key: "b", label: "B", type: "text", optional: true },
      ],
    });
    expect(promptOf(two, { a: "Tea", b: "Coffee" })).toBe("Tea or Coffee?");
    expect(promptOf(two, { a: "Tea" })).toBe("Tea or ?");
    expect(promptOf(two, {})).toBe("or ?");
  });

  it("KIND-48: a mean with weights of 0 and below", () => {
    const signed = resolved({
      ...SIZE,
      options: [
        { value: "neg", label: "-3", weight: -3 },
        { value: "zero", label: "0", weight: 0 },
        { value: "?", label: "?" },
      ],
    });
    expect(summarize(signed, {}, ["neg", "zero"]).line).toBe("Avg: -1.5");
    expect(summarize(signed, {}, ["zero", "zero"])).toEqual({
      outcome: "0",
      line: "Avg: 0",
      celebrate: true,
    });
  });

  it("KIND-49: a three-way tie lists the options in their order; a mode only counts options", () => {
    const three = resolved({
      ...MOOD,
      options: [...MOOD.options, { value: "flat", label: "Flat" }],
    });
    expect(summarize(three, {}, ["flat", "down", "up"]).line).toBe(
      "Tie: 🟢 Up, 🔴 Down, Flat (1 each)",
    );
    expect(summarize(three, {}, ["flat", "nope", null]).line).toBe("Flat (1 of 1)");
  });

  it("KIND-50: no statistic still celebrates when asked and everyone agrees", () => {
    const cheer = resolved({
      ...POLL,
      results: { ...POLL.results, stat: "none", celebrate: "unanimous" },
    });
    const settings = { choices: ["A", "B"] };
    expect(summarize(cheer, settings, ["A", "A"])).toEqual({
      outcome: "",
      line: "2 votes",
      celebrate: true,
    });
    expect(summarize(cheer, settings, ["A", "B"]).celebrate).toBe(false);
  });

  it("KIND-51: optionLabels of a kind with typed-in options follows the round's settings", () => {
    expect(optionLabels(poll, {})).toEqual({});
    expect(optionLabels(poll, { choices: [" A ", "B", "A"] })).toEqual({ A: "A", B: "B" });
    expect(optionLabels(size, { choices: ["A"] })).toEqual({
      s: "Small",
      l: "Large",
      "?": "Not sure",
    });
  });
});

// --- Scripted kinds (games), docs/planning-poker/scripted-kinds.md ---------------------------

const HALL = {
  schema: 1,
  id: "hall",
  title: "Hall",
  prompt: "{hp} HP, rolled {roll}. Which door?",
  options: [
    { value: "h-left", label: "Left", weight: 1 },
    { value: "h-right", label: "Right", weight: 3 },
  ],
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-option", stat: "none" },
  closeWhen: "all-answered",
  defaultValue: "h-left",
  timer: { seconds: 3, autostart: true },
  script: {
    roll: 20,
    rules: [
      {
        when: [{ is: ["roll", ">=", 10] }, { any: "h-left" }],
        set: [
          ["hp", "-", 1],
          ["gold", "+", "count.h-right"],
        ],
        goto: "end",
      },
      { when: [{ is: ["mean", ">", "votes"] }], goto: "hall" },
      { set: [["gold", "=", 0]] },
    ],
  },
};
const END = {
  schema: 1,
  id: "end",
  title: "The end",
  prompt: "You leave with {gold} gold.",
  options: [
    { value: "e-yay", label: "Yay" },
    { value: "e-boo", label: "Boo" },
  ],
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-person", stat: "none" },
};
const GAME = {
  schema: 1,
  id: "dungeon",
  title: "Dungeon",
  prompt: "{hero} has {hp} HP and {gold} gold. A door.",
  settings: [{ key: "hero", label: "Hero", type: "text", optional: true }],
  options: [
    { value: "s0-go", label: "Enter" },
    { value: "s0-run", label: "Also enter" },
  ],
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-person", stat: "none" },
  closeWhen: "all-answered",
  script: {
    vars: { hp: 3, gold: 0 },
    scenes: [HALL, END],
    maxSteps: 50,
    show: ["hp", "roll"],
    roll: 6,
    rules: [
      { when: [{ top: "s0-go" }], set: [["gold", "+", "roll"]], goto: "hall" },
      { goto: "hall" },
    ],
  },
};

/** The game as a test changes it: any shape at all. */
// biome-ignore lint/suspicious/noExplicitAny: the tests break the fixture in every way
type Loose = any;

/** A copy of GAME, changed by `change` (which may mutate it freely). */
function gameWith(change: (game: Loose) => void): unknown {
  const game = structuredClone(GAME);
  change(game);
  return game;
}

describe("scripted kinds: the manifest check", () => {
  it("KIND-S01: accepts a game, scenes and every script key included, as it is", () => {
    expect(problemsOf(GAME)).toEqual([]);
    expect(manifest(GAME)).toEqual(GAME);
    expect(Object.keys(GAME.script).sort()).toEqual([...KIND_KEYS.script].sort());
    // The stored game reads back the same, and resolves to itself
    expect(parseKind(JSON.parse(JSON.stringify(manifest(GAME))))).toEqual(GAME);
    expect(resolveKind(manifest(GAME), () => undefined)).toEqual(GAME);
  });

  it("KIND-S02: one condition alone is stored as a list of one", () => {
    const kind = manifest(gameWith((g) => (g.script.rules[0].when = { top: "s0-go" })));
    expect(kind.script?.rules?.[0]?.when).toEqual([{ top: "s0-go" }]);
  });

  it("KIND-S03: a kind without script reads exactly as before (no new keys)", () => {
    for (const raw of [SIZE, MOOD, POLL, GATE]) expect(manifest(raw)).toStrictEqual(raw);
    for (const raw of [SIZE, MOOD, POLL]) expect(parseKind(raw)).toStrictEqual(raw);
    const gate = resolved(GATE, [SIZE, MOOD]);
    expect(parseKind(JSON.parse(JSON.stringify(gate)))).toStrictEqual(gate);
    const timed = { ...MOOD, closeWhen: { all: "up" }, timer: { seconds: 60 } };
    expect(parseKind(timed)?.timer).toStrictEqual({ seconds: 60 });
    // Its limits stay: the longer prompt and variable placeholders are for games only
    expect(problemsOf({ ...MOOD, prompt: "x".repeat(KIND_LIMITS.prompt + 1) })).toEqual([
      `"prompt" must be a text of up to ${KIND_LIMITS.prompt} characters (it may be empty)`,
    ]);
    expect(problemsOf({ ...MOOD, prompt: "{roll}" })).toEqual([
      '"prompt": {roll} must name a "text" setting',
    ]);
  });

  it("KIND-S04: timer.autostart allows down to autostartMin seconds, and only true", () => {
    const timer = (t: unknown) => ({
      ...GATE,
      next: undefined,
      closeWhen: "all-answered",
      timer: t,
    });
    expect(manifest(timer({ seconds: 3, autostart: true })).timer).toEqual({
      seconds: 3,
      autostart: true,
    });
    expect(problemsOf(timer({ seconds: 2, autostart: true }))).toEqual([
      '"timer.seconds" must be a whole number from 3 to 600',
    ]);
    expect(problemsOf(timer({ seconds: 3 }))).toEqual([
      '"timer.seconds" must be a whole number from 10 to 600',
    ]);
    expect(problemsOf(timer({ seconds: 30, autostart: false }))).toEqual([
      '"timer.autostart" can only be true',
    ]);
    // It would start (and lock the form) before anyone could fill the form in
    const withSetting = {
      ...timer({ seconds: 30, autostart: true }),
      settings: [{ key: "item", label: "Item", type: "text", optional: true }],
    };
    expect(problemsOf(withSetting)).toEqual(['"timer.autostart" can\'t go with "settings"']);
  });

  it("KIND-S12: script.show names variables or roll, once each, on the root only", () => {
    expect(manifest(gameWith((g) => (g.script.show = []))).script?.show).toEqual([]);
    expect(problemsOf(gameWith((g) => (g.script.show = ["mana"])))).toEqual([
      'script.show[0] must be a variable of the game or "roll"',
    ]);
    expect(problemsOf(gameWith((g) => (g.script.show = ["hp", "hp"])))).toEqual([
      '"script.show": "hp" appears twice',
    ]);
    expect(problemsOf(gameWith((g) => (g.script.scenes[0].script = { show: ["hp"] })))).toEqual([
      'script.scenes[0]: "script.show": only the game itself (not a scene) may have it',
    ]);
  });

  it.each<[string, (g: Loose) => void, string]>([
    // script itself
    [
      "script without scenes",
      (g) => delete g.script.scenes,
      '"script" needs "scenes": a script makes the kind a game',
    ],
    ["vars without scenes", (g) => delete g.script.scenes, '"script.vars" needs "script.scenes"'],
    ["script not an object", (g) => (g.script = 3), '"script" must be an object'],
    ["unknown script key", (g) => (g.script.loop = 1), '"script" has an unknown key "loop"'],
    ["no scenes", (g) => (g.script.scenes = []), '"script.scenes" must be a list of 1 to 40'],
    [
      "too many scenes",
      (g) => (g.script.scenes = Array.from({ length: 41 }, (_, i) => ({ ...END, id: `end${i}` }))),
      '"script.scenes" must be a list of 1 to 40',
    ],
    [
      "maxSteps 0",
      (g) => (g.script.maxSteps = 0),
      '"script.maxSteps" must be a whole number from 1 to 1000',
    ],
    [
      "maxSteps 1001",
      (g) => (g.script.maxSteps = 1001),
      '"script.maxSteps" must be a whole number from 1 to 1000',
    ],
    ["roll 1", (g) => (g.script.roll = 1), '"script.roll" must be a whole number from 2 to 100'],
    [
      "roll 101",
      (g) => (g.script.roll = 101),
      '"script.roll" must be a whole number from 2 to 100',
    ],
    [
      "script with next",
      (g) => (g.next = [{ kind: "size" }]),
      `"next" can't go with "script" (use its rules' "goto")`,
    ],
    // vars
    ["no vars", (g) => (g.script.vars = {}), '"script.vars" must be an object of 1 to 8 variables'],
    [
      "nine vars",
      (g) =>
        (g.script.vars = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`v${i}`, 0]))),
      '"script.vars" must be an object of 1 to 8 variables',
    ],
    [
      "bad var name",
      (g) => (g.script.vars["Hp"] = 1),
      'script.vars: "Hp" must be a short camelCase name',
    ],
    [
      "reserved var name",
      (g) => (g.script.vars.votes = 1),
      'script.vars: "votes" is a reserved name (roll, votes, mean, count)',
    ],
    [
      "var not whole",
      (g) => (g.script.vars.hp = 1.5),
      "script.vars.hp must be a whole number within ±1000000 (its start value)",
    ],
    [
      "var too big",
      (g) => (g.script.vars.hp = 1_000_001),
      "script.vars.hp must be a whole number within ±1000000 (its start value)",
    ],
    [
      "var named as a setting",
      (g) => (g.script.vars.hero = 1),
      'setting "hero" has the name of a variable',
    ],
    // rules
    ["rules without closeWhen", (g) => delete g.closeWhen, '"script.rules" needs "closeWhen"'],
    [
      "nine rules",
      (g) => (g.script.rules = Array.from({ length: 9 }, () => ({}))),
      '"script.rules" must be a list of 1 to 8',
    ],
    [
      "unknown rule key",
      (g) => (g.script.rules[1].otherwise = "x"),
      'script.rules[1] has an unknown key "otherwise"',
    ],
    [
      "goto nowhere",
      (g) => (g.script.rules[1].goto = "attic"),
      "script.rules[1].goto must be the id of one of the game's scenes (not the game's own)",
    ],
    [
      "goto the root",
      (g) => (g.script.rules[1].goto = "dungeon"),
      "script.rules[1].goto must be the id of one of the game's scenes (not the game's own)",
    ],
    // conditions
    [
      "five conditions",
      (g) => (g.script.rules[0].when = Array(5).fill({ top: "s0-go" })),
      "script.rules[0].when must be a list of 1 to 4",
    ],
    [
      "two keys",
      (g) => (g.script.rules[0].when = [{ top: "s0-go", any: "s0-go" }]),
      'script.rules[0].when[0] must be one of { "all" }, { "any" }, { "top" } or { "is" }',
    ],
    [
      "unknown condition key",
      (g) => (g.script.rules[0].when = { most: "s0-go" }),
      'script.rules[0].when has an unknown key "most"',
    ],
    [
      "top of no option",
      (g) => (g.script.rules[0].when = [{ top: "s1" }]),
      "script.rules[0].when[0].top must be the value of one of the fixed options",
    ],
    [
      "all of no option",
      (g) => (g.script.rules[0].when = { all: "s1" }),
      "script.rules[0].when.all must be the value of one of the fixed options",
    ],
    [
      "is of two",
      (g) => (g.script.rules[0].when = [{ is: ["hp", "="] }]),
      "script.rules[0].when[0].is must be [a, op, b] with op one of = != < <= > >=",
    ],
    [
      "is with a bad op",
      (g) => (g.script.rules[0].when = [{ is: ["hp", "==", 1] }]),
      "script.rules[0].when[0].is must be [a, op, b] with op one of = != < <= > >=",
    ],
    [
      "is of an unknown name",
      (g) => (g.script.rules[0].when = [{ is: ["mana", ">", 1] }]),
      'script.rules[0].when[0].is: each side must be an integer within ±1000000, a variable, "roll", "votes", "mean" or "count.<option value>"',
    ],
    [
      "is of a fraction",
      (g) => (g.script.rules[0].when = [{ is: ["hp", ">", 0.5] }]),
      'script.rules[0].when[0].is: each side must be an integer within ±1000000, a variable, "roll", "votes", "mean" or "count.<option value>"',
    ],
    [
      "count of no option",
      (g) => (g.script.rules[0].when = [{ is: ["count.s1", ">", 0] }]),
      'script.rules[0].when[0].is: each side must be an integer within ±1000000, a variable, "roll", "votes", "mean" or "count.<option value>"',
    ],
    [
      "bare count",
      (g) => (g.script.rules[0].when = [{ is: ["count", ">", 0] }]),
      'script.rules[0].when[0].is: each side must be an integer within ±1000000, a variable, "roll", "votes", "mean" or "count.<option value>"',
    ],
    // sets
    [
      "five sets",
      (g) => (g.script.rules[0].set = Array(5).fill(["hp", "+", 1])),
      "script.rules[0].set must be a list of 1 to 4",
    ],
    [
      "set with a bad op",
      (g) => (g.script.rules[0].set = [["hp", "^", 2]]),
      "script.rules[0].set[0] must be [variable, op, operand] with op one of = + - * / %",
    ],
    [
      "set of an undeclared variable",
      (g) => (g.script.rules[0].set = [["mana", "+", 1]]),
      'script.rules[0].set[0]: "mana" is not a variable of the game',
    ],
    [
      "set of roll",
      (g) => (g.script.rules[0].set = [["roll", "=", 1]]),
      'script.rules[0].set[0]: "roll" is not a variable of the game',
    ],
    [
      "set to a text",
      (g) => (g.script.rules[0].set = [["hp", "=", "lots"]]),
      'script.rules[0].set[0]: the operand must be an integer within ±1000000, a variable, "roll", "votes", "mean" or "count.<option value>"',
    ],
    // prompts
    [
      "placeholder of no variable",
      (g) => (g.prompt = "{mana}"),
      '"prompt": {mana} must name a "text" setting, a variable of the game or "roll"',
    ],
    [
      "prompt of 301",
      (g) => (g.prompt = "x".repeat(301)),
      '"prompt" must be a text of up to 300 characters (it may be empty)',
    ],
    // scenes
    [
      "a scene's vars",
      (g) => (g.script.scenes[0].script.vars = { mp: 1 }),
      'script.scenes[0]: "script.vars": only the game itself (not a scene) may have it',
    ],
    [
      "a scene's scenes",
      (g) => (g.script.scenes[0].script.scenes = [END]),
      'script.scenes[0]: "script.scenes": only the game itself (not a scene) may have it',
    ],
    [
      "a scene's maxSteps",
      (g) => (g.script.scenes[0].script.maxSteps = 5),
      'script.scenes[0]: "script.maxSteps": only the game itself (not a scene) may have it',
    ],
    [
      "a scene's next",
      (g) => (g.script.scenes[1].next = [{ kind: "size" }]),
      `script.scenes[1]: "next" needs "closeWhen"`,
    ],
    [
      "a scene's next",
      (g) => (g.script.scenes[1].next = [{ kind: "size" }]),
      'script.scenes[1]: next[0].kind: a scene can\'t have "next"',
    ],
    [
      "a scene's unknown key",
      (g) => (g.script.scenes[1].colour = "red"),
      'script.scenes[1]: the kind has an unknown key "colour"',
    ],
    [
      "a broken scene",
      (g) => (g.script.scenes[1].title = ""),
      'script.scenes[1]: "title" must be 1 to 40 characters',
    ],
    [
      "a scene's bad goto",
      (g) => (g.script.scenes[0].script.rules[2].goto = "dungeon"),
      "script.scenes[0]: script.rules[2].goto must be the id of one of the game's scenes (not the game's own)",
    ],
    [
      "a scene's undeclared variable",
      (g) => (g.script.scenes[0].prompt = "{mp}"),
      'script.scenes[0]: "prompt": {mp} must name a "text" setting, a variable of the game or "roll"',
    ],
    [
      "a scene's setting named as a variable",
      (g) => (g.script.scenes[1].settings = [{ key: "gold", label: "G", type: "text" }]),
      'script.scenes[1]: setting "gold" has the name of a variable',
    ],
    [
      "a scene's top of another scene's option",
      (g) => (g.script.scenes[0].script.rules[0].when[1] = { top: "s0-go" }),
      "script.scenes[0]: script.rules[0].when[1].top must be the value of one of the fixed options",
    ],
    [
      "a scene's rules without closeWhen",
      (g) => delete g.script.scenes[0].closeWhen,
      'script.scenes[0]: "script.rules" needs "closeWhen"',
    ],
    ["a scene id twice", (g) => (g.script.scenes[1].id = "hall"), 'scene id "hall" appears twice'],
    [
      "a scene with the game's id",
      (g) => (g.script.scenes[1].id = "dungeon"),
      'script.scenes[1].id "dungeon" is the game\'s own id',
    ],
  ])("KIND-S05: refuses %s", (_, change, problem) => {
    expect(problemsOf(gameWith(change))).toContain(problem);
  });

  it("KIND-S06: a game's limits: 40 scenes, 8 vars, 8 rules, 4 conditions and sets, ±intMax", () => {
    const L = KIND_LIMITS;
    const big = gameWith((g) => {
      g.script.vars = Object.fromEntries(
        Array.from({ length: L.vars }, (_, i) => [`v${i}`, L.intMax]),
      );
      g.script.vars.v0 = -L.intMax;
      g.prompt = "x".repeat(L.scenePrompt);
      g.script.scenes = Array.from({ length: L.scenes }, (_, i) => ({
        ...END,
        prompt: "",
        id: `end${i}`,
      }));
      g.script.maxSteps = L.maxSteps;
      g.script.show = [...Object.keys(g.script.vars), "roll"];
      g.script.roll = L.rollMax;
      g.script.rules = Array.from({ length: L.scriptRules }, () => ({
        when: Array(L.conditions).fill({ is: ["v0", "<", L.intMax] }),
        set: Array(L.sets).fill(["v1", "-", -L.intMax]),
        goto: "end0",
      }));
    });
    expect(problemsOf(big)).toEqual([]);
  });

  it("KIND-S07: a scene's own script may be empty or hold only roll", () => {
    expect(problemsOf(gameWith((g) => (g.script.scenes[1].script = {})))).toEqual([]);
    expect(problemsOf(gameWith((g) => (g.script.scenes[1].script = { roll: 6 })))).toEqual([]);
  });
});

describe("scripted kinds: resolving and stored kinds", () => {
  it("KIND-S08: a next rule can't lead to a game, in a manifest set or a stored kind", () => {
    const game = manifest(GAME);
    const gate = manifest({ ...GATE, next: [{ kind: "dungeon" }] });
    expect(resolveKind(gate, (id) => (id === "dungeon" ? game : undefined))).toBeNull();
    expect(parseKind({ ...GATE, next: [{ kind: GAME }] })).toBeNull();
    // ...nor to one of its scenes on its own
    expect(parseKind({ ...GATE, next: [{ kind: { ...END, script: {} } }] })).toBeNull();
  });

  it("KIND-S09: a scene on its own (scene form) is a stored kind, its names checked by form only", () => {
    const hall = { ...HALL, prompt: `${"x".repeat(250)} {hp} {anything}` };
    expect(parseKind(hall)).toEqual(hall);
    expect(parseKind({ ...END, script: {} })).toEqual({ ...END, script: {} });
    // The root in scene form: no vars, scenes, maxSteps or show
    const { vars: _v, scenes: _s, maxSteps: _m, show: _h, ...rootScript } = GAME.script;
    const root = { ...GAME, script: rootScript };
    expect(parseKind(root)).toEqual(root);
    // Badly formed names are still refused, and root-only keys need scenes
    expect(parseKind({ ...HALL, prompt: "{Bad name}" })).toBeNull();
    expect(
      parseKind({ ...HALL, script: { ...HALL.script, rules: [{ goto: "Not An Id" }] } }),
    ).toBeNull();
    expect(parseKind({ ...HALL, script: { rules: [{ set: [["votes", "=", 1]] }] } })).toBeNull();
    expect(parseKind({ ...HALL, script: { ...HALL.script, vars: { hp: 1 } } })).toBeNull();
    expect(parseKind({ ...HALL, script: { ...HALL.script, maxSteps: 3 } })).toBeNull();
    expect(parseKind({ ...HALL, script: { ...HALL.script, show: ["hp"] } })).toBeNull();
    // A stand-alone scene is no manifest
    expect(problemsOf(HALL)).toContain('"script" needs "scenes": a script makes the kind a game');
  });

  it("KIND-S10: a stored game may carry keys a newer client knows; its rules still hold", () => {
    const newer = gameWith((g) => {
      g.script.music = "doom";
      g.script.rules[1].delay = 3;
      g.script.scenes[0].extra = 1;
    });
    expect(parseKind(newer)).toEqual(GAME);
    expect(parseKind(gameWith((g) => (g.script.rules[1].goto = "attic")))).toBeNull();
  });

  it("KIND-S11: promptOf fills placeholders from text settings, then from variables", () => {
    const game = parseKind(GAME) as ResolvedKind;
    expect(promptOf(game, { hero: "Ada" }, { hp: 3, gold: -2, roll: 0 })).toBe(
      "Ada has 3 HP and -2 gold. A door.",
    );
    expect(promptOf(game, {})).toBe("has  HP and  gold. A door.");
    // A setting wins over a variable of the same name
    expect(promptOf(game, { hero: "Ada" }, { hero: 1 })).toBe("Ada has  HP and  gold. A door.");
  });
});
