// Checks the plugin kinds (plugins/<id>/kind.json) and collects them into
// src/app/kinds/plugins.generated.ts, which every room loads to offer them.
//
//   node apps/planning-poker/scripts/check-plugins.ts           check, then write that file
//   node apps/planning-poker/scripts/check-plugins.ts --check   check only
//
// `--check <folder>` checks that folder instead of plugins/ (the script's own tests use it).
//
// Node runs this file as it is, from any directory and without an install: CI runs `--check`
// (.github/workflows/ci.yml, job `check`). Keep it free of dependencies.
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CUSTOM_KIND_PREFIX,
  checkKindSet,
  checkManifest,
  KIND_LIMITS,
  type KindDef,
} from "../src/app/shared/kind.ts";

const check = process.argv.includes("--check");
const [folder] = process.argv.slice(2).filter((arg) => arg !== "--check");
const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const pluginsDir = check && folder ? resolve(folder) : join(app, "plugins");
const coreDir = join(app, "src/app/kinds/core");
const generatedPath = join(app, "src/app/kinds/plugins.generated.ts");
const problems: string[] = [];

/** Reads a manifest; null (with the reasons in `found`) if it isn't a valid kind. */
function readManifest(path: string, name: string, found = problems): KindDef | null {
  const bytes = readFileSync(path);
  // A game (its `script` has `scenes`) is measured minified, against gameBytes: Biome
  // pretty-prints the file. Past twice that, no file is read at all.
  if (bytes.length > 2 * KIND_LIMITS.gameBytes) {
    found.push(`${name}: ${bytes.length} bytes; far too big`);
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (err) {
    found.push(`${name}: not valid JSON (${err instanceof Error ? err.message : err})`);
    return null;
  }
  const script = typeof raw === "object" && raw !== null ? Reflect.get(raw, "script") : undefined;
  if (typeof script === "object" && script !== null && "scenes" in script) {
    const minified = new TextEncoder().encode(JSON.stringify(raw)).length;
    if (minified > KIND_LIMITS.gameBytes) {
      found.push(
        `${name}: ${minified} bytes minified; the limit for a game is ${KIND_LIMITS.gameBytes}`,
      );
      return null;
    }
  } else if (bytes.length > KIND_LIMITS.bytes) {
    found.push(`${name}: ${bytes.length} bytes; the limit is ${KIND_LIMITS.bytes}`);
    return null;
  }
  const checked = checkManifest(raw);
  for (const problem of checked.problems ?? []) found.push(`${name}: ${problem}`);
  return checked.problems ? null : checked.kind;
}

// The built-in kinds are manifests too. A plugin can't take their ids.
// A plugin's `next` may lead to one of them.
const builtIn: KindDef[] = [];
for (const file of readdirSync(coreDir).sort()) {
  const kind = readManifest(join(coreDir, file), `src/app/kinds/core/${file}`);
  if (kind) builtIn.push(kind);
}
const reserved = builtIn.map((kind) => kind.id);

// Each folder's problems, in folder order; the set rules below add theirs to the same lists.
const entries: { entry: string; problems: string[] }[] = [];
const candidates: { kind: KindDef; problems: string[] }[] = [];
for (const entry of existsSync(pluginsDir) ? readdirSync(pluginsDir).sort() : []) {
  const path = join(pluginsDir, entry);
  // lstat: a symlink is neither a file nor a folder here
  const stat = lstatSync(path);
  if (entry === "README.md" && stat.isFile()) continue;
  const found: string[] = [];
  entries.push({ entry, problems: found });
  const file = join(path, "kind.json");
  if (!stat.isDirectory()) {
    found.push(`plugins/${entry}: only README.md and one folder per kind belong here`);
  } else if (readdirSync(path).join() !== "kind.json" || !lstatSync(file).isFile()) {
    found.push(`plugins/${entry}: must hold exactly one file, kind.json`);
  } else {
    const kind = readManifest(file, `plugins/${entry}/kind.json`, found);
    if (!kind) continue;
    if (kind.id !== entry) {
      found.push(`plugins/${entry}/kind.json: "id" must be "${entry}", the folder's name`);
    } else {
      candidates.push({ kind, problems: found });
    }
  }
}

// The set rules (kind.ts), shared with the Worker and the editor for saved voting types
const findings = checkKindSet(
  candidates.map((c) => c.kind),
  reserved,
  builtIn,
);
const refused = new Set<number>();
for (const finding of findings) {
  const { kind, problems: found } = candidates[finding.index] ?? {};
  if (!kind || !found) continue;
  if (finding.problem === "reserved") {
    found.push(`plugins/${kind.id}: "${kind.id}" is the id of a built-in voting type`);
  } else if (finding.problem === "prefix") {
    found.push(
      `plugins/${kind.id}: ids starting with "${CUSTOM_KIND_PREFIX}" are for voting types saved in the app`,
    );
  } else {
    continue;
  }
  refused.add(finding.index);
}
for (const { problems: found } of entries) problems.push(...found);
const kinds = candidates.filter((_, i) => !refused.has(i)).map((c) => c.kind);
if (kinds.length > KIND_LIMITS.kinds) {
  problems.push(`plugins: ${kinds.length} kinds; the limit is ${KIND_LIMITS.kinds}`);
}
for (const finding of findings) {
  const id = candidates[finding.index]?.kind.id;
  if (finding.problem === "missing") {
    problems.push(
      `plugins/${id}/kind.json: "next" names "${finding.id}", which is not a plugin or built-in kind`,
    );
  } else if (finding.problem === "chain") {
    problems.push(
      `plugins/${id}/kind.json: its "next" rules chain more than ${KIND_LIMITS.depth} kinds (or loop)`,
    );
  }
}

// What is written is the checked kind, never the file's own text
const generated = `// Generated by scripts/check-plugins.ts from plugins/*/kind.json: don't edit it, and don't
// commit it (\`pnpm run kinds\` writes it before every build, test and typecheck).
import type { KindDef } from "../shared/kind";

/** The plugin kinds, by id. */
export const PLUGIN_KINDS: readonly KindDef[] = ${JSON.stringify(kinds, null, 2)};
`;
const current = existsSync(generatedPath) ? readFileSync(generatedPath, "utf8") : null;
if (check && !folder && current !== null && current !== generated && problems.length === 0) {
  problems.push("src/app/kinds/plugins.generated.ts is out of date: run `pnpm run kinds`");
}

if (problems.length > 0) {
  console.error(problems.map((problem) => `✗ ${problem}`).join("\n"));
  console.error(`\nPlugin kinds: ${problems.length} problem(s). See plugins/README.md.`);
  process.exit(1);
}
if (!check && current !== generated) writeFileSync(generatedPath, generated);
console.log(`Plugin kinds: ${kinds.length} OK (${kinds.map((kind) => kind.id).join(", ")})`);
