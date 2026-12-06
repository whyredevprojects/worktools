// The kill switch for scripted kinds (SCRIPTS_ENABLED false, applied by `roomKind`): a room
// holding a game plays the default kind instead, and the server never runs a script.
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_KIND } from "../src/app/kinds/core";
import { parseKind } from "../src/app/shared/kind";
import { T0 } from "./test/clock";
import { createHarness } from "./test/harness";

vi.mock("partyserver", async () => await import("./test/fake-partyserver"));
// SCRIPTS_ENABLED is a constant: play the room as `roomKind(raw, false)` would
vi.mock("../src/app/shared/kind-room", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/app/shared/kind-room")>();
  const roomKind = (raw: unknown) => real.roomKind(raw, false);
  return {
    ...real,
    SCRIPTS_ENABLED: false,
    roomKind,
    playedKind: (kindRaw: unknown, stageRaw: unknown) => {
      const picked = roomKind(kindRaw);
      return picked && (roomKind(stageRaw) ?? picked);
    },
  };
});

const common = {
  schema: 1,
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-person", stat: "none" },
  closeWhen: "all-answered",
} as const;
const opts = (...values: string[]) => values.map((value) => ({ value, label: value }));

const GAME = parseKind({
  ...common,
  id: "off-game",
  title: "Off",
  prompt: "",
  options: opts("o-a", "o-b"),
  timer: { seconds: 3, autostart: true },
  script: {
    vars: { n: 0 },
    rules: [{ goto: "next" }],
    scenes: [{ ...common, id: "next", title: "Next", prompt: "", options: opts("x-a", "x-b") }],
  },
});

describe("scripts switched off", () => {
  it("SRV-GAME-10: a game is played as the default kind; no script, no countdown", async () => {
    expect(GAME).not.toBeNull();
    const h = await createHarness({ now: T0 });
    const ann = await h.addPlayer("p1", "Ann");
    await h.clientWrite(() => {
      h.session.set("kind", GAME);
      h.doc.getMap("votes").set("p1", "o-a");
    });
    // Neither its closeWhen nor its autostart countdown apply
    expect(h.session.get("timerState")).toBeUndefined();
    expect(h.storage.alarm).toBeNull();
    expect(h.history()).toEqual([]);
    // A Reveal for the game is refused; one for the default kind closes the round
    await h.request(ann.conn, { type: "close", kind: "off-game", round: "" });
    expect(h.history()).toEqual([]);
    await h.clientWrite(() => h.doc.getMap("votes").set("p1", "5"));
    await h.request(ann.conn, { type: "close", kind: DEFAULT_KIND.id, round: "" });
    expect(h.history()).toMatchObject([{ kindId: DEFAULT_KIND.id }]);
    expect(h.session.has("stage")).toBe(false);
    expect(h.session.has("script")).toBe(false);
  });
});
