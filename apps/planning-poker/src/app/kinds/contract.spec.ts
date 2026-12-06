// What every kind a room can pick must hold: point voting and each plugin kind
// (apps/planning-poker/plugins), whatever it declares. A plugin that passes
// scripts/check-plugins.ts passes here too; these tests are why that is enough.
import { TestBed } from "@angular/core/testing";
import { describe, expect, it } from "vitest";
import { createRoomServiceStub } from "../../testing/room-service-stub";
import { BallotComponent } from "../room/ballot/ballot";
import { RoomService } from "../services/room.service";
import {
  checkManifest,
  KIND_LIMITS,
  missingSettings,
  nextKind,
  optionsOf,
  optionText,
  parseKind,
  parseSettings,
  parseVote,
  type ResolvedKind,
  resolveKind,
  type Settings,
  type SettingValue,
  summarize,
} from "../shared/kind";
import { DISABLED_KINDS, roomKind, roundEntry } from "../shared/kind-room";
import { isGame } from "../shared/kind-script";
import { CORE_MANIFESTS, DEFAULT_KIND, POINTS } from "./core";
import points from "./core/points.json";
import { PLUGIN_KINDS } from "./plugins.generated";
import { loadPluginKinds } from "./registry";

const RESERVED = ["points"];
const GARBAGE: unknown[] = [
  undefined,
  null,
  0,
  -1,
  NaN,
  "",
  " ",
  "__proto__",
  "constructor",
  true,
  [],
  [[]],
  {},
  { value: "1" },
  "x".repeat(10_000),
];

/** Settings that complete the kind's form: a text per field, enough items per list. */
function filledIn(kind: ResolvedKind): Settings {
  const settings: Record<string, SettingValue> = {};
  for (const field of kind.settings ?? []) {
    if (field.type === "list") {
      settings[field.key] = Array.from({ length: field.min }, (_, i) => `Option ${i + 1}`);
    } else if (field.type !== "checkbox") {
      settings[field.key] = field.type === "url" ? "https://example.com/1" : "Sample";
    }
  }
  return settings;
}

const plugins = PLUGIN_KINDS.flatMap(
  (kind) =>
    resolveKind(kind, (id) => [...PLUGIN_KINDS, ...CORE_MANIFESTS].find((k) => k.id === id)) ?? [],
);
// Every kind a room can end up playing: the ones it can pick and the ones those lead to
const stages = (kind: ResolvedKind): ResolvedKind[] => [
  kind,
  ...(kind.next ?? []).flatMap((rule) => stages(rule.kind)),
];
const playable = [POINTS, ...plugins].flatMap(stages);

describe("the registry", () => {
  it("CONTRACT-01: point voting is a manifest like any other", () => {
    expect(checkManifest(points).problems).toBeNull();
    expect(POINTS.id).toBe("points");
    expect(roomKind(POINTS)).toEqual(POINTS);
  });

  it("CONTRACT-01b: point voting keeps the hand-coded deck it replaced", () => {
    const deck = Array.isArray(POINTS.options) ? POINTS.options : [];
    expect(deck.map((o) => o.value)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "5",
      "8",
      "13",
      "21",
      "34",
      "55",
      "89",
      "?",
    ]);
    for (const option of deck) {
      expect(option.label, option.value).toBe(option.value);
      expect(option.weight, option.value).toBe(
        option.value === "?" ? undefined : Number(option.value),
      );
    }
  });

  it("CONTRACT-01c: the default kind only closes on Reveal", () => {
    // party/server.ts plays a room with no stored kind as this: nothing to close on its own,
    // time or move on
    expect(DEFAULT_KIND).toBe(POINTS);
    expect(DEFAULT_KIND.closeWhen).toBeUndefined();
    expect(DEFAULT_KIND.timer).toBeUndefined();
    expect(DEFAULT_KIND.next ?? []).toEqual([]);
  });

  it("CONTRACT-02: every plugin manifest is valid and resolves", () => {
    for (const kind of PLUGIN_KINDS) expect(checkManifest(kind).problems, kind.id).toBeNull();
    expect(plugins.map((kind) => kind.id)).toEqual(PLUGIN_KINDS.map((kind) => kind.id));
  });

  it("CONTRACT-03: plugin ids are unique and leave the built-in ones alone", () => {
    const ids = PLUGIN_KINDS.map((kind) => kind.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => RESERVED.includes(id))).toEqual([]);
  });

  it("CONTRACT-04: the app loads every plugin kind that isn't switched off", async () => {
    const loaded = await loadPluginKinds();
    expect(loaded).toEqual(plugins.filter((kind) => !DISABLED_KINDS.includes(kind.id)));
  });

  it("CONTRACT-05: the kill switch names kinds that exist", () => {
    const ids = PLUGIN_KINDS.map((kind) => kind.id);
    expect(DISABLED_KINDS.filter((id) => !ids.includes(id))).toEqual([]);
  });
});

describe.each(playable.map((kind) => [kind.id, kind] as const))("kind %s", (_, kind) => {
  const settings = filledIn(kind);
  const options = optionsOf(kind, settings);

  it("CONTRACT-06: survives a room: stored and read back, it is the same kind", () => {
    expect(parseKind(JSON.parse(JSON.stringify(kind)))).toEqual(kind);
    // A game is one manifest with all its scenes, held to its own limit (minified)
    const limit = isGame(kind) ? KIND_LIMITS.gameBytes : 16_384;
    expect(JSON.stringify(kind).length).toBeLessThan(limit);
  });

  it("CONTRACT-07: can be voted on once its form is filled in", () => {
    expect(missingSettings(kind, settings)).toEqual([]);
    expect(options.length).toBeGreaterThanOrEqual(2);
    expect(options.length).toBeLessThanOrEqual(KIND_LIMITS.options);
    for (const option of options)
      expect(parseVote(kind, settings, option.value)).toBe(option.value);
  });

  it("CONTRACT-08: an empty round sums up without a result", () => {
    for (const s of [settings, {}]) {
      const summary = summarize(kind, s, []);
      expect(summary.outcome).toBe("");
      expect(summary.line).not.toBe("");
      expect(summary.celebrate).toBe(false);
    }
  });

  it("CONTRACT-09: every option can be voted for and summed up", () => {
    for (const option of options) {
      const summary = summarize(kind, settings, [option.value, option.value]);
      expect(typeof summary.outcome).toBe("string");
      expect(summary.line).not.toBe("");
      // Two equal votes celebrate exactly when the kind asks for it and the option counts
      const counts = option.weight !== undefined || options.every((o) => o.weight === undefined);
      expect(summary.celebrate).toBe(kind.results.celebrate === "unanimous" && counts);
    }
    expect(
      summarize(
        kind,
        settings,
        options.map((o) => o.value),
      ).line,
    ).not.toBe("");
  });

  it("CONTRACT-10: garbage is never a vote, a setting or a crash", () => {
    for (const junk of GARBAGE) {
      expect(parseVote(kind, settings, junk)).toBeNull();
      expect(() => parseSettings(kind, junk)).not.toThrow();
      const fromJunk = parseSettings(
        kind,
        Object.fromEntries((kind.settings ?? []).map((f) => [f.key, junk])),
      );
      expect(() => optionsOf(kind, fromJunk)).not.toThrow();
      expect(() => missingSettings(kind, fromJunk)).not.toThrow();
    }
    expect(summarize(kind, settings, GARBAGE)).toEqual(summarize(kind, settings, []));
    expect(() => nextKind(kind, GARBAGE as string[])).not.toThrow();
  });

  it("CONTRACT-11: a closed round is recorded with what it meant", () => {
    const ballots = Object.fromEntries(options.map((option, i) => [`p${i}`, option.value]));
    const entry = roundEntry(kind, settings, ballots, {}, "Story", 1);
    expect(entry).toMatchObject({ story: "Story", kindId: kind.id, kindTitle: kind.title });
    expect(Object.keys(entry.labels ?? {}).sort()).toEqual(options.map((o) => o.value).sort());
    expect(Object.keys(entry.votes)).toHaveLength(options.length);
  });

  it("CONTRACT-12: after any round comes a playable kind, or none", () => {
    const rounds = [[], ...options.map((o) => [o.value]), options.map((o) => o.value)];
    for (const votes of rounds) {
      const next = nextKind(kind, votes);
      if (next) expect(playable).toContainEqual(next);
    }
    // Only a round the server closes can lead anywhere
    if (!kind.closeWhen) expect(kind.next).toBeUndefined();
  });

  it("CONTRACT-13: the ballot shows one control per option", () => {
    const stub = createRoomServiceStub();
    stub.kind.set(kind);
    stub.settings.set(settings);
    TestBed.configureTestingModule({ providers: [{ provide: RoomService, useValue: stub }] });
    const fixture = TestBed.createComponent(BallotComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const controls = el.querySelectorAll(
      kind.ballot === "cards" ? "wa-button.poker-card" : "wa-radio",
    );
    expect(Array.from(controls, (c) => c.textContent?.trim())).toEqual(options.map(optionText));

    // ...and none while the form is incomplete
    if (missingSettings(kind, {}).length > 0) {
      stub.settings.set({});
      fixture.detectChanges();
      expect(el.querySelectorAll("wa-radio, wa-button")).toHaveLength(0);
    }
  });
});
