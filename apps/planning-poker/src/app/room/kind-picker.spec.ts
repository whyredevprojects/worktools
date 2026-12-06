// The room's kind picker (RoomViewComponent): point voting, then the plugin kinds, then saved
// types (minus whatever a team turned off).
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECK, GAME, MOOD, POLL, SIZE } from "../../testing/kinds";
import { createRoomServiceStub, type RoomServiceStub } from "../../testing/room-service-stub";
import { POINTS } from "../kinds/core";
import { loadPluginKinds } from "../kinds/registry";
import { RoomService } from "../services/room.service";
import type { ResolvedKind } from "../shared/kind";
import { sceneOf } from "../shared/kind-script";
import type { TeamKindDto, TeamKindsDto } from "../shared/team-api";
import { RoomViewComponent } from "./room-view";

let stub: RoomServiceStub;
let fixture: ComponentFixture<RoomViewComponent>;
let el: HTMLElement;
let plugins: readonly ResolvedKind[];

const text = (e: Element) => e.textContent?.replace(/\s+/g, " ").trim() ?? "";
const buttons = () => Array.from(el.querySelectorAll<HTMLElement>(".kind-picker wa-button"));
const button = (label: string) => {
  const found = buttons().find((b) => text(b) === label);
  if (!found) throw new Error(`no wa-button "${label}"`);
  return found;
};

function render(inputs: { team?: boolean; kindList?: TeamKindsDto | null } = {}): void {
  fixture = TestBed.createComponent(RoomViewComponent);
  if (inputs.team !== undefined) fixture.componentRef.setInput("team", inputs.team);
  if (inputs.kindList !== undefined) fixture.componentRef.setInput("kindList", inputs.kindList);
  fixture.detectChanges();
  el = fixture.nativeElement as HTMLElement;
}

/** Lets the picker's lazy load of the plugin kinds land. */
async function loaded(): Promise<void> {
  await loadPluginKinds();
  await fixture.whenStable();
  fixture.detectChanges();
}

beforeEach(async () => {
  stub = createRoomServiceStub();
  vi.spyOn(
    RoomViewComponent.prototype as unknown as { fireConfetti(): void },
    "fireConfetti",
  ).mockImplementation(() => undefined);
  TestBed.configureTestingModule({ providers: [{ provide: RoomService, useValue: stub }] });
  // The child components have their own specs; here they are just their tags
  TestBed.overrideComponent(RoomViewComponent, { set: { imports: [] } });
  plugins = await loadPluginKinds();
});

afterEach(() => vi.restoreAllMocks());

describe("kind picker", () => {
  it("PICK-01: a quick room offers point voting and every plugin kind", async () => {
    render();
    await loaded();
    expect(plugins.length).toBeGreaterThan(0);
    expect(buttons().map(text)).toEqual(["Point voting", ...plugins.map((kind) => kind.title)]);
    expect(button("Point voting").getAttribute("aria-checked")).toBe("true");
  });

  it("PICK-02: plugin kinds show as built-in: no badge, and no toggle to show them", async () => {
    render();
    await loaded();
    expect(el.querySelectorAll(".kind-picker wa-badge")).toHaveLength(0);
    expect(el.querySelectorAll(".kind-picker [aria-pressed]")).toHaveLength(0);
  });

  it("PICK-03: until the plugin kinds load only point voting shows", () => {
    render();
    expect(buttons().map(text)).toEqual(["Point voting"]);
  });

  it("PICK-04: picking a plugin kind hands the room its resolved definition", async () => {
    render();
    await loaded();
    const kind = plugins[0];
    button(kind.title).click();
    expect(stub.selectKind).toHaveBeenCalledWith(kind);
  });

  it("PICK-05: the picked kind is the checked one; Point voting leaves it", async () => {
    stub.kind.set(plugins[0]);
    render();
    await loaded();
    const picked = button(plugins[0].title);
    expect(picked.getAttribute("aria-checked")).toBe("true");
    expect(picked.getAttribute("variant")).toBe("brand");
    expect(button("Point voting").getAttribute("aria-checked")).toBe("false");
    button("Point voting").click();
    expect(stub.selectKind).toHaveBeenCalledWith(POINTS);
  });
});

describe("what a kind adds to the room", () => {
  const has = (tag: string) => el.querySelector(tag) !== null;

  it("PICK-08: point voting: its optional ticket link and the ballot", () => {
    render();
    expect(has("app-ballot")).toBe(true);
    expect(has("app-kind-settings")).toBe(true);
    expect(has("app-option-results")).toBe(false);
  });

  it("PICK-09: a kind with settings shows its form, to observers too", () => {
    stub.kind.set(POLL);
    stub.isObserver.set(true);
    render();
    expect(has("app-kind-settings")).toBe(true);
    expect(has("app-ballot")).toBe(false);
  });

  it("PICK-10: results per option show once the round is revealed", () => {
    stub.kind.set(POLL);
    render();
    expect(has("app-option-results")).toBe(false);
    stub.phase.set("revealed");
    fixture.detectChanges();
    expect(has("app-option-results")).toBe(true);
  });

  it("PICK-11: ...or right away when the kind's votes are live", () => {
    stub.kind.set({ ...MOOD, results: { layout: "per-option", stat: "mode" } });
    render();
    expect(has("app-option-results")).toBe(true);
  });

  it("PICK-13: a kind with a timer: its own countdown with Start instead of the room's timer", () => {
    stub.kind.set(CHECK);
    stub.settings.set({ item: "Login" });
    stub.timerVisible.set(true);
    stub.timerState.set("paused");
    render();
    expect(el.querySelectorAll("app-timer")).toHaveLength(1);
    expect(has("[data-testid=kind-timer]")).toBe(true);
    const start = el.querySelector<HTMLElement>("[data-testid=start-kind-timer]");
    expect(start?.hasAttribute("disabled")).toBe(false);
    start?.click();
    expect(stub.startKindTimer).toHaveBeenCalled();
    // Once it runs, no Start; once revealed, no countdown
    stub.timerState.set("running");
    stub.timerEndTime.set(Date.now() + 30_000);
    fixture.detectChanges();
    expect(has("[data-testid=start-kind-timer]")).toBe(false);
    expect(has("[data-testid=kind-timer]")).toBe(true);
    stub.phase.set("revealed");
    fixture.detectChanges();
    expect(has("app-timer")).toBe(false);
  });

  it("PICK-G1: a game shows its variables; any other kind doesn't", () => {
    render();
    expect(has("app-script-hud")).toBe(false);
    stub.kind.set(GAME);
    fixture.detectChanges();
    expect(has("app-script-hud")).toBe(true);
  });

  it("PICK-G2: an autostart countdown has no Start: it says it is starting", () => {
    const chest = sceneOf(GAME, "chest");
    if (!chest) throw new Error("no chest");
    stub.kind.set(chest);
    // Only an observer here: the server waits for someone who votes
    stub.uniquePlayers.set([{ name: "Obs", peerId: "o", observer: true }]);
    render();
    expect(has("[data-testid=kind-timer]")).toBe(true);
    expect(has("[data-testid=start-kind-timer]")).toBe(false);
    const starting = (): string =>
      text(el.querySelector("[data-testid=kind-timer-starting]") ?? el);
    expect(starting()).toBe("Starts when someone votes");
    stub.uniquePlayers.set([{ name: "Ann", peerId: "a" }]);
    fixture.detectChanges();
    expect(starting()).toBe("Starting…");
    stub.connected.set(false);
    fixture.detectChanges();
    expect(text(el.querySelector("[data-testid=kind-timer-starting]") ?? el)).toBe("Connecting…");
    // Once the server started it: the countdown alone
    stub.connected.set(true);
    stub.timerState.set("running");
    stub.timerEndTime.set(Date.now() + 5000);
    fixture.detectChanges();
    expect(has("[data-testid=kind-timer-starting]")).toBe(false);
    expect(has("[data-testid=kind-timer]")).toBe(true);
  });

  it("PICK-14: a kind's timer can't start before its settings are filled in", () => {
    stub.kind.set(CHECK);
    render();
    const start = el.querySelector<HTMLElement>("[data-testid=start-kind-timer]");
    expect(start?.hasAttribute("disabled")).toBe(true);
    expect(text(el.querySelector("[data-testid=kind-timer]") ?? el)).toContain("Fill in Item name");
  });

  it("PICK-12: a kind's own idea of consensus decides the confetti", () => {
    stub.kind.set({ ...SIZE, results: { ...SIZE.results, celebrate: "unanimous" } });
    stub.votes.set({ p1: "s", p2: "s", p3: "unsure" });
    stub.phase.set("revealed");
    stub.revealedLive.set("");
    render();
    expect(fixture.componentInstance.hasConsensus()).toBe(true);
    stub.kind.set(SIZE);
    expect(fixture.componentInstance.hasConsensus()).toBe(false);
  });
});

/** A saved type as the API serves it. */
const saved = (n: number, title: string, rev = 1, by = "Dana K."): TeamKindDto => ({
  kind: { ...POLL, id: `custom-${String(n).padStart(20, "0")}`, title },
  rev,
  createdBy: `user-${n}`,
  createdByName: by,
});

describe("team rooms", () => {
  it("PICK-20: exactly the types the team has on, saved ones marked Custom", async () => {
    const triage = saved(1, "Sizing");
    render({ team: true, kindList: { off: [plugins[0].id], kinds: [triage] } });
    await loaded();
    expect(buttons().map(text)).toEqual([
      "Point voting",
      ...plugins.slice(1).map((kind) => kind.title),
      "Sizing Custom",
    ]);
    expect(button("Sizing Custom").getAttribute("title")).toBe("By Dana K. · only in this team");
    expect(stub.setKindList).toHaveBeenLastCalledWith([triage]);
  });

  it("PICK-21: a saved type is picked with its rev", async () => {
    const triage = saved(1, "Sizing", 42);
    render({ team: true, kindList: { off: [], kinds: [triage] } });
    await loaded();
    button("Sizing Custom").click();
    expect(stub.selectKind).toHaveBeenCalledWith(triage.kind, 42);
  });

  it("PICK-22: a plugin kind turned off hides its button", async () => {
    render({ team: true, kindList: { off: ["triage"], kinds: [] } });
    await loaded();
    expect(buttons().map(text)).not.toContain("Triage refinement");
    expect(buttons().map(text)[0]).toBe("Point voting");
  });

  it("PICK-23: until the list loads only point voting shows", async () => {
    render({ team: true, kindList: null });
    await loaded();
    expect(buttons().map(text)).toEqual(["Point voting"]);
  });

  it("PICK-24: a picked type the team no longer offers stays, marked Removed", async () => {
    const gone = saved(9, "Old poll");
    stub.kind.set(gone.kind);
    render({ team: true, kindList: { off: [], kinds: [] } });
    await loaded();
    const removed = button("Old poll Removed");
    expect(removed.getAttribute("aria-checked")).toBe("true");
    expect(removed.hasAttribute("disabled")).toBe(true);
    // Once the room picks another type it is gone
    stub.kind.set(POINTS);
    fixture.detectChanges();
    expect(buttons().map(text)).not.toContain("Old poll Removed");
  });

  it("PICK-25: point voting off: a fresh room moves to the first type on", async () => {
    render({ team: true, kindList: { off: ["points"], kinds: [] } });
    await loaded();
    expect(stub.selectKind).toHaveBeenCalledWith(plugins[0]);
  });

  it("PICK-26: point voting off: a room with votes stays, Point voting marked Removed", async () => {
    stub.votes.set({ p1: "3" });
    render({ team: true, kindList: { off: ["points"], kinds: [] } });
    await loaded();
    expect(stub.selectKind).not.toHaveBeenCalled();
    // Shown after the types on, like any picked type the team no longer offers
    expect(buttons().map(text)).toEqual([
      ...plugins.map((kind) => kind.title),
      "Point voting Removed",
    ]);
    const removed = button("Point voting Removed");
    expect(removed.getAttribute("aria-checked")).toBe("true");
    expect(removed.hasAttribute("disabled")).toBe(true);
  });

  it("PICK-26b: a room that picked point voting itself stays on it, marked Removed", async () => {
    stub.usingDefaultKind.set(false);
    render({ team: true, kindList: { off: ["points"], kinds: [] } });
    await loaded();
    expect(stub.selectKind).not.toHaveBeenCalled();
    expect(buttons().map(text)).toContain("Point voting Removed");
  });

  it("PICK-27: with nothing playable on, point voting stays offered", async () => {
    const off = ["points", ...plugins.map((k) => k.id)];
    render({ team: true, kindList: { off, kinds: [] } });
    await loaded();
    expect(buttons().map(text)).toEqual(["Point voting"]);
  });

  it("PICK-28: two buttons with one title: the saved one adds its creator", async () => {
    const twin = saved(2, plugins[0].title, 1, "Sam T.");
    render({ team: true, kindList: { off: [], kinds: [twin] } });
    await loaded();
    expect(buttons().map(text)).toContain(`${plugins[0].title} · Sam T. Custom`);
  });
});

describe("quick rooms", () => {
  it("PICK-30: signed out: core and the plugin kinds", async () => {
    render({ kindList: null });
    await loaded();
    expect(buttons().map(text)).toEqual(["Point voting", ...plugins.map((kind) => kind.title)]);
    expect(stub.setKindList).toHaveBeenLastCalledWith([]);
  });

  it("PICK-31: signed in: their saved types too, after the built-in ones", async () => {
    const mine = saved(3, "Risk poll");
    render({ kindList: { off: [], kinds: [mine] } });
    await loaded();
    expect(buttons().map(text)).toEqual([
      "Point voting",
      ...plugins.map((kind) => kind.title),
      "Risk poll Custom",
    ]);
    expect(button("Risk poll Custom").getAttribute("title")).toBe("By Dana K.");
    button("Risk poll Custom").click();
    expect(stub.selectKind).toHaveBeenCalledWith(mine.kind, 1);
  });

  it("PICK-32: nothing marks a quick room's picked kind Removed", async () => {
    const gone = saved(9, "Old poll");
    stub.kind.set(gone.kind);
    render({ kindList: { off: [], kinds: [] } });
    await loaded();
    expect(buttons().map(text)).not.toContain("Old poll Removed");
  });

  it("PICK-33: someone else's saved type the room plays shows as the picked one", async () => {
    const theirs = saved(9, "Stage A chain");
    stub.kind.set(theirs.kind);
    render({ kindList: null });
    await loaded();
    expect(buttons().map(text)).toEqual([
      "Point voting",
      ...plugins.map((kind) => kind.title),
      "Stage A chain Custom",
    ]);
    const checked = buttons().filter((b) => b.getAttribute("aria-checked") === "true");
    expect(checked.map(text)).toEqual(["Stage A chain Custom"]);
    expect(checked[0]?.hasAttribute("disabled")).toBe(true);
    // Once the room picks one this picker offers, it goes
    stub.kind.set(POINTS);
    fixture.detectChanges();
    expect(buttons().map(text)).not.toContain("Stage A chain Custom");
  });
});
