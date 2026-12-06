// The check path of saved voting types (custom-kind.ts): what the Worker runs on save and read,
// and the editor as you type, so a problem reads the same in all three.
import { afterEach, describe, expect, it } from "vitest";
import {
  brokenBySave,
  canonicalText,
  checkCustomKind,
  manifestSize,
  manifestTitle,
  type SavedKind,
  typesNaming,
} from "./custom-kind";
import { checkManifest, KIND_LIMITS, type KindDef } from "./kind";
import { DISABLED_KINDS } from "./kind-room";
import { LIMITS } from "./team-api";

const ID = `custom-${"1".repeat(20)}`;
const manifest = (id: string, over: Record<string, unknown> = {}) => ({
  schema: 1,
  id,
  title: `Kind ${id}`,
  prompt: "",
  options: [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ],
  ballot: "radios",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mode" },
  ...over,
});
const gate = (id: string, ...next: string[]) =>
  manifest(id, { closeWhen: "all-answered", next: next.map((kind) => ({ kind })) });
const saved = (n: number, m: unknown, updatedAt = n): SavedKind => ({
  id: `custom-${String(n).padStart(20, "0")}`,
  manifest: m,
  updatedAt,
});
const asKind = (m: unknown): KindDef => {
  const checked = checkManifest(m);
  if (checked.problems) throw new Error(checked.problems.join("; "));
  return checked.kind;
};

describe("checkCustomKind", () => {
  it("CK-01: a valid manifest resolves to a kind with its own custom- id", () => {
    const check = checkCustomKind(manifest("triage"), ID, 5, []);
    expect(check.problems).toBeNull();
    if (check.problems) return;
    expect(check.kind.id).toBe("triage");
    expect(check.resolved.id).toBe(ID);
    expect(check.rev).toBe(5);
    expect(check.stages).toEqual([]);
  });

  it("CK-02: checkManifest's problems come through word for word", () => {
    const check = checkCustomKind(manifest("triage", { colour: "red", ballot: "dial" }), ID, 1, []);
    expect(check.problems).toEqual([
      'the kind has an unknown key "colour"',
      '"ballot" must be "cards" or "radios"',
    ]);
  });

  it("CK-03: ids that are reserved, prefixed or already yours", () => {
    expect(checkCustomKind(manifest("points"), ID, 1, []).problems).toEqual([
      '"id": "points" is the id of a built-in voting type',
    ]);
    expect(checkCustomKind(manifest("custom-x"), ID, 1, []).problems).toEqual([
      '"id": ids starting with "custom-" are reserved',
    ]);
    const taken = checkCustomKind(manifest("triage"), ID, 1, [
      saved(1, manifest("triage", { title: "Triage refinement" })),
    ]);
    expect(taken).toEqual({
      problems: ['"id": you already have a voting type with the id "triage" (Triage refinement)'],
      taken: true,
    });
  });

  it("CK-04: a next rule names one of your types, saved first", () => {
    expect(checkCustomKind(gate("combo", "smaller-than-5"), ID, 1, []).problems).toEqual([
      'next[0].kind names "smaller-than-5", which is not one of your voting types. Save that one first.',
    ]);
    // A type of yours that no longer passes the check doesn't count
    const broken = saved(1, { ...manifest("smaller-than-5"), ballot: "dial" });
    expect(checkCustomKind(gate("combo", "smaller-than-5"), ID, 1, [broken]).problems).toHaveLength(
      1,
    );
  });

  it("CK-05: stages are inlined with their kind ids; the rev is the newest", () => {
    const stage = saved(2, manifest("stage"), 90);
    const check = checkCustomKind(gate("combo", "stage", "stage"), ID, 10, [stage]);
    if (check.problems) throw new Error(check.problems.join());
    expect(check.resolved.id).toBe(ID);
    expect(check.resolved.next?.map((r) => r.kind.id)).toEqual([stage.id, stage.id]);
    expect(check.rev).toBe(90);
    expect(check.stages).toEqual([stage.id]);
  });

  it("CK-06: a chain longer than the depth is refused", () => {
    const others = [
      saved(1, gate("bb", "cc")),
      saved(2, gate("cc", "dd")),
      saved(3, manifest("dd")),
    ];
    expect(checkCustomKind(gate("aa", "bb"), ID, 1, others).problems).toEqual([
      `"next": its rules chain more than ${KIND_LIMITS.depth} voting types (or loop)`,
    ]);
  });

  it("CK-07: the size limit counts the canonical text", () => {
    const long = Array.from({ length: 24 }, (_, i) => ({
      value: `v${i}`.padEnd(40, "x"),
      label: `l${i}`.padEnd(40, "y"),
      icon: "🟢",
      weight: 1000 + i,
    }));
    const settings = Array.from({ length: 6 }, (_, i) => ({
      key: `key${i}`,
      label: `Setting ${i}`.padEnd(40, "z"),
      type: "text",
      optional: true,
      placeholder: `p${i}`.padEnd(40, "w"),
    }));
    const big = manifest("big", {
      title: "T".repeat(40),
      prompt: "P".repeat(120),
      options: long,
      settings,
    });
    const size = new TextEncoder().encode(canonicalText(asKind(big))).length;
    expect(size).toBeGreaterThan(KIND_LIMITS.bytes);
    expect(checkCustomKind(big, ID, 1, []).problems).toEqual([
      `the JSON is ${size} bytes; the limit is ${KIND_LIMITS.bytes}`,
    ]);
  });
});

describe("brokenBySave", () => {
  it("CK-10: renaming a type another one names breaks that one", () => {
    const others = [saved(1, gate("combo", "stage"))];
    expect(brokenBySave(asKind(manifest("renamed")), manifest("stage"), others)).toEqual([
      'Saving this would break "Kind combo": its "next" names "stage", which would no longer be one of your voting types.',
    ]);
    expect(brokenBySave(asKind(manifest("stage")), manifest("stage"), others)).toEqual([]);
  });

  it("CK-11: making a stage lead on too far breaks the types above it", () => {
    const others = [
      saved(1, gate("top", "middle")),
      saved(2, gate("lower", "last")),
      saved(3, manifest("last")),
    ];
    expect(brokenBySave(asKind(gate("middle", "lower")), manifest("middle"), others)).toEqual([
      'Saving this would break "Kind top": its "next" rules would chain more than 3 voting types.',
    ]);
  });

  it("CK-12: a type that was broken already isn't reported again", () => {
    const others = [saved(1, gate("combo", "missing"))];
    expect(brokenBySave(asKind(manifest("new")), null, others)).toEqual([]);
  });
});

describe("helpers", () => {
  it("CK-20: typesNaming and manifestTitle", () => {
    const others = [saved(1, gate("combo", "stage")), saved(2, manifest("plain"))];
    expect(typesNaming("stage", others).map((k) => k.id)).toEqual(["combo"]);
    expect(typesNaming("plain", others)).toEqual([]);
    expect(manifestTitle({ title: "Risk poll" }, "risk")).toBe("Risk poll");
    expect(manifestTitle({ title: " " }, "risk")).toBe("risk");
    expect(manifestTitle(null, "risk")).toBe("risk");
  });
});

describe("checkCustomKind, limits and stages", () => {
  const switchedOff = DISABLED_KINDS as string[];
  afterEach(() => {
    switchedOff.length = 0;
  });
  const bytes = (m: unknown) => new TextEncoder().encode(canonicalText(asKind(m))).length;
  /** A manifest whose canonical text is exactly `size` bytes. */
  const sized = (size: number) => {
    const options = Array.from({ length: 24 }, (_, i) => ({
      value: `v${i}`.padEnd(40, "x"),
      label: `l${i}`.padEnd(40, "y"),
      icon: "i".repeat(8),
    }));
    const base = manifest("big", { title: "B", options });
    const gap = size - bytes(base);
    const prompt = "P".repeat(Math.min(gap, 120));
    const m = { ...base, prompt, title: "B".padEnd(1 + gap - prompt.length, "T") };
    expect(bytes(m)).toBe(size);
    return m;
  };

  it("CK-07b: a manifest of exactly the byte limit is saved; one byte more is refused", () => {
    expect(checkCustomKind(sized(KIND_LIMITS.bytes), ID, 1, []).problems).toBeNull();
    expect(checkCustomKind(sized(KIND_LIMITS.bytes + 1), ID, 1, []).problems).toEqual([
      `the JSON is ${KIND_LIMITS.bytes + 1} bytes; the limit is ${KIND_LIMITS.bytes}`,
    ]);
  });

  it("CK-07c: a game is measured minified, up to gameBytes, also once resolved", () => {
    const scene = sized(KIND_LIMITS.bytes);
    const game = (scenes: number) =>
      manifest("game", {
        closeWhen: "all-answered",
        script: {
          vars: { n: 0 },
          scenes: Array.from({ length: scenes }, (_, i) => ({ ...scene, id: `s${i}` })),
          rules: [{ goto: "s0" }],
        },
      });
    const minified = (m: unknown) => new TextEncoder().encode(JSON.stringify(asKind(m))).length;
    const per = minified(game(2)) - minified(game(1));
    const fits = game(Math.floor((KIND_LIMITS.gameBytes - minified(game(0 + 1)) + per) / per));
    // More than a kind and kindResolvedBytes; pretty-printed even more than a game; but it fits
    expect(manifestSize(asKind(fits))).toBe(minified(fits));
    expect(minified(fits)).toBeGreaterThan(LIMITS.kindResolvedBytes);
    expect(minified(fits)).toBeLessThanOrEqual(KIND_LIMITS.gameBytes);
    expect(bytes(fits)).toBeGreaterThan(KIND_LIMITS.gameBytes);
    expect(checkCustomKind(fits, ID, 1, []).problems).toBeNull();
    const over = game(Math.ceil(KIND_LIMITS.gameBytes / per) + 1);
    expect(checkCustomKind(over, ID, 1, []).problems).toEqual([
      `the JSON is ${minified(over)} bytes; the limit is ${KIND_LIMITS.gameBytes}`,
    ]);
    // The save request carries the manifest as compact JSON
    expect(KIND_LIMITS.gameBytes + '{"manifest":}'.length).toBeLessThan(LIMITS.kindRequestBytes);
  });

  it("CK-08: a type whose stages inline to more than a room may store is refused", () => {
    const big = sized(KIND_LIMITS.bytes);
    const four = (to: string) => Array.from({ length: 4 }, () => to);
    const others = [saved(1, big), saved(2, gate("middle", ...four("big")))];
    const check = checkCustomKind(gate("top", ...four("middle")), ID, 1, others);
    expect(check.problems).toHaveLength(1);
    expect(check.problems?.[0]).toMatch(
      new RegExp(`^with its stages it is \\d+ bytes; the limit is ${LIMITS.kindResolvedBytes}$`),
    );
    // One stage of it fits
    expect(checkCustomKind(gate("top", "big"), ID, 1, others).problems).toBeNull();
  });

  it("CK-09: a type a room can't play (a stage switched off) is refused", () => {
    const stage = saved(2, manifest("stage"));
    switchedOff.push(stage.id);
    expect(checkCustomKind(gate("combo", "stage"), ID, 1, [stage]).problems).toEqual([
      "a room can't play it (it may be switched off)",
    ]);
    switchedOff.push(ID);
    expect(checkCustomKind(manifest("plain"), ID, 1, []).problems).toEqual([
      "a room can't play it (it may be switched off)",
    ]);
  });

  it("CK-05b: stages of stages get their kind ids too; the rev is the newest of all", () => {
    const others = [
      saved(1, gate("middle", "last"), 20),
      saved(2, manifest("last"), 300),
      saved(3, manifest("unused"), 999),
    ];
    const check = checkCustomKind(gate("top", "middle"), ID, 10, others);
    if (check.problems) throw new Error(check.problems.join());
    const middle = check.resolved.next?.[0].kind;
    expect(middle?.id).toBe(others[0].id);
    expect(middle?.next?.[0].kind.id).toBe(others[1].id);
    expect(check.rev).toBe(300);
    expect([...check.stages].sort()).toEqual([others[0].id, others[1].id].sort());
    // The manifest itself is left with its own ids
    expect(check.kind.next?.[0].kind).toBe("middle");
  });

  it("CK-05c: a chain of exactly the depth is saved", () => {
    const others = [saved(1, gate("bb", "cc")), saved(2, manifest("cc"))];
    expect(checkCustomKind(gate("aa", "bb"), ID, 1, others).problems).toBeNull();
  });

  it("CK-03b: an id taken by a type that no longer passes the check is free", () => {
    const broken = saved(1, { ...manifest("triage"), ballot: "dial" });
    expect(checkCustomKind(manifest("triage"), ID, 1, [broken]).problems).toBeNull();
  });
});

describe("brokenBySave, more", () => {
  it("CK-13: a previous version that no longer passed the check is no version", () => {
    const others = [saved(1, gate("combo", "stage"))];
    // Nothing was "stage" before (the old version was broken), so nothing new breaks
    expect(brokenBySave(asKind(manifest("renamed")), { id: "stage" }, others)).toEqual([]);
    expect(brokenBySave(asKind(manifest("renamed")), undefined, others)).toEqual([]);
  });

  it("CK-14: each type that would break is reported once", () => {
    const others = [saved(1, gate("combo", "stage", "stage")), saved(2, gate("other", "stage"))];
    expect(brokenBySave(asKind(manifest("renamed")), manifest("stage"), others)).toEqual([
      'Saving this would break "Kind combo": its "next" names "stage", which would no longer be one of your voting types.',
      'Saving this would break "Kind other": its "next" names "stage", which would no longer be one of your voting types.',
    ]);
  });
});
