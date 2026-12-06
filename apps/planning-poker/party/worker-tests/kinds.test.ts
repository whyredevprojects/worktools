// Voting types (docs/planning-poker/custom-kinds-ux.md, sections 5, 7, 8, 10 and 11): who may do
// what with saved types and with a team's settings, the caps, the check on save and on read, and
// the one voting type a team keeps on.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BUILTIN_IDS, BUILTIN_KINDS } from "../../src/app/kinds/builtin";
import {
  type AvailableKindsDto,
  type CreateTeamResponse,
  CUSTOM_KIND_ID,
  type CustomKindDto,
  LIMITS,
  type MyKindsDto,
  type TeamDetailDto,
  type TeamKindsDto,
  type TeamKindViewDto,
} from "../../src/app/shared/team-api";
import * as kindStore from "../api/kind-store";
import { anonymous, signUp, type TestClient } from "./helpers";

/** A valid manifest: radios, the most chosen answer. */
const manifest = (id = "triage", over: Record<string, unknown> = {}) => ({
  schema: 1,
  id,
  title: id === "triage" ? "Triage" : `Kind ${id}`,
  prompt: "Does it fit?",
  options: [
    { value: "fits", label: "Fits", icon: "🟢" },
    { value: "no", label: "Doesn't fit", icon: "🔴" },
  ],
  ballot: "radios",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mode" },
  ...over,
});

/** A first stage that closes by itself and leads to `next`. */
const gate = (id: string, next: string) =>
  manifest(id, { closeWhen: "all-answered", record: false, next: [{ kind: next }] });

/** A team with an owner, an admin, a plain member and an outsider. */
async function setup() {
  const owner = await signUp("Olive Owner");
  const admin = await signUp("Ada Admin");
  const member = await signUp("Max Member");
  const outsider = await signUp("Otto Outsider");
  const { team, invite } = await owner.json<CreateTeamResponse>(
    "POST",
    "/api/teams",
    { name: "Payments" },
    201,
  );
  for (const client of [admin, member]) {
    await client.json("POST", "/api/invites/accept", { token: invite.token });
  }
  const t = `/api/teams/${team.id}`;
  await owner.json("POST", `${t}/members/${admin.id}/make-admin`);
  return { owner, admin, member, outsider, team, t, invite };
}

const save = (client: TestClient, body: unknown) =>
  client.json<CustomKindDto>("POST", "/api/kinds", { manifest: body }, 201);

const enable = (client: TestClient, t: string, kindId: string, status = 204) =>
  client.json("PUT", `${t}/kinds/${kindId}`, undefined, status);

const teamList = (client: TestClient, t: string) =>
  client.json<TeamKindsDto>("GET", `${t}/kinds`).then((r) => r.kinds);

describe("my voting types", () => {
  it("KIND-01: signed out is 401", async () => {
    await anonymous().error("GET", "/api/kinds", undefined, 401);
    await anonymous().error("POST", "/api/kinds", { manifest: manifest() }, 401);
  });

  it("KIND-02: an owner saves one; it is stored checked, under a custom- id", async () => {
    const { owner } = await setup();
    const saved = await save(owner, manifest());
    expect(saved).toMatchObject({ title: "Triage", problems: null, teams: [] });
    expect(saved.id).toMatch(CUSTOM_KIND_ID);
    const row = await env.DB.prepare("SELECT manifest_id, manifest FROM custom_kinds WHERE id = ?")
      .bind(saved.id)
      .first<{ manifest_id: string; manifest: string }>();
    expect(row?.manifest_id).toBe("triage");
    expect(JSON.parse(row?.manifest ?? "")).toEqual(manifest());
    const mine = await owner.json<MyKindsDto>("GET", "/api/kinds");
    expect(mine).toMatchObject({ canCreate: true });
    expect(mine.kinds.map((k) => k.id)).toEqual([saved.id]);
  });

  it("KIND-03: an admin and a plain member may save; the member can't turn it on", async () => {
    const { owner, admin, member, t } = await setup();
    await save(admin, manifest());
    const k = await save(member, manifest());
    const mine = await member.json<MyKindsDto>("GET", "/api/kinds");
    expect(mine.canCreate).toBe(true);
    expect(mine.kinds.map((x) => x.id)).toEqual([k.id]);
    const err = await member.error("PUT", `${t}/kinds/${k.id}`, undefined, 403);
    expect(err.error.code).toBe("forbidden");
    expect(await teamList(owner, t)).toEqual([]);
  });

  it("KIND-04: a manifest that fails the check is 400 invalid_kind, with every problem", async () => {
    const { owner } = await setup();
    const err = await owner.error(
      "POST",
      "/api/kinds",
      { manifest: manifest("triage", { title: "", colour: "red" }) },
      400,
    );
    expect(err.error.code).toBe("invalid_kind");
    expect(err.error.fields?.["manifest"]?.split("\n")).toEqual([
      'the kind has an unknown key "colour"',
      '"title" must be 1 to 40 characters',
    ]);
    for (const id of ["points", "custom-mine"]) {
      const bad = await owner.error("POST", "/api/kinds", { manifest: manifest(id) }, 400);
      expect(bad.error.code).toBe("invalid_kind");
    }
    await owner.error("POST", "/api/kinds", { nope: 1 }, 400);
    expect((await owner.json<MyKindsDto>("GET", "/api/kinds")).kinds).toEqual([]);
  });

  it("KIND-05: the manifest id is unique per person (409 id_taken), not across people", async () => {
    const { owner, admin } = await setup();
    await save(owner, manifest());
    const err = await owner.error("POST", "/api/kinds", { manifest: manifest() }, 409);
    expect(err.error.code).toBe("id_taken");
    expect(err.error.fields?.["manifest"]).toBe(
      '"id": you already have a voting type with the id "triage" (Triage)',
    );
    await save(admin, manifest());
  });

  it("KIND-06: a person can save LIMITS.kindsPerPerson types", async () => {
    const { owner } = await setup();
    for (let i = 0; i < LIMITS.kindsPerPerson; i++) await save(owner, manifest(`kind-${i}`));
    const err = await owner.error("POST", "/api/kinds", { manifest: manifest("more") }, 409);
    expect(err.error.code).toBe("kind_limit");
    expect((await owner.json<MyKindsDto>("GET", "/api/kinds")).canCreate).toBe(false);
  });

  it("KIND-07: a request body over LIMITS.kindRequestBytes is refused before parsing", async () => {
    const { owner } = await setup();
    const manifest = "x".repeat(LIMITS.kindRequestBytes + 1000);
    const res = await owner.request("POST", "/api/kinds", { manifest });
    expect(res.status).toBe(413);
  });

  it("KIND-08: only the creator reads, edits or deletes one (404 for anyone else)", async () => {
    const { owner, admin, member, outsider } = await setup();
    const saved = await save(owner, manifest());
    const k = `/api/kinds/${saved.id}`;
    for (const client of [admin, member, outsider]) {
      await client.error("GET", k, undefined, 404);
      await client.error("PUT", k, { manifest: manifest() }, 404);
      await client.error("DELETE", k, undefined, 404);
    }
    await owner.error("GET", "/api/kinds/custom-nope", undefined, 404);
    await owner.error("GET", `/api/kinds/custom-${"0".repeat(20)}`, undefined, 404);
    expect((await owner.json<CustomKindDto>("GET", k)).title).toBe("Triage");
  });

  it("KIND-09: the creator edits it, the id too; a taken id is 409", async () => {
    const { owner } = await setup();
    const saved = await save(owner, manifest());
    await save(owner, manifest("sizes"));
    const k = `/api/kinds/${saved.id}`;
    const edited = await owner.json<CustomKindDto>("PUT", k, {
      manifest: manifest("triage-2", { title: "Triage 2" }),
    });
    expect(edited).toMatchObject({ id: saved.id, title: "Triage 2" });
    expect(edited.updatedAt).toBeGreaterThan(saved.updatedAt);
    const err = await owner.error("PUT", k, { manifest: manifest("sizes") }, 409);
    expect(err.error.code).toBe("id_taken");
  });

  it("KIND-10: a next rule names one of your own types, saved first", async () => {
    const { owner, admin } = await setup();
    await save(admin, manifest("stage"));
    const err = await owner.error("POST", "/api/kinds", { manifest: gate("combo", "stage") }, 400);
    expect(err.error.fields?.["manifest"]).toBe(
      'next[0].kind names "stage", which is not one of your voting types. Save that one first.',
    );
    await save(owner, manifest("stage"));
    expect((await save(owner, gate("combo", "stage"))).problems).toBeNull();
  });

  it("KIND-11: a save can't break another of your types", async () => {
    const { owner } = await setup();
    const stage = await save(owner, manifest("stage"));
    await save(owner, gate("combo", "stage"));
    const k = `/api/kinds/${stage.id}`;
    // Renaming the stage's id away
    const err = await owner.error("PUT", k, { manifest: manifest("renamed") }, 400);
    expect(err.error.fields?.["manifest"]).toContain('Saving this would break "Kind combo"');
    // Making the chain too long
    await save(owner, manifest("last"));
    const middle = await save(owner, gate("middle", "last"));
    const top = await save(owner, gate("top", "middle"));
    const deep = await owner.error(
      "PUT",
      `/api/kinds/${middle.id}`,
      { manifest: gate("middle", "combo") },
      400,
    );
    expect(deep.error.fields?.["manifest"]).toContain(
      'Saving this would break "Kind top": its "next" rules would chain more than 3 voting types.',
    );
    expect(top.problems).toBeNull();
  });

  it("KIND-12: deleting one that another names in next is 409 kind_in_use", async () => {
    const { owner } = await setup();
    const stage = await save(owner, manifest("stage"));
    const combo = await save(owner, gate("combo", "stage"));
    const err = await owner.error("DELETE", `/api/kinds/${stage.id}`, undefined, 409);
    expect(err.error).toMatchObject({
      code: "kind_in_use",
      message: "Kind combo uses this as a next stage. Change that first.",
    });
    await owner.json("DELETE", `/api/kinds/${combo.id}`, undefined, 204);
    await owner.json("DELETE", `/api/kinds/${stage.id}`, undefined, 204);
    expect((await owner.json<MyKindsDto>("GET", "/api/kinds")).kinds).toEqual([]);
  });

  it("KIND-13: the list is by title and says where each is enabled", async () => {
    const { owner, t, team } = await setup();
    const b = await save(owner, manifest("bbb", { title: "beta" }));
    const a = await save(owner, manifest("aaa", { title: "Alpha" }));
    await enable(owner, t, b.id);
    const mine = await owner.json<MyKindsDto>("GET", "/api/kinds");
    expect(mine.kinds.map((k) => [k.id, k.teams])).toEqual([
      [a.id, []],
      [b.id, [{ id: team.id, name: "Payments" }]],
    ]);
  });

  it("KIND-14: losing every manager role changes nothing about your own types", async () => {
    const { owner, admin, t } = await setup();
    const saved = await save(admin, manifest());
    await owner.json("POST", `${t}/members/${admin.id}/remove-admin`);
    const mine = await admin.json<MyKindsDto>("GET", "/api/kinds");
    expect(mine).toMatchObject({ canCreate: true });
    await admin.json("PUT", `/api/kinds/${saved.id}`, { manifest: manifest("x2") });
    await save(admin, manifest("new"));
    await admin.json("DELETE", `/api/kinds/${saved.id}`, undefined, 204);
  });

  it("KIND-15: someone in no team saves one and sees it in their list", async () => {
    const loner = await signUp();
    const saved = await save(loner, manifest());
    const mine = await loner.json<MyKindsDto>("GET", "/api/kinds");
    expect(mine.canCreate).toBe(true);
    expect(mine.kinds.map((k) => k.id)).toEqual([saved.id]);
  });
});

describe("a team's voting types", () => {
  it("KIND-20: the creator turns one on as owner or admin; idempotent", async () => {
    const { owner, admin, member, t } = await setup();
    const mine = await save(owner, manifest());
    const theirs = await save(admin, manifest("sizes"));
    await enable(owner, t, mine.id);
    await enable(owner, t, mine.id);
    await enable(admin, t, theirs.id);
    const list = await teamList(member, t);
    expect(list.map((k) => [k.kind.id, k.createdByName])).toEqual([
      [theirs.id, "Ada Admin"],
      [mine.id, "Olive Owner"],
    ]);
    expect(list[1]?.kind).toMatchObject({ id: mine.id, title: "Triage" });
    expect(list[1]?.rev).toBe(mine.updatedAt);
    const row = await env.DB.prepare(
      "SELECT enabled, added_by FROM team_kind_settings WHERE kind_id = ?",
    )
      .bind(mine.id)
      .first();
    expect(row).toEqual({ enabled: 1, added_by: owner.id });
  });

  it("KIND-21: only its creator adds a type to a team: others 404, a plain member 403", async () => {
    const { owner, admin, member, outsider, t } = await setup();
    const ownerKind = await save(owner, manifest());
    // Neither the owner nor another admin can bring in a type its creator never turned on here
    const adminKind = await save(admin, manifest("sizes"));
    await owner.error("PUT", `${t}/kinds/${adminKind.id}`, undefined, 404);
    await owner.error("GET", `${t}/kinds/${adminKind.id}`, undefined, 404);
    // A plain member who created a type elsewhere can't turn it on here
    const { team: other } = await member.json<CreateTeamResponse>(
      "POST",
      "/api/teams",
      { name: "Elsewhere" },
      201,
    );
    const memberKind = await save(member, manifest("mine"));
    const err = await member.error("PUT", `${t}/kinds/${memberKind.id}`, undefined, 403);
    expect(err.error.code).toBe("forbidden");
    await enable(member, `/api/teams/${other.id}`, memberKind.id);
    await outsider.error("PUT", `${t}/kinds/${ownerKind.id}`, undefined, 404);
    await outsider.error("GET", `${t}/kinds`, undefined, 404);
    await owner.error("PUT", `${t}/kinds/custom-nope`, undefined, 404);
    await owner.error("PUT", `${t}/kinds/not-a-kind`, undefined, 404);
    expect(await teamList(owner, t)).toEqual([]);
  });

  it("KIND-22: a team can have LIMITS.kindsPerTeam saved types on", async () => {
    const { owner, admin, t } = await setup();
    for (let i = 0; i < LIMITS.kindsPerTeam; i++) {
      await enable(owner, t, (await save(owner, manifest(`kind-${i}`))).id);
    }
    const extra = await save(admin, manifest("extra"));
    const err = await admin.error("PUT", `${t}/kinds/${extra.id}`, undefined, 409);
    expect(err.error).toMatchObject({
      code: "kind_limit",
      message: `Payments already has ${LIMITS.kindsPerTeam} voting types of its own on. Turn one off first.`,
    });
    // Turning on one that is on already still answers 204
    const first = (await teamList(owner, t))[0];
    if (!first) throw new Error("no kinds");
    await enable(owner, t, first.kind.id);
    // Built-ins don't count
    await owner.json("DELETE", `${t}/kinds/poll`, undefined, 204);
    await enable(owner, t, "poll");
  });

  it("KIND-23: once added, any owner or admin turns it off and on; a member can't", async () => {
    const { owner, admin, member, outsider, t } = await setup();
    const k = await save(owner, manifest());
    const path = `${t}/kinds/${k.id}`;
    await enable(owner, t, k.id);
    await outsider.error("DELETE", path, undefined, 404);
    expect((await member.error("DELETE", path, undefined, 403)).error.code).toBe("forbidden");
    expect((await member.error("PUT", path, undefined, 403)).error.code).toBe("forbidden");
    await admin.json("DELETE", path, undefined, 204);
    await admin.json("DELETE", path, undefined, 204);
    expect(await teamList(member, t)).toEqual([]);
    // The record that its creator added it stays, so an admin can turn it back on
    const row = await env.DB.prepare(
      "SELECT enabled, added_by FROM team_kind_settings WHERE kind_id = ?",
    )
      .bind(k.id)
      .first();
    expect(row).toEqual({ enabled: 0, added_by: owner.id });
    await enable(admin, t, k.id);
    expect((await teamList(member, t)).map((x) => x.kind.id)).toEqual([k.id]);
    // A type that was never added has nothing to turn off
    const fresh = await save(admin, manifest("fresh"));
    await admin.json("DELETE", `${t}/kinds/${fresh.id}`, undefined, 204);
  });

  it("KIND-24: stages are inlined with their custom- ids; editing one raises the rev", async () => {
    const { owner, member, t } = await setup();
    const stage = await save(owner, manifest("stage"));
    const combo = await save(owner, gate("combo", "stage"));
    await enable(owner, t, combo.id);
    const [entry] = await teamList(member, t);
    expect(entry?.kind.id).toBe(combo.id);
    expect(entry?.kind.next?.[0]?.kind).toMatchObject({ id: stage.id, title: "Kind stage" });
    const before = entry?.rev ?? 0;
    const edited = await owner.json<CustomKindDto>("PUT", `/api/kinds/${stage.id}`, {
      manifest: manifest("stage", { title: "Stage 2" }),
    });
    const [after] = await teamList(member, t);
    expect(after?.rev).toBe(edited.updatedAt);
    expect(after?.rev).toBeGreaterThan(before);
    expect(after?.kind.next?.[0]?.kind.title).toBe("Stage 2");
    // A stage doesn't have to be on, and doesn't count toward the cap
    expect((await teamList(member, t)).map((k) => k.kind.id)).toEqual([combo.id]);

    const view = await member.json<TeamKindViewDto>("GET", `${t}/kinds/${combo.id}`);
    expect(view).toMatchObject({ id: combo.id, createdByName: "Olive Owner" });
    expect(view.manifest).toEqual(gate("combo", "stage"));
    expect(view.stages).toEqual([manifest("stage", { title: "Stage 2" })]);
    await member.error("GET", `${t}/kinds/${stage.id}`, undefined, 404);
  });

  it("KIND-25: the team page lists built-ins, then saved types; members see only those on", async () => {
    const { owner, admin, member, t } = await setup();
    const k = await save(owner, manifest());
    const j = await save(admin, manifest("sizes", { title: "Sizes" }));
    const off = await save(admin, manifest("later", { title: "Later" }));
    const own = await save(owner, manifest("own", { title: "Own" }));
    await enable(owner, t, k.id);
    await enable(admin, t, j.id);
    await enable(admin, t, off.id);
    await admin.json("DELETE", `${t}/kinds/${off.id}`, undefined, 204);
    await owner.json("DELETE", `${t}/kinds/poll`, undefined, 204);
    // A stored manifest the running code no longer accepts
    await env.DB.prepare("UPDATE custom_kinds SET manifest = ? WHERE id = ?")
      .bind(JSON.stringify({ ...manifest("sizes"), ballot: "dial" }), j.id)
      .run();
    const asMember = await member.json<TeamDetailDto>("GET", t);
    const builtIn = asMember.kinds.filter((x) => x.builtIn);
    expect(builtIn.map((x) => [x.id, x.enabled])).toEqual(
      BUILTIN_KINDS.map(({ id }) => [id, id !== "poll"]),
    );
    expect(builtIn[0]).toMatchObject({ title: "Point voting", createdBy: null, usable: true });
    const saved = (d: TeamDetailDto) =>
      d.kinds
        .filter((x) => !x.builtIn)
        .map((x) => [x.title, x.createdByName, x.enabled, x.added, x.usable]);
    expect(saved(asMember)).toEqual([
      ["Kind sizes", "Ada Admin", true, true, false],
      ["Triage", "Olive Owner", true, true, true],
    ]);
    // The owner also sees the added type that is off, and their own not added yet
    expect(saved(await owner.json<TeamDetailDto>("GET", t))).toEqual([
      ["Kind sizes", "Ada Admin", true, true, false],
      ["Later", "Ada Admin", false, true, true],
      ["Own", "Olive Owner", false, false, true],
      ["Triage", "Olive Owner", true, true, true],
    ]);
    expect(own.id).toBeTruthy();
    // Left out of pickers, flagged to its creator, never rewritten
    expect(await member.json<TeamKindsDto>("GET", `${t}/kinds`)).toEqual({
      off: ["poll"],
      kinds: [expect.objectContaining({ createdBy: owner.id })],
    });
    const mine = await admin.json<CustomKindDto>("GET", `/api/kinds/${j.id}`);
    expect(mine.problems).toEqual(['"ballot" must be "cards" or "radios"']);
    expect((mine.manifest as { ballot: string }).ballot).toBe("dial");
    // It can't be turned on meanwhile
    await admin.json("DELETE", `${t}/kinds/${j.id}`, undefined, 204);
    const err = await admin.error("PUT", `${t}/kinds/${j.id}`, undefined, 409);
    expect(err.error.code).toBe("invalid_kind");
  });

  it("KIND-26: a creator who leaves keeps their types on; their edits still reach the team", async () => {
    const { owner, admin, member, t } = await setup();
    const a = await save(admin, manifest());
    await enable(admin, t, a.id);
    await owner.json("DELETE", `${t}/members/${admin.id}`, undefined, 204);
    expect((await teamList(member, t)).map((k) => k.kind.id)).toEqual([a.id]);
    const edited = await admin.json<CustomKindDto>("PUT", `/api/kinds/${a.id}`, {
      manifest: manifest("triage", { title: "Triage 2" }),
    });
    const [entry] = await teamList(member, t);
    expect(entry).toMatchObject({ rev: edited.updatedAt, kind: { title: "Triage 2" } });
    // Their list only names teams they are in
    expect((await admin.json<MyKindsDto>("GET", "/api/kinds")).kinds[0]?.teams).toEqual([]);
    // An owner or admin can turn it off, and back on
    await owner.json("DELETE", `${t}/kinds/${a.id}`, undefined, 204);
    await enable(owner, t, a.id);
    expect((await teamList(member, t)).map((k) => k.kind.id)).toEqual([a.id]);
  });

  it("KIND-27: a demoted creator's types stay on; they can't turn them off any more", async () => {
    const { owner, admin, member, t } = await setup();
    const a = await save(admin, manifest());
    await enable(admin, t, a.id);
    await owner.json("POST", `${t}/members/${admin.id}/remove-admin`);
    expect((await teamList(member, t)).map((k) => k.kind.id)).toEqual([a.id]);
    await admin.error("DELETE", `${t}/kinds/${a.id}`, undefined, 403);
  });

  it("KIND-28: built-ins are on by default; owners and admins turn them off and on", async () => {
    const { owner, admin, member, t, team } = await setup();
    expect(await member.json<TeamKindsDto>("GET", `${t}/kinds`)).toEqual({ off: [], kinds: [] });
    for (const id of ["points", "poll", "triage"]) {
      await member.error("DELETE", `${t}/kinds/${id}`, undefined, 403);
      await admin.json("DELETE", `${t}/kinds/${id}`, undefined, 204);
    }
    await member.error("PUT", `${t}/kinds/points`, undefined, 403);
    expect((await member.json<TeamKindsDto>("GET", `${t}/kinds`)).off).toEqual([
      "points",
      "poll",
      "triage",
    ]);
    await enable(owner, t, "points");
    await enable(owner, t, "points");
    expect((await member.json<TeamKindsDto>("GET", `${t}/kinds`)).off).toEqual(["poll", "triage"]);
    // Another team is untouched
    const { team: other } = await owner.json<CreateTeamResponse>(
      "POST",
      "/api/teams",
      { name: "Other" },
      201,
    );
    expect((await owner.json<TeamKindsDto>("GET", `/api/teams/${other.id}/kinds`)).off).toEqual([]);
    expect(team.id).not.toBe(other.id);
  });

  it("KIND-29: no one can turn off the last voting type", async () => {
    const { owner, admin, t, team } = await setup();
    const [last, ...rest] = BUILTIN_IDS;
    if (!last) throw new Error("no built-ins");
    for (const id of rest) await admin.json("DELETE", `${t}/kinds/${id}`, undefined, 204);
    const err = await owner.error("DELETE", `${t}/kinds/${last}`, undefined, 409);
    expect(err.error).toMatchObject({
      code: "last_kind",
      message: "A team needs at least one voting type on. Turn another one on first.",
    });
    // A saved type on counts
    const k = await save(admin, manifest());
    await enable(admin, t, k.id);
    await owner.json("DELETE", `${t}/kinds/${last}`, undefined, 204);
    expect((await owner.json<TeamKindsDto>("GET", `${t}/kinds`)).kinds).toHaveLength(1);
    // ...and is now the last one: it can't be turned off, nor deleted by its creator
    expect((await admin.error("DELETE", `${t}/kinds/${k.id}`, undefined, 409)).error.code).toBe(
      "last_kind",
    );
    const del = await admin.error("DELETE", `/api/kinds/${k.id}`, undefined, 409);
    expect(del.error).toMatchObject({ code: "last_kind" });
    expect(del.error.message).toContain("Payments");
    // The statement holds too, whoever asks
    const failed = await kindStore.setTeamKind(env.DB, {
      teamId: team.id,
      kindId: k.id,
      userId: owner.id,
      enabled: false,
      custom: true,
      now: Date.now(),
      limit: LIMITS.kindsPerTeam,
      builtins: BUILTIN_IDS,
    });
    expect(failed).toBe("last_kind");
    await enable(owner, t, last);
    await admin.json("DELETE", `/api/kinds/${k.id}`, undefined, 204);
  });

  it("KIND-29a: deleting a type or a team takes its settings rows along", async () => {
    const { owner, admin, t, team } = await setup();
    const k = await save(admin, manifest());
    await enable(admin, t, k.id);
    await admin.json("DELETE", `/api/kinds/${k.id}`, undefined, 204);
    expect(await teamList(owner, t)).toEqual([]);
    const count = (sql: string, id: string) =>
      env.DB.prepare(sql)
        .bind(id)
        .first<{ n: number }>()
        .then((r) => r?.n);
    expect(
      await count("SELECT COUNT(*) AS n FROM team_kind_settings WHERE kind_id = ?", k.id),
    ).toBe(0);
    const j = await save(admin, manifest("again"));
    await enable(admin, t, j.id);
    await owner.json("DELETE", `${t}/kinds/poll`, undefined, 204);
    await owner.json("DELETE", t, undefined, 204);
    expect(
      await count("SELECT COUNT(*) AS n FROM team_kind_settings WHERE team_id = ?", team.id),
    ).toBe(0);
    expect((await admin.json<MyKindsDto>("GET", "/api/kinds")).kinds.map((x) => x.id)).toEqual([
      j.id,
    ]);
  });
});

describe("quick rooms", () => {
  it("KIND-40: a signed-in person gets their own types and those on in their teams", async () => {
    const { owner, admin, member, outsider, t } = await setup();
    const mine = await save(admin, manifest("mine", { title: "Mine" }));
    const team = await save(owner, manifest("team", { title: "Team one" }));
    const offKind = await save(owner, manifest("off", { title: "Off" }));
    const notAdded = await save(owner, manifest("solo", { title: "Solo" }));
    await enable(owner, t, team.id);
    await enable(owner, t, offKind.id);
    await owner.json("DELETE", `${t}/kinds/${offKind.id}`, undefined, 204);
    // A member sees what is on in their teams
    const forMember = await member.json<AvailableKindsDto>("GET", "/api/kinds/available");
    expect(forMember.kinds.map((k) => k.kind.id)).toEqual([team.id]);
    // The admin: their own, and the team's
    const forAdmin = await admin.json<AvailableKindsDto>("GET", "/api/kinds/available");
    expect(forAdmin.kinds.map((k) => k.kind.title)).toEqual(["Mine", "Team one"]);
    expect(forAdmin.kinds[0]?.kind.id).toBe(mine.id);
    // The owner: all of theirs, each once
    const forOwner = await owner.json<AvailableKindsDto>("GET", "/api/kinds/available");
    expect(forOwner.kinds.map((k) => k.kind.title)).toEqual(["Off", "Solo", "Team one"]);
    expect(notAdded.id).toBeTruthy();
    // Someone in no team sees nothing; signed out is 401
    expect(await outsider.json<AvailableKindsDto>("GET", "/api/kinds/available")).toEqual({
      kinds: [],
    });
    await anonymous().error("GET", "/api/kinds/available", undefined, 401);
  });
});

/*
 * Races: the route reads roles first, the statement decides. Each test makes the other change
 * first, then runs the write the stale request would run.
 */
describe("concurrent changes", () => {
  const set = (teamId: string, kindId: string, userId: string, enabled: boolean) =>
    kindStore.setTeamKind(env.DB, {
      teamId,
      kindId,
      userId,
      enabled,
      custom: CUSTOM_KIND_ID.test(kindId),
      now: Date.now(),
      limit: LIMITS.kindsPerTeam,
      builtins: BUILTIN_IDS,
    });

  it("KIND-30: adding after the creator was demoted changes nothing", async () => {
    const { owner, admin, team, t } = await setup();
    const k = await save(admin, manifest());
    await owner.json("POST", `${t}/members/${admin.id}/remove-admin`);
    expect(await set(team.id, k.id, admin.id, true)).toBe("forbidden");
    expect(await teamList(owner, t)).toEqual([]);
  });

  it("KIND-31: creating needs no manager role, only room under the limit", async () => {
    const { owner, admin, t } = await setup();
    await owner.json("POST", `${t}/members/${admin.id}/remove-admin`);
    const row = {
      id: `custom-${"a".repeat(20)}`,
      created_by: admin.id,
      manifest_id: "late",
      manifest: JSON.stringify(manifest("late")),
      created_at: 1,
      updated_at: 1,
    };
    expect(await kindStore.createKind(env.DB, row, LIMITS.kindsPerPerson)).toBeNull();
    const next = { ...row, id: `custom-${"b".repeat(20)}`, manifest_id: "later" };
    expect(await kindStore.createKind(env.DB, next, 1)).toBe("kind_limit");
  });

  it("KIND-32: a toggle by an admin who was just demoted changes nothing", async () => {
    const { owner, admin, team, t } = await setup();
    const k = await save(owner, manifest());
    await enable(owner, t, k.id);
    await owner.json("POST", `${t}/members/${admin.id}/remove-admin`);
    expect(await set(team.id, k.id, admin.id, false)).toBe("forbidden");
    expect(await set(team.id, "points", admin.id, false)).toBe("forbidden");
    expect((await teamList(owner, t)).map((x) => x.kind.id)).toEqual([k.id]);
    expect((await owner.json<TeamKindsDto>("GET", `${t}/kinds`)).off).toEqual([]);
  });

  it("KIND-33: two admins turning off the last two voting types leave one on", async () => {
    const { owner, admin, team, t } = await setup();
    const [a, b, ...rest] = BUILTIN_IDS;
    if (!a || !b) throw new Error("too few built-ins");
    for (const id of rest) await owner.json("DELETE", `${t}/kinds/${id}`, undefined, 204);
    const results = await Promise.all([
      set(team.id, a, owner.id, false),
      set(team.id, b, admin.id, false),
    ]);
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(results.filter((r) => r === "last_kind")).toHaveLength(1);
    expect((await owner.json<TeamKindsDto>("GET", `${t}/kinds`)).off).toHaveLength(
      BUILTIN_IDS.length - 1,
    );
  });
});
