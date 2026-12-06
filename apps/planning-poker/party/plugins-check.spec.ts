// scripts/check-plugins.ts, run the way CI runs it: plain Node, no build. It is the only gate
// between a plugin pull request and production, so what it refuses is pinned here.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "../scripts/check-plugins.ts");
const KIND = {
  schema: 1,
  id: "mood",
  title: "Mood",
  prompt: "",
  options: [
    { value: "up", label: "Up" },
    { value: "down", label: "Down" },
  ],
  ballot: "radios",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mode" },
};

let dir: string;

/** Writes `content` (JSON unless it is text) to `path` under the plugins folder. */
function put(path: string, content: unknown): void {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  const raw = typeof content === "string" || content instanceof Uint8Array;
  writeFileSync(file, raw ? content : JSON.stringify(content));
}

function run(...args: string[]): { ok: boolean; out: string } {
  const result = spawnSync(process.execPath, [SCRIPT, "--check", ...args], { encoding: "utf8" });
  return { ok: result.status === 0, out: result.stdout + result.stderr };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pp-plugins-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("check-plugins.ts", () => {
  it("PLUG-01: the repository's own plugin kinds pass", () => {
    const { ok, out } = run();
    expect(out).toMatch(/^Plugin kinds: \d+ OK/);
    expect(ok).toBe(true);
  });

  it("PLUG-02: a folder per kind, each with its kind.json, and a README", () => {
    put("mood/kind.json", KIND);
    put("vibe/kind.json", { ...KIND, id: "vibe" });
    put("README.md", "# Plugins");
    expect(run(dir)).toEqual({ ok: true, out: "Plugin kinds: 2 OK (mood, vibe)\n" });
  });

  it("PLUG-03: an empty folder is fine", () => {
    expect(run(dir)).toEqual({ ok: true, out: "Plugin kinds: 0 OK ()\n" });
  });

  it.each([
    ["a file beside the folders", "notes.txt", "x", "plugins/notes.txt: only README.md and one"],
    ["a second file in a kind's folder", "mood/helper.js", "x", "must hold exactly one file"],
    ["a folder in a kind's folder", "mood/assets/a.json", {}, "must hold exactly one file"],
    ["a folder without a manifest", "empty/readme.txt", "x", "plugins/empty: must hold exactly"],
    ["a README that is a folder", "README.md/kind.json", KIND, '"id" must be "README.md"'],
    ["a hidden file", ".env", "x", "plugins/.env: only README.md"],
  ])("PLUG-04: refuses %s", (_, path, content, problem) => {
    put("mood/kind.json", KIND);
    put(path, content);
    const { ok, out } = run(dir);
    expect(out).toContain(problem);
    expect(ok).toBe(false);
  });

  it("PLUG-05: refuses links", () => {
    put("mood/kind.json", KIND);
    mkdirSync(join(dir, "vibe"));
    symlinkSync(join(dir, "mood/kind.json"), join(dir, "vibe/kind.json"));
    symlinkSync(join(dir, "mood"), join(dir, "copy"));
    const { ok, out } = run(dir);
    expect(out).toContain("plugins/vibe: must hold exactly one file, kind.json");
    expect(out).toContain("plugins/copy: only README.md and one folder per kind");
    expect(ok).toBe(false);
  });

  it.each([
    ["text that isn't JSON", "{ schema: 1 }", "not valid JSON"],
    ["JSON that isn't a kind", [], "the kind must be an object"],
    ["a kind with another id than its folder", { ...KIND, id: "vibe" }, '"id" must be "mood"'],
    ["a key the schema doesn't know", { ...KIND, onLoad: "alert(1)" }, 'unknown key "onLoad"'],
    ["a schema from the future", { ...KIND, schema: 2 }, '"schema" must be 1'],
    ["a manifest over 4 kB", { ...KIND, prompt: "x".repeat(4096) }, "the limit is 4096"],
    ["bytes that aren't UTF-8", Uint8Array.of(0x22, 0xff, 0x22), "not valid JSON"],
  ])("PLUG-06: refuses %s", (_, content, problem) => {
    put("mood/kind.json", content);
    const { ok, out } = run(dir);
    expect(out).toContain("✗ plugins/mood/kind.json: ");
    expect(out).toContain(problem);
    expect(out).toContain("See plugins/README.md");
    expect(ok).toBe(false);
  });

  it.each(["points"])("PLUG-07: refuses the built-in id %s", (id) => {
    put(`${id}/kind.json`, { ...KIND, id });
    const { ok, out } = run(dir);
    expect(out).toContain(`"${id}" is the id of a built-in voting type`);
    expect(ok).toBe(false);
  });

  it("PLUG-08: refuses a `next` that names no plugin or built-in kind, or loops", () => {
    const gate = { ...KIND, closeWhen: "all-answered" };
    put("mood/kind.json", { ...gate, next: [{ kind: "nowhere" }] });
    put("loop/kind.json", { ...gate, id: "loop", next: [{ kind: "loop" }] });
    const { ok, out } = run(dir);
    expect(out).toContain(
      'plugins/mood/kind.json: "next" names "nowhere", which is not a plugin or built-in kind',
    );
    expect(out).toContain('plugins/loop/kind.json: its "next" rules chain more than 3 kinds');
    expect(ok).toBe(false);
  });

  it("PLUG-08b: a `next` may lead to a built-in kind (Point voting)", () => {
    put("mood/kind.json", { ...KIND, closeWhen: "all-answered", next: [{ kind: "points" }] });
    const { ok, out } = run(dir);
    expect(out).toContain("Plugin kinds: 1 OK (mood)");
    expect(ok).toBe(true);
  });

  it("PLUG-09: refuses more than 24 kinds", () => {
    for (let i = 0; i < 25; i++) put(`kind-${i}/kind.json`, { ...KIND, id: `kind-${i}` });
    const { ok, out } = run(dir);
    expect(out).toContain("plugins: 25 kinds; the limit is 24");
    expect(ok).toBe(false);
  });

  it("PLUG-10: reports every problem in one run", () => {
    put("mood/kind.json", { ...KIND, title: "", ballot: "dial" });
    put("vibe/kind.json", "nope");
    const { out } = run(dir);
    expect(out).toContain('"title" must be');
    expect(out).toContain('"ballot" must be');
    expect(out).toContain("plugins/vibe/kind.json: not valid JSON");
    expect(out).toContain("Plugin kinds: 3 problem(s).");
  });
});

describe("check-plugins.ts and saved voting types", () => {
  it("PLUG-11: refuses a folder whose name starts with custom-, kept for saved types", () => {
    put("custom-mood/kind.json", { ...KIND, id: "custom-mood" });
    const { ok, out } = run(dir);
    expect(out).toContain(
      'plugins/custom-mood: ids starting with "custom-" are for voting types saved in the app',
    );
    expect(ok).toBe(false);
  });
});

describe("check-plugins.ts limits", () => {
  const gate = (id: string, ...next: string[]) => ({
    ...KIND,
    id,
    closeWhen: "all-answered",
    next: next.map((kind) => ({ kind })),
  });

  it("PLUG-12: a manifest of exactly 4096 bytes passes; 4097 is refused", () => {
    const text = (size: number): string => {
      const base = JSON.stringify({ ...KIND, prompt: "" });
      // Spaces after the opening brace are still JSON; they pad the file to the exact size
      return `{${" ".repeat(size - base.length)}${base.slice(1)}`;
    };
    put("mood/kind.json", text(4096));
    expect(run(dir).ok).toBe(true);
    put("mood/kind.json", text(4097));
    const { ok, out } = run(dir);
    expect(out).toContain("plugins/mood/kind.json: 4097 bytes; the limit is 4096");
    expect(ok).toBe(false);
  });

  it("PLUG-12b: a game (script with scenes) is measured minified, up to 32 KiB", () => {
    const limit = 32 * 1024;
    const options = Array.from({ length: 24 }, (_, i) => ({
      value: `o${i}`.padEnd(40, "v"),
      label: "L".repeat(40),
    }));
    /** `n` scenes with prompts of `prompt` characters, as minified JSON. */
    const game = (n: number, prompt: number): string =>
      JSON.stringify({
        ...KIND,
        prompt: "",
        closeWhen: "all-answered",
        script: {
          scenes: Array.from({ length: n }, (_, i) => ({
            ...KIND,
            id: `s${i}`,
            prompt: "x".repeat(prompt),
            options,
          })),
          rules: [{ goto: "s0" }],
        },
      });
    let n = 1;
    while (game(n + 1, 0).length <= limit) n++;
    // Each prompt character adds n bytes; the root's prompt takes the rest
    const fill = Math.floor((limit - game(n, 0).length) / n);
    const rest = limit - game(n, fill).length;
    expect(fill).toBeLessThanOrEqual(300);
    /** Exactly `limit + extra` bytes minified, much more on disk (spaces after the brace). */
    const file = (extra: number) =>
      `{${" ".repeat(20_000)}${game(n, fill)
        .slice(1)
        .replace('"prompt":""', `"prompt":"${"y".repeat(rest + extra)}"`)}`;
    put("mood/kind.json", file(0));
    const { ok, out } = run(dir);
    expect(out).toMatch(/^Plugin kinds: 1 OK/);
    expect(ok).toBe(true);
    put("mood/kind.json", file(1));
    expect(run(dir).out).toContain(
      "plugins/mood/kind.json: 32769 bytes minified; the limit for a game is 32768",
    );
    // Not a game: the file's 4 KiB, as before
    put("mood/kind.json", `{${" ".repeat(5000)}${JSON.stringify(KIND).slice(1)}`);
    expect(run(dir).out).toMatch(/plugins\/mood\/kind.json: \d+ bytes; the limit is 4096/);
  });

  it("PLUG-13: exactly 24 kinds pass", () => {
    for (let i = 0; i < 24; i++) put(`kind-${i}/kind.json`, { ...KIND, id: `kind-${i}` });
    const { ok, out } = run(dir);
    expect(out).toMatch(/^Plugin kinds: 24 OK/);
    expect(ok).toBe(true);
  });

  it("PLUG-14: a chain of exactly 3 kinds passes; one more is refused", () => {
    put("aa/kind.json", gate("aa", "bb"));
    put("bb/kind.json", gate("bb", "cc"));
    put("cc/kind.json", { ...KIND, id: "cc" });
    expect(run(dir)).toEqual({ ok: true, out: "Plugin kinds: 3 OK (aa, bb, cc)\n" });
    put("cc/kind.json", gate("cc", "dd"));
    put("dd/kind.json", { ...KIND, id: "dd" });
    const { ok, out } = run(dir);
    expect(out).toContain('plugins/aa/kind.json: its "next" rules chain more than 3 kinds');
    expect(out).not.toContain("plugins/bb/kind.json");
    expect(ok).toBe(false);
  });

  it("PLUG-15: a `next` naming a kind refused for its id is missing too", () => {
    put("mood/kind.json", gate("mood", "custom-x"));
    put("custom-x/kind.json", { ...KIND, id: "custom-x" });
    const { ok, out } = run(dir);
    expect(out).toContain('plugins/custom-x: ids starting with "custom-"');
    expect(out).toContain('plugins/mood/kind.json: "next" names "custom-x", which is not a plugin');
    expect(ok).toBe(false);
  });

  it("PLUG-16: a kind refused for its id doesn't count toward the 24", () => {
    for (let i = 0; i < 24; i++) put(`kind-${i}/kind.json`, { ...KIND, id: `kind-${i}` });
    put("points/kind.json", { ...KIND, id: "points" });
    const { out } = run(dir);
    expect(out).toContain('"points" is the id of a built-in voting type');
    expect(out).not.toContain("the limit is 24");
  });
});
