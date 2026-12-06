// The editor's live check (section 4.3 of docs/planning-poker/custom-kinds-ux.md), as pure
// functions: the same check path the Worker runs on save (shared/custom-kind.ts).
import {
  brokenBySave,
  canonicalText,
  checkCustomKind,
  manifestBytes,
  manifestSize,
  manifestTitle,
  RESERVED_KIND_IDS,
  type SavedKind,
} from "../shared/custom-kind";
import { KIND_LIMITS, type KindDef, type ResolvedKind } from "../shared/kind";

export type EditorCheck =
  | { readonly state: "empty" }
  | { readonly state: "not-json"; readonly message: string }
  | { readonly state: "problems"; readonly problems: readonly string[] }
  | {
      readonly state: "valid";
      readonly kind: KindDef;
      readonly resolved: ResolvedKind;
      /** "Valid · radios · 4 options · most chosen answer" */
      readonly summary: string;
      /** Non-blocking: another of their types already has this title. */
      readonly warning: string | null;
    };

/** The id a type being edited gets before its first save, for the check only. */
export const NEW_KIND_ID = `custom-${"0".repeat(20)}`;

/** Text pasted from an assistant usually comes in a Markdown code fence: the JSON inside it. */
export function stripFence(text: string): string {
  const fenced = /^\s*```[a-zA-Z]*\s*\n([\s\S]*?)\n\s*```\s*$/.exec(text);
  return fenced?.[1] ?? text;
}

const STAT: Record<KindDef["results"]["stat"], string> = {
  mean: "average",
  mode: "most chosen answer",
  none: "no single result",
};

function summaryOf(kind: KindDef): string {
  const options = Array.isArray(kind.options)
    ? `${kind.options.length} options`
    : "options from a setting";
  return ["Valid", kind.ballot, options, STAT[kind.results.stat]].join(" · ");
}

/**
 * Checks the editor's text as kind `id` (NEW_KIND_ID before the first save), beside the person's
 * other types; `previous` is the manifest saved so far (null for a new type).
 */
export function checkEditorText(
  text: string,
  id: string,
  others: readonly SavedKind[],
  previous: unknown,
): EditorCheck {
  if (!text.trim()) return { state: "empty" };
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch (err) {
    return { state: "not-json", message: err instanceof Error ? err.message : String(err) };
  }
  const check = checkCustomKind(manifest, id, Date.now(), others);
  if (check.problems) return { state: "problems", problems: check.problems };
  const broken = brokenBySave(check.kind, previous, others);
  if (broken.length > 0) return { state: "problems", problems: broken };
  const twin = others.find((o) => manifestTitle(o.manifest, "") === check.kind.title);
  return {
    state: "valid",
    kind: check.kind,
    resolved: check.resolved,
    summary: summaryOf(check.kind),
    warning: twin ? `You already have a voting type called ${check.kind.title}` : null,
  };
}

/** Pretty-printed JSON, or the text as it was when it doesn't parse. */
export function formatText(text: string): string {
  try {
    return canonicalText(JSON.parse(text));
  } catch {
    return text;
  }
}

/**
 * Its size as the limit counts it, e.g. "1.1 of 4 KB": a game's minified JSON against 32 KB, any
 * other kind's canonical text against 4 KB (`manifestSize`, `manifestBytes`). Text that doesn't
 * parse counts as it is.
 */
export function sizeLine(text: string): string {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    manifest = undefined;
  }
  const kind = typeof manifest === "object" && manifest !== null ? (manifest as KindDef) : null;
  const size = kind ? manifestSize(kind) : new TextEncoder().encode(text).length;
  const limit = kind ? manifestBytes(kind) : KIND_LIMITS.bytes;
  return `${(size / 1024).toFixed(1)} of ${limit / 1024} KB`;
}

/**
 * A copy of `manifest` to start a new type from (Duplicate, Start from, Copy to my voting types):
 * `-copy` is added to an `id` that is reserved or already one of theirs.
 */
export function copyOf(manifest: KindDef, others: readonly SavedKind[]): KindDef {
  const taken = new Set([
    ...RESERVED_KIND_IDS,
    ...others.map((o) => (o.manifest as { id?: unknown } | null)?.id),
  ]);
  let id = manifest.id;
  while (taken.has(id) || id.startsWith("custom-")) id = `${id.replace(/^custom-/, "")}-copy`;
  return { ...manifest, id };
}
