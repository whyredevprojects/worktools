// The kinds every room has. Each is a manifest in ./core, read the way a plugin kind's is.
import { checkManifest, type KindDef, type ResolvedKind, resolveKind } from "../shared/kind";
import points from "./core/points.json";

function coreKind(manifest: unknown): ResolvedKind {
  const checked = checkManifest(manifest);
  const kind = checked.problems ? null : resolveKind(checked.kind, () => undefined);
  if (!kind) throw new Error(`Broken core kind: ${checked.problems?.join("; ")}`);
  return kind;
}

/** Point voting, played through the kind runtime like every other kind. */
export const POINTS = coreKind(points);

/**
 * The core kinds as manifests, for a plugin's `next` to name (core kinds have no `next` of their
 * own, so each is its own manifest).
 */
export const CORE_MANIFESTS: readonly KindDef[] = [POINTS].map(({ next: _, ...kind }) => kind);

/**
 * The default kind: what a room plays while its doc holds no playable `kind` (a fresh room that
 * never picked one, or one whose kind was switched off), and the picker's fallback. It has no
 * `closeWhen`, `timer` or `next`: the server closes its rounds only when someone presses Reveal
 * (pinned in contract.spec.ts).
 */
export const DEFAULT_KIND: ResolvedKind = POINTS;
