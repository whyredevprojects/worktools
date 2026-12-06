// My voting types (voting-types-page.ts) and its Teams dialog (kind-teams-dialog.ts).
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { beforeEach, describe, expect, it } from "vitest";
import { createTeamApiStub, type TeamApiStub } from "../../testing/team-api-stub";
import { ApiError, TeamApiService } from "../services/team-api.service";
import type { CustomKindDto, TeamSummaryDto } from "../shared/team-api";
import { KindTeamsDialogComponent } from "./kind-teams-dialog";
import { VotingTypesPageComponent } from "./voting-types-page";

let api: TeamApiStub;

const kind = (n: number, over: Partial<CustomKindDto> = {}): CustomKindDto => ({
  id: `custom-${String(n).padStart(20, "0")}`,
  manifest: { id: `k${n}`, title: `Kind ${n}` },
  title: `Kind ${n}`,
  createdAt: 1,
  updatedAt: Date.UTC(2026, 11, 2),
  problems: null,
  teams: [],
  ...over,
});
const team = (id: string, role: TeamSummaryDto["role"]): TeamSummaryDto => ({
  id,
  name: `Team ${id}`,
  role,
  memberCount: 3,
  liveSessionCount: 0,
  createdAt: 1,
});

beforeEach(() => {
  api = createTeamApiStub();
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: TeamApiService, useValue: api }],
  });
});

async function page(): Promise<VotingTypesPageComponent> {
  const c = TestBed.runInInjectionContext(() => new VotingTypesPageComponent());
  await c.load();
  return c;
}

describe("VotingTypesPageComponent", () => {
  it("VT-01: each row says where it is on and when it was edited", async () => {
    api.myKinds.mockResolvedValue({
      kinds: [kind(1, { teams: [{ id: "t1", name: "Payments" }] }), kind(2)],
      canCreate: true,
    });
    const c = await page();
    const [a, b] = c.data()?.kinds ?? [];
    if (!a || !b) throw new Error("no kinds");
    expect(c.detail(a)).toMatch(/^Payments · edited /);
    expect(c.detail(b)).toMatch(/^Not on in a team · edited /);
  });

  it("VT-02: Delete names the teams it is on in", async () => {
    const k = kind(1, {
      teams: [
        { id: "t1", name: "Payments" },
        { id: "t2", name: "Ops" },
      ],
    });
    api.myKinds.mockResolvedValue({ kinds: [k], canCreate: true });
    const c = await page();
    c.confirmDelete(k);
    expect(c.pending()?.message).toBe(
      "Delete Kind 1? It's on in Payments and Ops and disappears from their rooms. Rounds already running keep their copy. This can't be undone.",
    );
    api.deleteKind.mockRejectedValue(
      new ApiError(409, "last_kind", "It's the only voting type on in Payments."),
    );
    await c.runPending();
    expect(c.message()).toBe("It's the only voting type on in Payments.");
  });
});

describe("KindTeamsDialogComponent", () => {
  it("VT-10: teams where you manage, and those it is on in where you're a member", async () => {
    api.teams.mockResolvedValue([team("a", "owner"), team("b", "member"), team("c", "admin")]);
    const fixture = TestBed.createComponent(KindTeamsDialogComponent);
    fixture.componentRef.setInput("kind", kind(1, { teams: [{ id: "b", name: "Team b" }] }));
    fixture.componentRef.setInput("open", true);
    fixture.detectChanges();
    await fixture.whenStable();
    const rows = fixture.componentInstance.rows();
    expect(rows.map((r) => [r.team.id, r.on, r.manager])).toEqual([
      ["a", false, true],
      ["b", true, false],
      ["c", false, true],
    ]);
  });

  it("VT-11: a switch applies at once; a refusal shows inline", async () => {
    api.teams.mockResolvedValue([team("a", "owner")]);
    const k = kind(1);
    const fixture = TestBed.createComponent(KindTeamsDialogComponent);
    fixture.componentRef.setInput("kind", k);
    const c = fixture.componentInstance;
    const changed: CustomKindDto[] = [];
    c.changed.subscribe((x) => changed.push(x));
    api.setTeamKind.mockResolvedValue(undefined);
    api.kind.mockResolvedValue({ ...k, teams: [{ id: "a", name: "Team a" }] });
    await c.toggle(team("a", "owner"), true);
    expect(api.setTeamKind).toHaveBeenCalledWith("a", k.id, true);
    expect(changed.at(-1)?.teams).toEqual([{ id: "a", name: "Team a" }]);
    api.setTeamKind.mockRejectedValue(
      new ApiError(409, "kind_limit", "Team a already has 12 voting types of its own on."),
    );
    await c.toggle(team("a", "owner"), true);
    expect(c.errors()["a"]).toBe("Team a already has 12 voting types of its own on.");
  });
});
