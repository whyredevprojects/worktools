// The built-in voting types a team can turn off (docs/planning-poker/custom-kinds-ux.md,
// section 5): core point voting and the plugin kinds in the repository. All are on in every team
// unless an owner or admin turned one off. Used by the Worker; rooms load the plugin kinds
// themselves (registry.ts) and only need the ids a team turned off.
import { resolveKind } from "../shared/kind";
import { DISABLED_KINDS } from "../shared/kind-room";
import { CORE_MANIFESTS } from "./core";
import { PLUGIN_KINDS } from "./plugins.generated";

/** Point voting's id (core/points.json). */
export const POINTS_KIND_ID = "points";

export interface BuiltinKind {
  readonly id: string;
  readonly title: string;
}

/** Every plugin kind that isn't switched off and whose `next` rules resolve, as registry.ts. */
const plugins = PLUGIN_KINDS.filter((kind) => !DISABLED_KINDS.includes(kind.id)).filter(
  (kind, _, live) =>
    resolveKind(kind, (id) => [...live, ...CORE_MANIFESTS].find((k) => k.id === id)) !== null,
);

/** In picker order. The first title matches core/points.json (pinned by builtin.spec.ts). */
export const BUILTIN_KINDS: readonly BuiltinKind[] = [
  { id: POINTS_KIND_ID, title: "Point voting" },
  ...plugins.map(({ id, title }) => ({ id, title })),
];

/** The built-in ids, for "at least one voting type stays on". */
export const BUILTIN_IDS: readonly string[] = BUILTIN_KINDS.map((k) => k.id);
