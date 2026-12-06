// RoomService and voting kinds (shared/kind.ts): what a room stores, and what a client derives
// from it. Point voting is the default kind and plays by the same rules.
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Y from "yjs";
import { FakeProvider, fakeProviderFactory } from "../../testing/fake-provider";
import {
  CHECK,
  CHECK_SETTINGS,
  GAME,
  GATE,
  MOOD,
  POLL,
  POLL_SETTINGS,
  SIZE,
} from "../../testing/kinds";
import { DEFAULT_KIND, POINTS } from "../kinds/core";
import { sceneOf } from "../shared/kind-script";
import type { HistoryEntry } from "../shared/room-protocol";
import { RoomService, Y_PROVIDER_FACTORY } from "./room.service";

const T0 = 1_700_000_000_000;

let svc: RoomService;
let p: FakeProvider;

const session = (d: Y.Doc = p.doc) => d.getMap<unknown>("session");
const votes = (d: Y.Doc = p.doc) => d.getMap<unknown>("votes");
const history = () => p.doc.getArray<HistoryEntry>("history").toArray();
const requests = () => p.sendMessage.mock.calls.map(([m]) => JSON.parse(m) as unknown).slice(1);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("pp-peer-id", "me");
  vi.useFakeTimers({ now: T0, toFake: ["Date", "setTimeout", "clearTimeout"] });
  TestBed.configureTestingModule({
    providers: [{ provide: Y_PROVIDER_FACTORY, useValue: fakeProviderFactory }],
  });
  svc = TestBed.inject(RoomService);
  svc.connect("ABC123", "Ann");
  const provider = FakeProvider.instances.at(-1);
  if (!provider) throw new Error("no provider created");
  p = provider;
  p.status("connected");
  p.custom(JSON.stringify({ type: "time", now: T0 }));
  p.synced(true);
});

afterEach(() => {
  svc.disconnect();
  FakeProvider.reset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the room's kind", () => {
  it("SVC-KIND-01: a room that stores none plays the default kind, point voting", () => {
    expect(DEFAULT_KIND).toBe(POINTS);
    expect(svc.kind()).toBe(POINTS);
    expect(svc.pickedKind()).toBe(POINTS);
    expect(svc.usingDefaultKind()).toBe(true);
    expect(svc.options().map((o) => o.value)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "5",
      "8",
      "13",
      "21",
      "34",
      "55",
      "89",
      "?",
    ]);
  });

  it.each([
    ["garbage", { schema: 1, id: "x" }],
    ["text", "size"],
  ])("SVC-KIND-02: %s in the doc reads as the default kind", (_, stored) => {
    p.remote((d) => session(d).set("kind", stored));
    expect(svc.kind()).toBe(POINTS);
    expect(svc.usingDefaultKind()).toBe(true);
  });

  it("SVC-KIND-02b: a stored kind with point voting's id is played as stored", () => {
    p.remote((d) => session(d).set("kind", { ...SIZE, id: "points" }));
    expect(svc.kind()).toEqual({ ...SIZE, id: "points" });
    expect(svc.usingDefaultKind()).toBe(false);
  });

  it("SVC-KIND-03: plays the kind another client picked", () => {
    p.remote((d) => {
      session(d).set("kind", POLL);
      session(d).set("settings", POLL_SETTINGS);
    });
    expect(svc.kind()).toEqual(POLL);
    expect(svc.settings()).toEqual(POLL_SETTINGS);
    expect(svc.options()).toEqual([
      { value: "Pizza", label: "Pizza" },
      { value: "Sushi", label: "Sushi" },
    ]);
    expect(svc.missingSettings()).toEqual([]);
    expect(svc.anonymous()).toBe(false);
  });

  it("SVC-KIND-04: selectKind stores the kind and starts a fresh round", () => {
    p.remote((d) => {
      session(d).set("result", { round: "", votes: {} });
      session(d).set("settings", { x: 1 });
      session(d).set("stage", SIZE);
      votes(d).set("p2", "5");
    });
    svc.startTimer();
    svc.selectKind(MOOD);
    expect(session().get("kind")).toEqual(MOOD);
    expect(session().has("settings")).toBe(false);
    expect(session().has("stage")).toBe(false);
    expect(svc.votes()).toEqual({});
    expect(svc.phase()).toBe("voting");
    expect(svc.timerState()).toBe("idle");
    expect(svc.kind()).toEqual(MOOD);
    // Already in point-voting mode: nothing to ask the server
    expect(requests()).toEqual([]);
  });

  it("SVC-KIND-05: picking the kind already picked keeps the round", () => {
    svc.selectKind(MOOD);
    svc.vote("up");
    svc.selectKind(MOOD);
    expect(svc.votes()).toEqual({ me: "up" });
  });

  it("SVC-KIND-06: picking point voting stores it like any kind", () => {
    svc.selectKind(MOOD);
    svc.vote("up");
    svc.selectKind(POINTS);
    expect(session().get("kind")).toEqual(POINTS);
    expect(svc.kind()).toEqual(POINTS);
    expect(svc.votes()).toEqual({});
    expect(svc.usingDefaultKind()).toBe(false);
  });

  it("SVC-KIND-08: plays the stage the server moved the room on to", () => {
    p.remote((d) => {
      session(d).set("kind", GATE);
      session(d).set("stage", SIZE);
    });
    expect(svc.pickedKind()).toEqual(GATE);
    expect(svc.kind()).toEqual(SIZE);
    // A stage without a picked kind is leftovers
    p.remote((d) => session(d).delete("kind"));
    expect(svc.kind()).toBe(POINTS);
  });

  it("SVC-KIND-09: disconnect goes back to point voting", () => {
    p.remote((d) => {
      session(d).set("kind", POLL);
      session(d).set("settings", POLL_SETTINGS);
    });
    svc.disconnect();
    expect(svc.kind()).toBe(POINTS);
    expect(svc.settings()).toEqual({});
  });
});

describe("settings", () => {
  it("SVC-KIND-10: setSetting replaces the round's settings as one value", () => {
    svc.selectKind(POLL);
    svc.setSetting("question", "Lunch?");
    svc.setSetting("choices", ["Pizza", "Sushi"]);
    expect(session().get("settings")).toEqual(POLL_SETTINGS);
    expect(svc.missingSettings()).toEqual([]);
    svc.setSetting("secret", true);
    expect(svc.anonymous()).toBe(true);
  });

  it("SVC-KIND-11: a new round clears the form and the stage; a reset keeps them", () => {
    p.remote((d) => {
      session(d).set("kind", GATE);
      session(d).set("stage", POLL);
      session(d).set("settings", POLL_SETTINGS);
    });
    svc.resetRound();
    expect(svc.kind()).toEqual(POLL);
    expect(svc.settings()).toEqual(POLL_SETTINGS);
    svc.newRound();
    expect(svc.kind()).toEqual(GATE);
    expect(session().has("settings")).toBe(false);
  });

  it("SVC-KIND-12: a `labs` key from an old client changes nothing", () => {
    svc.selectKind(MOOD);
    svc.vote("up");
    p.remote((d) => session(d).set("labs", true));
    p.remote((d) => session(d).set("labs", false));
    expect(svc.pickedKind()).toEqual(MOOD);
    expect(svc.votes()).toEqual({ me: "up" });
    expect(session().get("labs")).toBe(false);
  });
});

describe("ballots and results", () => {
  it("SVC-KIND-14: only the round's options count, and no observer's vote", () => {
    svc.selectKind(SIZE);
    svc.vote("s");
    p.addRemote({ name: "Bob", peerId: "p2" });
    p.addRemote({ name: "Cy", peerId: "p3", observer: true });
    p.remote((d) => {
      votes(d).set("p2", "5");
      votes(d).set("p3", "l");
      votes(d).set("p9", "l");
    });
    expect(svc.ballots()).toEqual({ me: "s", p9: "l" });
    expect(svc.summary()).toEqual({ outcome: "2.5", line: "Avg: 2.5", celebrate: false });
    expect(svc.labels()).toEqual({ s: "Small", l: "Large", unsure: "Not sure" });
  });

  it("SVC-KIND-15: taking an option away takes its votes out", () => {
    svc.selectKind(POLL);
    svc.setSetting("choices", ["Pizza", "Sushi"]);
    svc.vote("Pizza");
    expect(svc.ballots()).toEqual({ me: "Pizza" });
    svc.setSetting("choices", ["Tacos", "Sushi"]);
    expect(svc.ballots()).toEqual({});
  });

  it("SVC-KIND-16: point voting counts only its cards", () => {
    p.remote((d) => {
      votes(d).set("p9", "4");
      votes(d).set("p8", "");
    });
    expect(svc.ballots()).toEqual({});
    expect(svc.summary().line).toBe("No numeric votes");
  });
});

// The server closes and records every round (party/kinds.spec.ts): a client only asks
describe("revealVotes", () => {
  it.each([
    ["point voting", POINTS, "5"],
    ["a kind a person reveals", MOOD, "up"],
    ["a kind the server also closes on its own", GATE, "yes"],
  ])("SVC-KIND-20: %s is only asked for, for this kind and round", (_, kind, value) => {
    svc.selectKind(kind);
    svc.vote(value);
    void svc.revealVotes();
    expect(requests()).toEqual([{ type: "close", kind: kind.id, round: svc.roundId() }]);
    expect(history()).toEqual([]);
    expect(svc.phase()).toBe("voting");
  });

  it("SVC-KIND-21: the result shows the server's frozen ballots, the kind's default included", () => {
    svc.selectKind(SIZE);
    p.remote((d) => votes(d).set("p2", "l"));
    const round = svc.roundId();
    p.remote((d) => session(d).set("result", { round, votes: { me: "unsure", p2: "l" } }));
    expect(svc.phase()).toBe("revealed");
    expect(svc.ballots()).toEqual({ me: "unsure", p2: "l" });
    expect(svc.summary().line).toBe("Avg: 4");
  });
});

describe("revealVotes and stages", () => {
  const close = (votes: Record<string, string> = {}) =>
    p.remote((d) => session(d).set("result", { round: svc.roundId(), votes }));

  it("SVC-KIND-22: on a stage, Reveal asks to close the stage being played", () => {
    p.remote((d) => {
      session(d).set("kind", GATE);
      session(d).set("stage", SIZE);
      session(d).set("round", "r2");
    });
    void svc.revealVotes();
    expect(requests()).toEqual([{ type: "close", kind: "size", round: "r2" }]);
  });

  it("SVC-KIND-23: a round that is already revealed isn't asked for again", async () => {
    svc.selectKind(MOOD);
    close({ p2: "up" });
    await expect(svc.revealVotes()).resolves.toBe(false);
    expect(requests()).toEqual([]);
  });

  it.each([
    ["this client picks another kind", () => svc.selectKind(MOOD)],
    [
      "the server moves the room on to a stage",
      () =>
        p.remote((d) => {
          session(d).set("stage", SIZE);
          session(d).set("round", "stage-round");
        }),
    ],
  ])("SVC-KIND-24: a pending Reveal settles as not revealed when %s", async (_, act) => {
    svc.selectKind(GATE);
    const revealed = svc.revealVotes();
    act();
    await expect(revealed).resolves.toBe(false);
    // A result for the old round that arrives late doesn't reveal the new one
    p.remote((d) => session(d).set("result", { round: "old", votes: {} }));
    expect(svc.phase()).toBe("voting");
  });

  it("SVC-KIND-25: a request that can't be sent settles as not revealed", async () => {
    p.sendMessage.mockImplementation(() => {
      throw new Error("socket closed");
    });
    await expect(svc.revealVotes()).resolves.toBe(false);
  });

  it("SVC-KIND-26: a countdown kind, once revealed: not locked, yet nobody votes into it", () => {
    p.remote((d) => {
      session(d).set("kind", CHECK);
      session(d).set("settings", CHECK_SETTINGS);
    });
    expect(svc.ballotLocked()).toBe(true);
    close({ p2: "no" });
    expect(svc.ballotLocked()).toBe(false);
    svc.vote("yes");
    expect(votes().size).toBe(0);
    expect(svc.ballots()).toEqual({ p2: "no" });
    expect(svc.summary().line).toBe("Not confident (1 of 1)");
  });

  it("SVC-KIND-27: picking a kind starts a new round: the old result no longer shows", () => {
    svc.selectKind(MOOD);
    close({ me: "up" });
    expect(svc.phase()).toBe("revealed");
    svc.selectKind(SIZE);
    expect(svc.phase()).toBe("voting");
    expect(svc.ballots()).toEqual({});
    expect(svc.revealedLive()).not.toBe(svc.roundId());
  });
});

describe("saved voting types and kindRev", () => {
  const SAVED = { ...MOOD, id: `custom-${"1".repeat(20)}`, title: "Mood v1" };
  const entry = (rev: number, title = `Mood v${rev}`) => ({
    kind: { ...SAVED, title },
    rev,
    createdBy: "user-dana",
    createdByName: "Dana",
  });

  it("SVC-KIND-REV-01: picking a saved type stores its rev; a plugin kind clears it", () => {
    svc.selectKind(SAVED, 10);
    expect(session().get("kindRev")).toBe(10);
    expect(svc.kindRev()).toBe(10);
    svc.selectKind(MOOD);
    expect(session().has("kindRev")).toBe(false);
    expect(svc.kindRev()).toBe(0);
  });

  it("SVC-KIND-REV-02: picking it again only starts over with a newer version", () => {
    svc.selectKind(SAVED, 10);
    svc.vote("up");
    svc.selectKind(SAVED, 10);
    svc.selectKind(SAVED, 5);
    expect(svc.votes()).toEqual({ me: "up" });
    svc.selectKind(entry(11).kind, 11);
    expect(svc.votes()).toEqual({});
    expect(svc.pickedKind().title).toBe("Mood v11");
    expect(svc.kindRev()).toBe(11);
  });

  it("SVC-KIND-REV-03: New Round takes a newer version from the list, never an older one", () => {
    svc.selectKind(entry(10).kind, 10);
    svc.setKindList([entry(9)]);
    svc.newRound();
    expect(svc.pickedKind().title).toBe("Mood v10");
    expect(svc.kindRev()).toBe(10);
    svc.setKindList([entry(12)]);
    svc.newRound();
    expect(svc.pickedKind().title).toBe("Mood v12");
    expect(session().get("kindRev")).toBe(12);
    // A version another client wrote is what this one sees
    p.remote((d) => {
      session(d).set("kind", entry(15).kind);
      session(d).set("kindRev", 15);
    });
    expect(svc.kindRev()).toBe(15);
    svc.newRound();
    expect(svc.pickedKind().title).toBe("Mood v15");
  });
});

describe("a game (scripted kind)", () => {
  it("SVC-GAME-01: its variables: start values on the root, then what the server stored", () => {
    expect(svc.isGame()).toBe(false);
    expect(svc.scriptVars()).toEqual({});
    p.remote((d) => {
      session(d).set("kind", GAME);
      // A state left from an earlier run doesn't show while the root is played (fresh start)
      session(d).set("script", { vars: { hp: 1, gold: 9, roll: 2 }, steps: 4 });
    });
    expect(svc.isGame()).toBe(true);
    expect(svc.scriptVars()).toEqual({ hp: 3, gold: 0, roll: 0 });
    p.remote((d) => {
      session(d).set("stage", sceneOf(GAME, "chest"));
      session(d).set("script", { vars: { hp: 3, gold: 4, roll: 4 }, steps: 1 });
    });
    expect(svc.kind().id).toBe("chest");
    expect(svc.isGame()).toBe(true);
    expect(svc.scriptVars()).toEqual({ hp: 3, gold: 4, roll: 4 });
    svc.newRound();
    expect(svc.scriptVars()).toEqual({ hp: 3, gold: 0, roll: 0 });
    svc.selectKind(MOOD);
    expect(svc.isGame()).toBe(false);
    expect(svc.scriptVars()).toEqual({});
  });

  it("SVC-GAME-02: an autostart countdown: locked until the server starts it; Start does nothing", () => {
    p.remote((d) => {
      session(d).set("kind", GAME);
      session(d).set("stage", sceneOf(GAME, "chest"));
    });
    expect(svc.kind().timer?.autostart).toBe(true);
    expect(svc.ballotLocked()).toBe(true);
    svc.startKindTimer();
    expect(session().get("timerState")).not.toBe("running");
    expect(svc.ballotLocked()).toBe(true);
    p.remote((d) => {
      session(d).set("timerState", "running");
      session(d).set("timerEndTime", T0 + 5000);
    });
    expect(svc.ballotLocked()).toBe(false);
    expect(svc.kindDeadline()).toBe(T0 + 5000);
  });
});
