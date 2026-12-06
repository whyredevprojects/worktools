import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it } from "vitest";
import {
  CHECK,
  CHECK_SETTINGS,
  GAME,
  MOOD,
  POLL,
  POLL_SETTINGS,
  SIZE,
} from "../../../testing/kinds";
import { createRoomServiceStub, type RoomServiceStub } from "../../../testing/room-service-stub";
import { RoomService } from "../../services/room.service";
import { sceneOf } from "../../shared/kind-script";
import { BallotComponent } from "./ballot";

let stub: RoomServiceStub;
let fixture: ComponentFixture<BallotComponent>;
let el: HTMLElement;

const cards = () => Array.from(el.querySelectorAll<HTMLElement>("wa-button.poker-card"));
const radios = () => Array.from(el.querySelectorAll<HTMLElement & { value: string }>("wa-radio"));
const group = () => el.querySelector<HTMLElement & { value: string | null }>("wa-radio-group");
const text = (e: Element | null) => e?.textContent?.replace(/\s+/g, " ").trim();

function render(): void {
  fixture = TestBed.createComponent(BallotComponent);
  fixture.detectChanges();
  el = fixture.nativeElement as HTMLElement;
}

beforeEach(() => {
  stub = createRoomServiceStub();
  TestBed.configureTestingModule({ providers: [{ provide: RoomService, useValue: stub }] });
});

describe("cards", () => {
  it("BALLOT-01: point voting shows its deck", () => {
    render();
    expect(cards().map(text)).toEqual([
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
    expect(el.querySelector(".prompt")).toBeNull();
    expect(el.querySelector(".hint")).toBeNull();
  });

  it("BALLOT-02: a card votes; the chosen card again takes the vote back", () => {
    render();
    cards()[4].click();
    expect(stub.vote).toHaveBeenCalledWith("5");
    stub.votes.set({ me: "5" });
    fixture.detectChanges();
    expect(cards()[4].hasAttribute("data-selected")).toBe(true);
    expect(cards()[4].getAttribute("variant")).toBe("brand");
    cards()[4].click();
    expect(stub.clearVote).toHaveBeenCalledTimes(1);
    cards()[5].click();
    expect(stub.vote).toHaveBeenLastCalledWith("8");
  });

  it("BALLOT-03: without reclickClears the chosen card does nothing", () => {
    stub.kind.set(MOOD);
    stub.votes.set({ me: "up" });
    render();
    expect(cards().map(text)).toEqual(["🟢 Up", "🔴 Down"]);
    cards()[0].click();
    expect(stub.clearVote).not.toHaveBeenCalled();
    expect(stub.vote).not.toHaveBeenCalled();
  });

  it("BALLOT-04: disabled once the round is revealed", () => {
    stub.phase.set("revealed");
    render();
    expect(cards().every((c) => c.hasAttribute("disabled"))).toBe(true);
  });
});

describe("radios", () => {
  beforeEach(() => stub.kind.set(SIZE));

  it("BALLOT-05: one radio per option, under the kind's prompt", () => {
    render();
    expect(radios().map(text)).toEqual(["Small", "Large", "Not sure"]);
    expect(radios().map((r) => r.value)).toEqual(["s", "l", "unsure"]);
    expect(group()?.getAttribute("label")).toBe("How big?");
    expect(group()?.value).toBeNull();
  });

  it("BALLOT-06: choosing votes, and the group shows my vote", () => {
    render();
    const g = group();
    if (!g) throw new Error("no radio group");
    g.value = "l";
    g.dispatchEvent(new Event("change"));
    expect(stub.vote).toHaveBeenCalledWith("l");
    stub.votes.set({ me: "s" });
    fixture.detectChanges();
    expect(g.value).toBe("s");
    expect(g.hasAttribute("disabled")).toBe(false);
    stub.phase.set("revealed");
    fixture.detectChanges();
    expect(g.hasAttribute("disabled")).toBe(true);
  });

  it("BALLOT-07: says what no answer counts as", () => {
    render();
    expect(text(el.querySelector(".hint"))).toBe("No answer counts as “Not sure”.");
  });

  it("BALLOT-08: a vote that isn't one of the options isn't shown as mine", () => {
    stub.votes.set({ me: "5" });
    render();
    expect(group()?.value).toBeNull();
  });
});

describe("a kind with a form", () => {
  beforeEach(() => stub.kind.set(POLL));

  it("BALLOT-09: no ballot until the form is filled in", () => {
    render();
    expect(text(el.querySelector('[data-testid="ballot-waiting"]'))).toBe(
      "Voting starts once this is filled in: Question, Choice",
    );
    expect(radios()).toEqual([]);
  });

  it("BALLOT-09b: a revealed round doesn't say voting starts later", () => {
    stub.phase.set("revealed");
    render();
    expect(el.querySelector('[data-testid="ballot-waiting"]')).toBeNull();
  });

  it("BALLOT-10: the room's options, under the room's question", () => {
    stub.settings.set(POLL_SETTINGS);
    render();
    expect(group()?.getAttribute("label")).toBe("Lunch?");
    expect(radios().map(text)).toEqual(["Pizza", "Sushi"]);
    expect(el.querySelector(".hint")).toBeNull();
  });
});

describe("a kind with a timer", () => {
  it("BALLOT-T1: locked until the countdown starts", () => {
    stub.kind.set(CHECK);
    stub.settings.set(CHECK_SETTINGS);
    render();
    expect(group()?.hasAttribute("disabled")).toBe(true);
    expect(text(el.querySelector("[data-testid=ballot-locked]"))).toBe(
      "Voting opens when the timer starts.",
    );
    stub.timerState.set("running");
    stub.timerEndTime.set(Date.now() + 60_000);
    fixture.detectChanges();
    expect(group()?.hasAttribute("disabled")).toBe(false);
    expect(el.querySelector("[data-testid=ballot-locked]")).toBeNull();
  });
});

describe("a game", () => {
  it("BALLOT-G1: the scene's prompt names the game's variables, as a paragraph of story", () => {
    stub.kind.set(GAME);
    stub.scriptVars.set({ hp: 2, gold: 7, roll: 3 });
    render();
    const prompt = el.querySelector("wa-radio-group > [slot=label]");
    expect(text(prompt)).toBe("HP 2, gold 7. A door.");
    expect(prompt?.classList.contains("scene")).toBe(true);
    expect(group()?.hasAttribute("label")).toBe(false);
    stub.scriptVars.set({ hp: 1, gold: 7, roll: 3 });
    fixture.detectChanges();
    expect(text(el.querySelector("wa-radio-group > [slot=label]"))).toBe("HP 1, gold 7. A door.");
  });

  it("BALLOT-G2: an autostart countdown: locked until it runs, without asking anyone to start it", () => {
    const chest = sceneOf(GAME, "chest");
    if (!chest) throw new Error("no chest");
    stub.kind.set(chest);
    render();
    expect(group()?.hasAttribute("disabled")).toBe(true);
    expect(el.querySelector("[data-testid=ballot-locked]")).toBeNull();
  });
});
