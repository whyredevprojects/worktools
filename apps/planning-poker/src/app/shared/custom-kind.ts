// The check path for a person's saved voting types (section 7.2 of
// docs/planning-poker/custom-kinds-ux.md): the same functions as for plugins/, run by the Worker
// on save and on every read, and by the editor as you type. A person's types work like their own
// plugins folder: `next` rules name their other types by manifest id, and the result a room gets
// carries `custom-…` ids instead.
//
// Shared by the Angular client and the Worker: keep it free of Angular / browser-only imports.
import {
  CUSTOM_KIND_PREFIX,
  checkKindSet,
  checkManifest,
  KIND_LIMITS,
  type KindDef,
  type KindSetFinding,
  type ResolvedKind,
  resolveKind,
} from "./kind";
import { roomKind } from "./kind-room";
import { LIMITS } from "./team-api";

/** The ids of the built-in kinds: no saved type may take them. */
export const RESERVED_KIND_IDS: readonly string[] = ["points"];

/** One of a person's saved voting types, as the check needs it. */
export interface SavedKind {
  /** `custom-…` */
  readonly id: string;
  /** The stored manifest. It may no longer pass the check. */
  readonly manifest: unknown;
  readonly updatedAt: number;
}

export type KindCheck =
  | {
      readonly problems: null;
      /** The checked manifest. */
      readonly kind: KindDef;
      /** What a room gets: stages inlined, every id a `custom-…` one. */
      readonly resolved: ResolvedKind;
      /** The newest `updatedAt` of the type and its stages. */
      readonly rev: number;
      /** The saved types it inlines as stages, by kind id. */
      readonly stages: readonly string[];
    }
  | {
      readonly problems: readonly string[];
      /** One of the problems is that another of their types has this `id`. */
      readonly taken: boolean;
    };

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** A game: its `script` has `scenes`. */
const isGameManifest = (kind: KindDef): boolean => kind.script?.scenes !== undefined;

/**
 * A checked manifest's size as its limit counts it, in bytes: a game's minified JSON, any other
 * kind's canonical text (`canonicalText`).
 */
export const manifestSize = (kind: KindDef): number =>
  bytes(isGameManifest(kind) ? JSON.stringify(kind) : canonicalText(kind));

/** The limit `manifestSize` is held to: KIND_LIMITS.gameBytes for a game, else KIND_LIMITS.bytes. */
export const manifestBytes = (kind: KindDef): number =>
  isGameManifest(kind) ? KIND_LIMITS.gameBytes : KIND_LIMITS.bytes;

/** The text Copy JSON gives and the size limit counts: two-space indent. */
export const canonicalText = (manifest: unknown): string => JSON.stringify(manifest, null, 2);

/** A saved manifest as a kind, or null when it no longer passes `checkManifest`. */
function manifestOf(saved: SavedKind): KindDef | null {
  const checked = checkManifest(saved.manifest);
  return checked.problems ? null : checked.kind;
}

/** The person's other types that still pass the check, in a stable order. */
function setOf(others: readonly SavedKind[]): { saved: SavedKind; kind: KindDef }[] {
  return others.flatMap((saved) => {
    const kind = manifestOf(saved);
    return kind ? [{ saved, kind }] : [];
  });
}

function findingText(finding: KindSetFinding, kind: KindDef, set: readonly KindDef[]): string {
  switch (finding.problem) {
    case "reserved":
      return `"id": "${kind.id}" is the id of a built-in voting type`;
    case "prefix":
      return `"id": ids starting with "${CUSTOM_KIND_PREFIX}" are reserved`;
    case "taken": {
      const other = set.find((k) => k.id === kind.id);
      return `"id": you already have a voting type with the id "${kind.id}" (${other?.title ?? kind.id})`;
    }
    case "missing":
      return `next[${finding.rule}].kind names "${finding.id}", which is not one of your voting types. Save that one first.`;
    case "chain":
      return `"next": its rules chain more than ${KIND_LIMITS.depth} voting types (or loop)`;
  }
}

/**
 * Checks `manifest`, saved (or about to be saved) as kind `id` beside the person's `others`:
 * `checkManifest`, the size of its canonical text, the set rules, then the resolved kind a room
 * would get. Problems are sentences for the person, worded as the editor shows them.
 */
export function checkCustomKind(
  manifest: unknown,
  id: string,
  updatedAt: number,
  others: readonly SavedKind[],
): KindCheck {
  const checked = checkManifest(manifest);
  if (checked.problems) return { problems: checked.problems, taken: false };
  const { kind } = checked;
  const size = manifestSize(kind);
  const limit = manifestBytes(kind);
  if (size > limit) {
    return { problems: [`the JSON is ${size} bytes; the limit is ${limit}`], taken: false };
  }

  const set = setOf(others);
  const kinds = [...set.map((s) => s.kind), kind];
  const self = kinds.length - 1;
  const mine = checkKindSet(kinds, RESERVED_KIND_IDS).filter((f) => f.index === self);
  if (mine.length > 0) {
    return {
      problems: mine.map((f) => findingText(f, kind, kinds)),
      taken: mine.some((f) => f.problem === "taken"),
    };
  }

  // Inline the stages, then swap every manifest id for its kind id
  const byManifestId = new Map(set.map((s) => [s.kind.id, s]));
  const resolved = resolveKind(kind, (ref) => byManifestId.get(ref)?.kind);
  let rev = updatedAt;
  const stages = new Set<string>();
  const withIds = (k: ResolvedKind, top: boolean): ResolvedKind => {
    const saved = top ? null : byManifestId.get(k.id);
    if (saved) {
      rev = Math.max(rev, saved.saved.updatedAt);
      stages.add(saved.saved.id);
    }
    const { next, ...rest } = k;
    return {
      ...rest,
      id: top ? id : (saved?.saved.id ?? k.id),
      ...(next ? { next: next.map((rule) => ({ ...rule, kind: withIds(rule.kind, false) })) } : {}),
    };
  };
  const result = resolved && withIds(resolved, true);
  const playable = result && roomKind(JSON.parse(JSON.stringify(result)));
  if (!result || !playable) {
    return { problems: ["a room can't play it (it may be switched off)"], taken: false };
  }
  // A game has no stages: its own size bounds it, under the game limit
  const resolvedSize = bytes(JSON.stringify(result));
  const resolvedLimit = isGameManifest(kind) ? KIND_LIMITS.gameBytes : LIMITS.kindResolvedBytes;
  if (resolvedSize > resolvedLimit) {
    return {
      problems: [`with its stages it is ${resolvedSize} bytes; the limit is ${resolvedLimit}`],
      taken: false,
    };
  }
  return { problems: null, kind, resolved: result, rev, stages: [...stages] };
}

/**
 * The problems saving `manifest` as kind `id` would cause to the person's other types: those
 * that pass the set rules now (with `previous`, the version saved so far) and wouldn't after.
 */
export function brokenBySave(
  manifest: KindDef,
  previous: unknown,
  others: readonly SavedKind[],
): string[] {
  const set = setOf(others).map((s) => s.kind);
  const before = checkManifest(previous);
  const findingsOf = (kinds: KindDef[]) =>
    checkKindSet(kinds, RESERVED_KIND_IDS).filter((f) => f.index < set.length);
  const was = new Set(
    findingsOf(before.problems ? set : [...set, before.kind]).map((f) => f.index),
  );
  const broken = new Map<number, KindSetFinding>();
  for (const finding of findingsOf([...set, manifest])) {
    if (!was.has(finding.index) && !broken.has(finding.index)) {
      broken.set(finding.index, finding);
    }
  }
  return [...broken.values()].map((finding) => {
    const title = set[finding.index]?.title ?? "";
    return finding.problem === "missing"
      ? `Saving this would break "${title}": its "next" names "${finding.id}", which would no longer be one of your voting types.`
      : `Saving this would break "${title}": its "next" rules would chain more than ${KIND_LIMITS.depth} voting types.`;
  });
}

/** The person's other types that name `manifestId` in their `next` rules. */
export function typesNaming(manifestId: string, others: readonly SavedKind[]): KindDef[] {
  return setOf(others)
    .map((s) => s.kind)
    .filter((k) => (k.next ?? []).some((rule) => rule.kind === manifestId));
}

/** A manifest's title, also for one that no longer passes the check. */
export function manifestTitle(manifest: unknown, fallback: string): string {
  const title =
    typeof manifest === "object" && manifest !== null
      ? (manifest as Record<string, unknown>)["title"]
      : undefined;
  return typeof title === "string" && title.trim() ? title : fallback;
}
