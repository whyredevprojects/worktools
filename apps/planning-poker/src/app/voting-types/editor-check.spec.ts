// The editor's live check (editor-check.ts): what the person sees as they type.
import { describe, expect, it } from "vitest";
import { POINTS } from "../kinds/core";
import type { SavedKind } from "../shared/custom-kind";
import type { KindDef } from "../shared/kind";
import {
  checkEditorText,
  copyOf,
  formatText,
  NEW_KIND_ID,
  sizeLine,
  stripFence,
} from "./editor-check";

const manifest = (id: string, over: Record<string, unknown> = {}) => ({
  schema: 1,
  id,
  title: `Kind ${id}`,
  prompt: "",
  options: [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
    { value: "c", label: "C" },
  ],
  ballot: "radios",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mode" },
  ...over,
});
const saved = (n: number, m: unknown): SavedKind => ({
  id: `custom-${String(n).padStart(20, "0")}`,
  manifest: m,
  updatedAt: n,
});
const text = (m: unknown) => JSON.stringify(m);

describe("checkEditorText", () => {
  it("EDIT-01: empty, not JSON, problems, valid", () => {
    expect(checkEditorText("  ", NEW_KIND_ID, [], null)).toEqual({ state: "empty" });
    const notJson = checkEditorText("{ nope", NEW_KIND_ID, [], null);
    expect(notJson.state).toBe("not-json");
    const problems = checkEditorText(
      text(manifest("xx", { colour: "red" })),
      NEW_KIND_ID,
      [],
      null,
    );
    expect(problems).toEqual({
      state: "problems",
      problems: ['the kind has an unknown key "colour"'],
    });
    const valid = checkEditorText(text(manifest("triage")), NEW_KIND_ID, [], null);
    expect(valid).toMatchObject({
      state: "valid",
      summary: "Valid · radios · 3 options · most chosen answer",
      warning: null,
    });
  });

  it("EDIT-02: the set rules, worded for this page", () => {
    const others = [saved(1, manifest("triage", { title: "Triage refinement" }))];
    expect(checkEditorText(text(manifest("triage")), NEW_KIND_ID, others, null)).toEqual({
      state: "problems",
      problems: ['"id": you already have a voting type with the id "triage" (Triage refinement)'],
    });
    const gate = manifest("combo", { closeWhen: "all-answered", next: [{ kind: "later" }] });
    expect(checkEditorText(text(gate), NEW_KIND_ID, [], null)).toMatchObject({
      problems: [
        'next[0].kind names "later", which is not one of your voting types. Save that one first.',
      ],
    });
  });

  it("EDIT-03: a save that would break another type is a problem too", () => {
    const others = [
      saved(1, manifest("combo", { closeWhen: "all-answered", next: [{ kind: "stage" }] })),
    ];
    const check = checkEditorText(
      text(manifest("renamed")),
      saved(2, null).id,
      others,
      manifest("stage"),
    );
    expect(check).toMatchObject({ state: "problems" });
    expect(check.state === "problems" && check.problems[0]).toContain(
      'Saving this would break "Kind combo"',
    );
  });

  it("EDIT-04: a title another type has is only a warning", () => {
    const others = [saved(1, manifest("first", { title: "Same" }))];
    expect(
      checkEditorText(text(manifest("second", { title: "Same" })), NEW_KIND_ID, others, null),
    ).toMatchObject({ state: "valid", warning: "You already have a voting type called Same" });
  });
});

describe("helpers", () => {
  it("EDIT-10: a Markdown fence around pasted JSON is stripped", () => {
    expect(stripFence('```json\n{ "a": 1 }\n```')).toBe('{ "a": 1 }');
    expect(stripFence("  ```\n{}\n```  \n")).toBe("{}");
    expect(stripFence('{ "a": "```" }')).toBe('{ "a": "```" }');
  });

  it("EDIT-11: Format re-indents valid JSON and leaves the rest", () => {
    expect(formatText('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(formatText("{ nope")).toBe("{ nope");
    expect(sizeLine('{"a":1}')).toBe("0.0 of 4 KB");
    expect(sizeLine("{ nope")).toBe("0.0 of 4 KB");
  });

  it("EDIT-11b: a game counts its minified JSON against 32 KB", () => {
    const game = { id: "quest", script: { scenes: [] }, prompt: "x".repeat(2000) };
    const minified = new TextEncoder().encode(JSON.stringify(game)).length;
    expect(sizeLine(JSON.stringify(game, null, 8))).toBe(
      `${(minified / 1024).toFixed(1)} of 32 KB`,
    );
    const { script: _, ...plain } = game;
    const canonical = new TextEncoder().encode(JSON.stringify(plain, null, 2)).length;
    expect(sizeLine(JSON.stringify(plain))).toBe(`${(canonical / 1024).toFixed(1)} of 4 KB`);
  });

  it("EDIT-12: a copy gets -copy on an id that is reserved or taken", () => {
    const { next: _, ...points } = POINTS;
    expect(copyOf(points as KindDef, []).id).toBe("points-copy");
    const others = [saved(1, manifest("triage")), saved(2, manifest("triage-copy"))];
    expect(copyOf(manifest("triage") as KindDef, others).id).toBe("triage-copy-copy");
    expect(copyOf(manifest("fresh") as KindDef, others).id).toBe("fresh");
  });
});
