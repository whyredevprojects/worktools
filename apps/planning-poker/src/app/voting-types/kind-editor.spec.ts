// The voting type editor (kind-editor.ts): loading, the live check, saving.
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from "@angular/router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTeamApiStub, type TeamApiStub } from "../../testing/team-api-stub";
import { ApiError, TeamApiService } from "../services/team-api.service";
import type { CustomKindDto } from "../shared/team-api";
import { KindEditorComponent } from "./kind-editor";

let api: TeamApiStub;
let params: Record<string, string> = {};
let query: Record<string, string> = {};

const manifest = (id: string, title = `Kind ${id}`) => ({
  schema: 1,
  id,
  title,
  prompt: "",
  options: [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ],
  ballot: "radios",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mode" },
});
const dto = (n: number, m: unknown, teams: CustomKindDto["teams"] = []): CustomKindDto => ({
  id: `custom-${String(n).padStart(20, "0")}`,
  manifest: m,
  title: (m as { title: string }).title,
  createdAt: 1,
  updatedAt: n,
  problems: null,
  teams,
});

async function setup(): Promise<KindEditorComponent> {
  const c = TestBed.runInInjectionContext(() => new KindEditorComponent());
  await c.load();
  return c;
}

/** Types into the editor and lets the 200 ms check run. */
function type(c: KindEditorComponent, text: string): void {
  c.onInput({ target: { value: text } } as unknown as Event);
  vi.advanceTimersByTime(200);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  params = {};
  query = {};
  api = createTeamApiStub();
  api.myKinds.mockResolvedValue({ kinds: [], canCreate: true });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: TeamApiService, useValue: api },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            get paramMap() {
              return convertToParamMap(params);
            },
            get queryParamMap() {
              return convertToParamMap(query);
            },
          },
        },
      },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("KindEditorComponent", () => {
  it("KED-01: a new type starts empty; typing is checked after 200 ms", async () => {
    const c = await setup();
    expect(c.heading()).toBe("New voting type");
    expect(c.check().state).toBe("empty");
    c.onInput({
      target: { value: JSON.stringify(manifest("triage", "Triage")) },
    } as unknown as Event);
    expect(c.check().state).toBe("empty");
    vi.advanceTimersByTime(200);
    expect(c.check().state).toBe("valid");
    expect(c.heading()).toBe("Triage");
    expect(c.canSave()).toBe(true);
  });

  it("KED-02: a pasted code fence is stripped", async () => {
    const c = await setup();
    type(c, `\`\`\`json\n${JSON.stringify(manifest("triage"))}\n\`\`\``);
    expect(c.text().startsWith("{")).toBe(true);
    expect(c.check().state).toBe("valid");
  });

  it("KED-03: problems block Save; the preview keeps the last valid version", async () => {
    const c = await setup();
    type(c, JSON.stringify(manifest("triage")));
    type(c, JSON.stringify({ ...manifest("triage"), ballot: "dial" }));
    expect(c.problems()).toEqual(['"ballot" must be "cards" or "radios"']);
    expect(c.canSave()).toBe(false);
    expect(c.previewKind()?.id).toBe("custom-00000000000000000000");
  });

  it("KED-04: the first save stores it and moves to its URL, asking it to open Teams", async () => {
    const c = await setup();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, "navigate").mockResolvedValue(true);
    const created = dto(7, manifest("triage", "Triage"));
    api.createKind.mockResolvedValue(created);
    type(c, JSON.stringify(manifest("triage", "Triage")));
    await c.save();
    expect(api.createKind).toHaveBeenCalledWith(manifest("triage", "Triage"));
    expect(navigate).toHaveBeenCalledWith(["/voting-types", created.id], {
      replaceUrl: true,
      state: { teams: true },
    });
    expect(c.status()).toBe("Saved");
    expect(c.dirty()).toBe(false);
  });

  it("KED-04a: the editor the route makes after the first save opens the Teams dialog", async () => {
    const created = dto(7, manifest("triage", "Triage"));
    api.myKinds.mockResolvedValue({ kinds: [created], canCreate: true });
    params = { kindId: created.id };
    history.replaceState({ teams: true }, "");
    try {
      const c = await setup();
      expect(c.teamsOpen()).toBe(true);
    } finally {
      history.replaceState(null, "");
    }
    // Opened any other way, it stays shut
    expect((await setup()).teamsOpen()).toBe(false);
  });

  it("KED-05: the server's problems show in the same list", async () => {
    const c = await setup();
    api.createKind.mockRejectedValue(
      new ApiError(400, "invalid_kind", "This voting type needs fixing", { manifest: "one\ntwo" }),
    );
    type(c, JSON.stringify(manifest("triage")));
    await c.save();
    expect(c.problems()).toEqual(["one", "two"]);
    expect(c.canSave()).toBe(false);
  });

  it("KED-06: an existing type loads; the in-use line names its teams", async () => {
    const saved = dto(3, manifest("triage", "Triage"), [
      { id: "t1", name: "Payments" },
      { id: "t2", name: "Ops" },
    ]);
    params = { kindId: saved.id };
    api.myKinds.mockResolvedValue({ kinds: [saved], canCreate: true });
    const c = await setup();
    expect(c.saved()).toEqual(saved);
    expect(c.dirty()).toBe(false);
    expect(c.canSave()).toBe(false);
    expect(c.inUse()).toBe("On in Payments and Ops. Saving changes it there from the next round.");
    api.updateKind.mockResolvedValue({ ...saved, title: "Triage 2" });
    type(c, JSON.stringify(manifest("triage", "Triage 2")));
    await c.save();
    expect(api.updateKind).toHaveBeenCalledWith(saved.id, manifest("triage", "Triage 2"));
  });

  it("KED-07: someone else's or a missing id: not found", async () => {
    params = { kindId: `custom-${"9".repeat(20)}` };
    const c = await setup();
    expect(c.notFound()).toBe(true);
  });

  it("KED-08: Duplicate starts from a copy with -copy added to a taken id", async () => {
    const saved = dto(3, manifest("triage", "Triage"));
    query = { from: saved.id };
    api.myKinds.mockResolvedValue({ kinds: [saved], canCreate: true });
    const c = await setup();
    expect(JSON.parse(c.text()).id).toBe("triage-copy");
    expect(c.check().state).toBe("valid");
  });

  it("KED-09: leaving with unsaved changes asks first", async () => {
    const c = await setup();
    expect(c.canLeave()).toBe(true);
    type(c, "{");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(c.canLeave()).toBe(false);
    expect(confirm).toHaveBeenCalledWith("Discard your changes?");
  });
});
