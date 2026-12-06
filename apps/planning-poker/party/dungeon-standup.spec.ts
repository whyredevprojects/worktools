// The real Dungeon Standup game (plugins/dungeon-standup/kind.json), read, checked and resolved
// the way plugin-kinds.spec.ts does it, then played on the Durable Object: scripted votes and
// dice, one path to each ending, and one game nobody plays that runs on its own alarms.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkManifest, type ResolvedKind, resolveKind } from "../src/app/shared/kind";
import { revealedResult, roomKind } from "../src/app/shared/kind-room";
import { T0 } from "./test/clock";
import { createHarness, type Harness, internals } from "./test/harness";

vi.mock("partyserver", async () => await import("./test/fake-partyserver"));

const ROOT = "dungeon-standup";

function loadGame(): ResolvedKind {
  const raw = JSON.parse(
    readFileSync(join(import.meta.dirname, "../plugins", ROOT, "kind.json"), "utf8"),
  );
  const checked = checkManifest(raw);
  if (checked.problems) throw new Error(checked.problems.join("; "));
  const resolved = resolveKind(checked.kind, () => undefined);
  // What a room stores and reads back
  const kind = resolved && roomKind(JSON.parse(JSON.stringify(resolved)));
  if (!kind) throw new Error("dungeon-standup doesn't play in a room");
  return kind;
}

const GAME = loadGame();
const SCENE_IDS = [ROOT, ...(GAME.script?.scenes ?? []).map((scene) => scene.id)];
const ENDINGS = SCENE_IDS.filter((id) => id.startsWith("end-"));
/** Every scene any test below visited. */
const visited = new Set<string>();

let h: Harness;
let peers: string[];
let dice: number[];
let rolled: number[];

const votes = () => h.doc.getMap<unknown>("votes");
const sceneId = () => (h.session.get("stage") as ResolvedKind | undefined)?.id ?? ROOT;
const vars = () => (h.session.get("script") as { vars: Record<string, number> }).vars;
const result = () => revealedResult(h.session.get("round"), h.session.get("result"));

async function start(players: number): Promise<void> {
  h = await createHarness({ now: T0 });
  peers = [];
  for (let i = 1; i <= players; i++) {
    const peerId = `p${i}`;
    await h.addPlayer(peerId, `Player ${i}`);
    peers.push(peerId);
  }
  dice = [];
  rolled = [];
  // Dice come from the test, in order; a roll nobody planned for fails the test
  vi.spyOn(internals(h.server), "rng").mockImplementation((n: number) => {
    rolled.push(n);
    const next = dice.shift();
    if (next === undefined) throw new Error(`unplanned d${n} roll in ${sceneId()}`);
    return next;
  });
  await h.clientWrite(() => {
    h.session.set("kind", GAME);
    h.session.delete("stage");
    h.session.set("round", "pick-1");
  });
}

/**
 * Everyone votes in the scene the test expects (one value each, or one value for all), after
 * queueing that scene's dice. All-answered closes it at once.
 */
async function play(expected: string, ballot: string | string[], ...roll: number[]): Promise<void> {
  expect(sceneId(), "scene before voting").toBe(expected);
  visited.add(expected);
  dice.push(...roll);
  const values = typeof ballot === "string" ? peers.map(() => ballot) : ballot;
  await h.clientWrite(() => {
    for (const [i, peerId] of peers.entries()) votes().set(peerId, values[i] ?? "");
  });
  expect(dice, `dice left over after ${expected}`).toEqual([]);
}

/** The game ended in `ending`: it plays that scene's round, which is then revealed. */
async function endsIn(ending: string): Promise<void> {
  expect(sceneId()).toBe(ending);
  visited.add(ending);
  expect(result()).toBeNull();
  // Everyone takes the ending's default (every scene has one)
  const value = GAME.script?.scenes?.find((scene) => scene.id === ending)?.defaultValue as string;
  expect(value).toBeTruthy();
  await h.clientWrite(() => {
    for (const peerId of peers) votes().set(peerId, value);
  });
  expect(sceneId()).toBe(ending);
  expect(result()?.votes).toEqual(Object.fromEntries(peers.map((p) => [p, value])));
}

/** A scene whose rounds go into the history (narration and fight rounds don't). */
const recorded = (id: string): boolean =>
  (id === ROOT ? GAME : GAME.script?.scenes?.find((scene) => scene.id === id))?.record !== false;

/** The scenes played, oldest first, from the history (one entry per closed round). */
const historyIds = () =>
  h
    .history()
    .map((entry) => entry.kindId)
    .reverse();

describe("Dungeon Standup, played on the server", () => {
  it("DS-00: the plugin resolves to a game with five endings and the variables it shows", () => {
    expect(ENDINGS.sort()).toEqual([
      "end-async",
      "end-dead",
      "end-pyrrhic",
      "end-rust",
      "end-victory",
    ]);
    expect(GAME.script?.vars).toEqual({
      hp: 8,
      coffee: 2,
      debt: 3,
      gold: 0,
      heads: 4,
      blessed: 0,
      boss: 0,
      dmg: 0,
    });
  });

  describe("one path to each ending", () => {
    it("DS-01: everyone working from home ends it at the gate (async)", async () => {
      await start(2);
      await play(ROOT, "s0-wfh");
      await endsIn("end-async");
      expect(historyIds()).toEqual([ROOT, "end-async"]);
      expect(vars()).toMatchObject({ hp: 8, coffee: 2, debt: 3, gold: 0 });
      expect(rolled).toEqual([]);
    });

    it("DS-02: one person working from home still sends the party in", async () => {
      await start(2);
      await play(ROOT, ["s0-in", "s0-wfh"]);
      expect(sceneId()).toBe("hall");
    });

    it("DS-03: a hall tie, a fix, a skip and a broke kitchen lead to the Rust rewrite", async () => {
      await start(2);
      await play(ROOT, "s0-in");
      // A tie: the intern's d3 says 3, the hotfix shortcut doubles the debt
      await play("hall", ["s1-bugs", "s1-docs"], 3);
      expect(vars().debt).toBe(6);
      await play("hotfix", "s1h-fine");
      await play("hydra", "s4-fix", 1);
      expect(vars()).toMatchObject({ heads: 3, coffee: 1, roll: 1 });
      await play("hydra-hit", "s4h-merge");
      await play("hydra", "s4-skip", 2);
      expect(vars()).toMatchObject({ debt: 9, heads: 0 });
      await play("hydra-skip", "s4s-green");
      await play("retro", ["s5-sweep", "s5-nap"]);
      expect(vars()).toMatchObject({ hp: 9, debt: 8 });
      await play("lich", "l1-decline", 1);
      expect(vars()).toMatchObject({ gold: 2, coffee: 2 });
      await play("lich-cancel", "l1c-focus");
      await play("mimic", "s6-ours");
      expect(vars().gold).toBe(6);
      await play("mimic-win", "s6w-pet");
      // No majority in the kitchen: card declined
      await play("kitchen", ["s7-espresso", "s7-lunch"]);
      await play("kitchen-broke", "s7b-snack");
      await play("estimate", "s8-q");
      expect(vars().boss).toBe(50);
      await play("est-none", "s8n-classic");
      await play("boss", "s9-rust", 4);
      await endsIn("end-rust");
      expect(vars()).toMatchObject({ hp: 9, coffee: 2, debt: 8, gold: 6, boss: 50 });
      expect(rolled).toEqual([3, 6, 6, 6, 6]);
    });

    it("DS-04: debt below 8 makes Rust an ordinary miss", async () => {
      await start(2);
      await play(ROOT, "s0-in");
      await play("hall", "s1-hotfix", 1);
      await play("hotfix", "s1h-yolo");
      await play("hydra", "s4-fix", 1);
      await play("hydra-hit", "s4h-merge");
      await play("hydra", "s4-fix", 1);
      await play("hydra-hit", "s4h-merge");
      expect(vars()).toMatchObject({ heads: 2, coffee: 0, debt: 6 });
      // Out of coffee, "fix" falls through to the dice: 6 > 2
      await play("hydra", "s4-fix", 6);
      expect(vars().heads).toBe(1);
      await play("hydra-hit", "s4h-merge");
      await play("hydra", "s4-rerun", 2);
      expect(vars()).toMatchObject({ heads: 0, gold: 3 });
      await play("hydra-dead", "s4d-ship");
      await play("retro", "s5-sweep");
      await play("lich", "l1-decline", 1);
      await play("lich-cancel", "l1c-focus");
      await play("mimic", "s6-theirs");
      await play("mimic-win", "s6w-pet");
      await play("kitchen", "s7-save");
      await play("estimate", "s8-5");
      expect(vars().boss).toBe(20);
      expect(vars().debt).toBe(4);
      await play("boss", "s9-rust", 5);
      expect(sceneId()).toBe("boss-hit");
      expect(vars()).toMatchObject({ dmg: 0, boss: 20 });
    });

    it("DS-05: lowballing, force-pushing and two hits give a pyrrhic win", async () => {
      await start(2);
      await play(ROOT, "s0-in");
      await play("hall", "s1-hotfix", 2);
      await play("hotfix", "s1h-yolo");
      await play("hydra", "s4-skip", 6);
      expect(vars()).toMatchObject({ debt: 10, heads: 0 });
      await play("hydra-skip", "s4s-numb");
      await play("retro", "s5-jira");
      await play("lich", "l1-slides", 4);
      expect(vars().gold).toBe(3);
      await play("lich-deck", "l1d-tiptoe");
      await play("mimic", ["s6-ours", "s6-force"]);
      expect(vars()).toMatchObject({ debt: 15, hp: 7 });
      await play("mimic-force", "s6f-reflog");
      await play("kitchen", "s7-espresso");
      expect(vars()).toMatchObject({ coffee: 5, gold: 1 });
      await play("estimate", "s8-1");
      expect(vars().boss).toBe(10);
      await play("est-low", "s8l-milk");
      await play("boss", "s9-ship", 6);
      expect(vars()).toMatchObject({ dmg: 8, boss: 2 });
      await play("boss-hit", "s9h-brace");
      // The counter: debt 15 mod 3, plus one
      expect(vars()).toMatchObject({ dmg: 1, hp: 6 });
      await play("boss-counter", "s9c-hotfix");
      await play("boss", "s9-ship", 6);
      expect(vars().boss).toBe(-6);
      await play("boss-hit", "s9h-pager");
      await endsIn("end-pyrrhic");
      expect(vars()).toMatchObject({ hp: 6, debt: 15, boss: -6 });
    });

    it("DS-06: three heroes slay the goblins, the hydra and the Monolith (victory)", async () => {
      await start(3);
      await play(ROOT, "s0-in");
      await play("hall", "s1-bugs", 2);
      expect(vars().dmg).toBe(1);
      // Three refactors against three goblins
      await play("goblins", "s2-refactor");
      expect(vars()).toMatchObject({ debt: 0, gold: 5 });
      await play("goblins-win", "s2w-loot");
      // dmg 1 (came through the bug tracker): the oracle next
      await play("oracle", "s3-why");
      expect(vars().coffee).toBe(4);
      await play("oracle-why", "s3w-brew");
      for (const heads of [3, 2, 1]) {
        await play("hydra", "s4-rerun", 6);
        expect(vars().heads).toBe(heads);
        await play("hydra-hit", "s4h-again");
      }
      await play("hydra", "s4-rerun", 6);
      expect(vars()).toMatchObject({ heads: 0, gold: 8 });
      await play("hydra-dead", "s4d-wood");
      await play("retro", "s5-nap");
      expect(vars().hp).toBe(11);
      await play("lich", "l1-mute", 3);
      expect(vars().hp).toBe(10);
      await play("lich-drain", "l1x-drop");
      // Two sides: the mimic bites
      await play("mimic", ["s6-ours", "s6-theirs", "s6-ours"]);
      expect(vars().hp).toBe(8);
      await play("mimic-bite", "s6b-blame");
      await play("kitchen", "s7-save");
      await play("estimate", "s8-21");
      expect(vars()).toMatchObject({ boss: 42, hp: 10 });
      await play("est-high", "s8h-smug");
      await play("boss", "s9-hire", 1);
      expect(vars()).toMatchObject({ dmg: 8, gold: 0, boss: 34 });
      await play("boss-hit", "s9h-brace");
      expect(vars().hp).toBe(9);
      await play("boss-counter", "s9c-hotfix");
      await play("boss", "s9-coffee", 1);
      expect(vars()).toMatchObject({ hp: 11, coffee: 3, dmg: 0, boss: 34 });
      await play("boss-hit", "s9h-brace");
      await play("boss-counter", "s9c-linkedin");
      for (const [boss, hp] of [
        [25, 9],
        [16, 8],
        [7, 7],
      ] as const) {
        await play("boss", "s9-ship", 6);
        expect(vars().boss).toBe(boss);
        await play("boss-hit", "s9h-brace");
        expect(vars().hp).toBe(hp);
        await play("boss-counter", "s9c-hotfix");
      }
      await play("boss", "s9-ship", 6);
      expect(vars()).toMatchObject({ dmg: 9, boss: -2 });
      await play("boss-hit", "s9h-brace");
      await endsIn("end-victory");
      expect(vars()).toMatchObject({ hp: 7, coffee: 3, debt: 0, gold: 0, boss: -2 });
      // Only the decisions are recorded; narration, hydra and boss rounds have record: false
      expect(historyIds()).toEqual([
        ROOT,
        "hall",
        "goblins",
        "oracle",
        "retro",
        "lich",
        "mimic",
        "kitchen",
        "estimate",
        "end-victory",
      ]);
    });

    it("DS-07: the docs wing, a blessing, the goblins and a hungry hydra (death)", async () => {
      await start(2);
      await play(ROOT, "s0-in");
      await play("hall", "s1-docs", 3);
      await play("oracle", "s3-scope");
      expect(vars().blessed).toBe(3);
      await play("oracle-bless", "s3b-writing");
      // dmg 2 (came through the docs): the goblins next
      await play("goblins", "s2-todo");
      expect(vars()).toMatchObject({ debt: 5, hp: 6 });
      await play("goblins-lose", "s2l-wontfix");
      for (const hp of [5, 4, 3, 2, 1]) {
        await play("hydra", "s4-rerun", 1);
        expect(vars().hp).toBe(hp);
        await play("hydra-miss", "s4m-retry");
      }
      await play("hydra", "s4-rerun", 1);
      await endsIn("end-dead");
      expect(vars()).toMatchObject({ hp: 0, heads: 4, debt: 5 });
    });

    it("DS-08: New Round mid-game starts over at the gate with fresh variables", async () => {
      await start(2);
      await play(ROOT, "s0-in");
      await play("hall", "s1-hotfix", 1);
      expect(vars().debt).toBe(6);
      await h.clientWrite(() => {
        h.session.delete("stage");
        h.session.set("round", "new-1");
        h.session.set("timerState", "idle");
        h.session.set("timerEndTime", null);
        votes().clear();
      });
      expect(sceneId()).toBe(ROOT);
      await play(ROOT, "s0-in");
      await play("hall", "s1-hotfix", 1);
      expect(vars().debt).toBe(6);
    });
  });

  it("DS-10: nobody voting, one player: autostart and defaults carry it to its death", async () => {
    await start(1);
    // Every d6 comes up 1: the hydra never misses
    vi.spyOn(internals(h.server), "rng").mockImplementation((n: number) => {
      rolled.push(n);
      return 1;
    });
    const path: string[] = [];
    let alarms = 0;
    while (result() === null && alarms < 100) {
      path.push(sceneId());
      const at = h.storage.alarm;
      if (at === null) throw new Error(`no alarm armed in ${sceneId()}`);
      vi.setSystemTime(at);
      await h.fireAlarm();
      alarms++;
    }
    expect(path).toEqual([
      ROOT,
      "hall",
      "goblins",
      "goblins-lose",
      "oracle",
      "oracle-gone",
      ...Array.from({ length: 4 }, () => ["hydra", "hydra-miss"]).flat(),
      "hydra",
      "end-dead",
    ]);
    // Defaults: in, bug tracker, TODO, silence is asking about the deadline, rerun
    expect(historyIds()).toEqual(path.filter(recorded));
    // (newest first)
    expect(h.history().at(0)?.votes).toEqual({ p1: "e1-f" });
    expect(h.history().at(-1)?.votes).toEqual({ p1: "s0-in" });
    expect(vars()).toMatchObject({ hp: 0, coffee: 1, debt: 4, gold: 0, heads: 4, dmg: 1 });
    expect(rolled).toEqual([3, 6, 6, 6, 6, 6]);
    // 40 s gate, hall, goblins and oracle; 8 s per narration scene; 30 s per hydra round; 30 s
    // for the ending
    const seconds = 40 * 4 + 8 * 2 + 30 + (8 + 30) * 4 + 30;
    expect(seconds).toBe(388);
    expect(Date.now()).toBe(T0 + seconds * 1000);
    expect(alarms).toBe(path.length);
    expect(h.session.get("timerState")).toBe("idle");
    expect(h.storage.alarm).toBeNull();
    for (const id of path) visited.add(id);
  });

  it("DS-11: together these games visit every scene", () => {
    expect(SCENE_IDS.filter((id) => !visited.has(id))).toEqual([]);
  });
});
