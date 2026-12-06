// Every plugins/<id>/kind.json as it is on disk: read, checked and resolved the way
// scripts/check-plugins.ts does, then played the way a room and the server play it. The generic
// contract (src/app/kinds/contract.spec.ts) holds for any kind; these pin what each one means.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_MANIFESTS, POINTS } from "../src/app/kinds/core";
import { PLUGIN_KINDS } from "../src/app/kinds/plugins.generated";
import {
  checkManifest,
  closesNow,
  isAnonymous,
  type KindDef,
  missingSettings,
  nextKind,
  optionsOf,
  parseKind,
  type ResolvedKind,
  resolveKind,
  summarize,
} from "../src/app/shared/kind";
import { roomKind } from "../src/app/shared/kind-room";

const DIR = join(import.meta.dirname, "../plugins");
const folders = readdirSync(DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const manifests: KindDef[] = folders.map((folder) => {
  const checked = checkManifest(JSON.parse(readFileSync(join(DIR, folder, "kind.json"), "utf8")));
  if (checked.problems) throw new Error(`${folder}: ${checked.problems.join("; ")}`);
  return checked.kind;
});
/** A plugin kind, or a core one (a plugin's `next` may lead to Point voting). */
const find = (id: string) => [...manifests, ...CORE_MANIFESTS].find((kind) => kind.id === id);

function plugin(id: string): ResolvedKind {
  const manifest = find(id);
  const kind = manifest && resolveKind(manifest, find);
  if (!kind) throw new Error(`no playable plugin kind ${id}`);
  return kind;
}

describe("plugins/*/kind.json", () => {
  it.each(folders)(
    "PKIND-01: %s is valid, named after its folder, resolves and plays in a room",
    (folder) => {
      const manifest = find(folder);
      expect(manifest?.id).toBe(folder);
      const kind = plugin(folder);
      expect(roomKind(JSON.parse(JSON.stringify(kind)))).toEqual(kind);
    },
  );

  it("PKIND-02: the generated list is the folder's manifests, in folder order", () => {
    expect(PLUGIN_KINDS).toEqual(manifests);
  });

  it("PKIND-03: smaller-or-poker leads on to smaller-than-5 only when everyone said <5", () => {
    const combo = plugin("smaller-or-poker");
    expect(combo.closeWhen).toBe("all-answered");
    expect(combo.record).toBe(false);
    expect(nextKind(combo, ["lt5", "lt5"])?.id).toBe("smaller-than-5");
    // Otherwise on to Point voting, the core deck
    expect(nextKind(combo, ["lt5", "unsure"])).toEqual(POINTS);
    expect(nextKind(combo, [])?.id).toBe("points");
    expect(nextKind(combo, ["lt5"])).toEqual(plugin("smaller-than-5"));
    expect(closesNow(combo, ["lt5", undefined])).toBe(false);
    expect(closesNow(combo, ["lt5", "unsure"])).toBe(true);
  });

  it("PKIND-04: confidence closes once everyone is confident, or when its minute is up", () => {
    const check = plugin("confidence");
    expect(check.timer).toEqual({ seconds: 60 });
    expect(check.defaultValue).toBe("no");
    expect(closesNow(check, ["yes", "yes"])).toBe(true);
    expect(closesNow(check, ["yes", undefined])).toBe(false);
    expect(missingSettings(check, {})).toEqual(["Item name"]);
    expect(summarize(check, {}, ["yes", "no", "yes"]).line).toBe("✅ Confident (2 of 3)");
  });

  it("PKIND-05: poll asks the room for its question and options, and may be anonymous", () => {
    const poll = plugin("poll");
    expect(missingSettings(poll, { options: ["A"] })).toEqual(["Question", "Option"]);
    const settings = { question: "Lunch?", options: ["Pizza", "Sushi"], anonymous: true };
    expect(missingSettings(poll, settings)).toEqual([]);
    expect(optionsOf(poll, settings).map((o) => o.value)).toEqual(["Pizza", "Sushi"]);
    expect(isAnonymous(poll, settings)).toBe(true);
    expect(summarize(poll, settings, ["Sushi", "Pizza", "Sushi"]).line).toBe("Sushi (2 of 3)");
    expect(poll.closeWhen).toBeUndefined();
  });

  it("PKIND-06: Point voting (core, a combo's stage) averages its numbers and leaves ? out", () => {
    const deck = POINTS;
    expect(deck.settings?.map((s) => s.key)).toEqual(["ticket"]);
    expect(summarize(deck, {}, ["1", "89", "?"])).toEqual({
      outcome: "45",
      line: "Avg: 45",
      celebrate: false,
    });
    expect(summarize(deck, {}, ["8", "8", "?"]).celebrate).toBe(true);
  });

  it("PKIND-07: smaller-than-5 and triage are revealed by a person, with a default", () => {
    for (const id of ["smaller-than-5", "triage"]) {
      const kind = plugin(id);
      expect(kind.closeWhen, id).toBeUndefined();
      expect(kind.next, id).toBeUndefined();
      expect(
        optionsOf(kind, {}).map((o) => o.value),
        id,
      ).toContain(kind.defaultValue);
    }
    expect(summarize(plugin("smaller-than-5"), {}, ["lt5", "1"]).line).toBe("Avg: 2");
    expect(plugin("triage").visibility).toBe("live");
    // What a room stores reads back as the same kind
    expect(parseKind(JSON.parse(JSON.stringify(plugin("triage"))))).toEqual(plugin("triage"));
  });
});
