// A game's variables as badges (script-hud.ts).
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { GAME } from "../../../testing/kinds";
import { createRoomServiceStub, type RoomServiceStub } from "../../../testing/room-service-stub";
import { RoomService } from "../../services/room.service";
import { ScriptHudComponent } from "./script-hud";

let stub: RoomServiceStub;
let fixture: ComponentFixture<ScriptHudComponent>;
let el: HTMLElement;

const text = (e: Element | null) => e?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const badges = () => Array.from(el.querySelectorAll("wa-badge")).map(text);

function render(): void {
  fixture = TestBed.createComponent(ScriptHudComponent);
  fixture.detectChanges();
  el = fixture.nativeElement as HTMLElement;
}

beforeEach(() => {
  stub = createRoomServiceStub();
  TestBed.configureTestingModule({ providers: [{ provide: RoomService, useValue: stub }] });
});

describe("ScriptHudComponent", () => {
  it("HUD-01: the declared variables in order; the roll only once there was one", () => {
    stub.kind.set(GAME);
    stub.scriptVars.set({ hp: 3, gold: 0, roll: 0 });
    render();
    expect(badges()).toEqual(["hp 3", "gold 0"]);
    expect(el.querySelector("[data-testid=script-roll]")).toBeNull();
    stub.scriptVars.set({ hp: 2, gold: 5, roll: 4 });
    fixture.detectChanges();
    expect(badges()).toEqual(["hp 2", "gold 5", "4"]);
    expect(el.querySelector("[data-testid=script-roll] wa-icon")?.getAttribute("name")).toBe(
      "dice",
    );
  });

  it("HUD-02: nothing to show, no row", () => {
    stub.kind.set({ ...GAME, script: { ...GAME.script, show: [] } });
    stub.scriptVars.set({ hp: 3, gold: 0, roll: 4 });
    render();
    expect(el.querySelector("[data-testid=script-hud]")).toBeNull();
  });

  it("HUD-03: script.show picks what shows, in its order", () => {
    stub.kind.set({ ...GAME, script: { ...GAME.script, show: ["roll", "gold"] } });
    stub.scriptVars.set({ hp: 3, gold: 7, roll: 2 });
    render();
    expect(badges()).toEqual(["2", "gold 7"]);
  });
});
