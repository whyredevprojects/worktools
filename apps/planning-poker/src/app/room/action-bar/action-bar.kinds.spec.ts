// The action bar for kinds other than point voting (action-bar.spec.ts pins that one).
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GAME, GATE, MOOD, POLL, POLL_SETTINGS, SIZE } from "../../../testing/kinds";
import { createRoomServiceStub, type RoomServiceStub } from "../../../testing/room-service-stub";
import { POINTS } from "../../kinds/core";
import { RoomService } from "../../services/room.service";
import { ActionBarComponent } from "./action-bar";

let stub: RoomServiceStub;
const create = () => TestBed.runInInjectionContext(() => new ActionBarComponent());

beforeEach(() => {
  stub = createRoomServiceStub();
  stub.uniquePlayers.set([
    { name: "Ann", peerId: "p1" },
    { name: "Bob", peerId: "p2" },
  ]);
  TestBed.configureTestingModule({ providers: [{ provide: RoomService, useValue: stub }] });
});

describe("ActionBarComponent with a kind", () => {
  it("AB-G-01: a game's scene with rules offers Restart game, not Reveal", () => {
    stub.kind.set(GAME);
    expect(create().gameMovesOn()).toBe(true);
    stub.kind.set(MOOD);
    expect(create().gameMovesOn()).toBe(false);
    // An ending (no rules) reveals as usual
    stub.kind.set({ ...GAME, script: { ...GAME.script, rules: undefined } });
    expect(create().gameMovesOn()).toBe(false);
  });

  it("AB-K-01: only votes for the round's options are counted", () => {
    stub.kind.set(MOOD);
    stub.votes.set({ p1: "up", p2: "5" });
    expect(create().statusMessage()).toBe("Waiting for votes… (1/2)");
    stub.votes.set({ p1: "up", p2: "down" });
    expect(create().statusMessage()).toBe("All votes in!");
  });

  it("AB-K-02: the result is the kind's summary line", () => {
    stub.kind.set(MOOD);
    stub.votes.set({ p1: "up", p2: "up" });
    const c = create();
    expect(c.averageText()).toBe("🟢 Up (2 of 2)");
    // Not a number to paste into a ticket
    expect(c.averageValue()).toBeNull();
  });

  it("AB-K-03: a kind that averages still offers its points", () => {
    stub.kind.set(SIZE);
    stub.votes.set({ p1: "s", p2: "l" });
    const c = create();
    expect(c.averageText()).toBe("Avg: 2.5");
    expect(c.averageValue()).toBe("2.5");
  });

  it("AB-K-04: copies the average as the server froze it", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    stub.kind.set(SIZE);
    stub.votes.set({ p1: "s" });
    // The server counts the kind's default for Bob; here it adds a vote
    stub.revealVotes.mockImplementation(async () => {
      stub.votes.set({ p1: "s", p2: "l" });
      return true;
    });
    await create().revealAndCopy();
    expect(writeText).toHaveBeenCalledWith("2.5");
  });

  it("AB-K-06: Reveal is disabled until the round's form is filled in", () => {
    stub.kind.set(POLL);
    const fixture = TestBed.createComponent(ActionBarComponent);
    fixture.detectChanges();
    const reveal = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll("wa-button"),
    ).find((b) => b.textContent?.includes("Reveal Votes"));
    expect(reveal?.hasAttribute("disabled")).toBe(true);
    stub.settings.set(POLL_SETTINGS);
    fixture.detectChanges();
    expect(reveal?.hasAttribute("disabled")).toBe(false);
  });

  it("AB-K-05: revealing needs the server, for every kind", () => {
    stub.kind.set(GATE);
    const fixture = TestBed.createComponent(ActionBarComponent);
    fixture.detectChanges();
    const reveal = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll("wa-button"),
    ).find((b) => b.textContent?.includes("Reveal Votes"));
    expect(reveal?.hasAttribute("disabled")).toBe(false);
    stub.connected.set(false);
    fixture.detectChanges();
    expect(reveal?.hasAttribute("disabled")).toBe(true);
    // Every round is closed by the server: point voting too
    for (const kind of [MOOD, POINTS]) {
      stub.kind.set(kind);
      fixture.detectChanges();
      expect(reveal?.hasAttribute("disabled")).toBe(true);
    }
    stub.connected.set(true);
    fixture.detectChanges();
    expect(reveal?.hasAttribute("disabled")).toBe(false);
  });
});
