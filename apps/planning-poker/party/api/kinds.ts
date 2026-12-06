/**
 * Saved voting types (docs/planning-poker/custom-kinds-ux.md, sections 7 and 10): `kindRoutes`
 * at /api/kinds for a person's own types, and the helpers teams.ts uses for a team's. Every save
 * and every read runs the check path of shared/custom-kind.ts with the running code; a stored
 * type that no longer passes is flagged, never rewritten. A type that isn't the caller's is 404.
 */

import { badRequest, forbidden, HttpError, notFound, requireUser } from "@workspace/accounts/app";
import { type Context, Hono } from "hono";
import { BUILTIN_IDS, BUILTIN_KINDS } from "../../src/app/kinds/builtin";
import {
  brokenBySave,
  checkCustomKind,
  type KindCheck,
  manifestTitle,
  type SavedKind,
  typesNaming,
} from "../../src/app/shared/custom-kind";
import {
  type AvailableKindsDto,
  CUSTOM_KIND_ID,
  type CustomKindDto,
  KIND_ERROR_CODES,
  LIMITS,
  type MyKindsDto,
  type TeamKindDto,
  type TeamKindSummaryDto,
  type TeamKindsDto,
  type TeamKindViewDto,
} from "../../src/app/shared/team-api";
import type { AppEnv } from "./env";
import * as kinds from "./kind-store";
import { userNames } from "./users";

type Ctx = Context<AppEnv>;

// --- Errors ---

const invalidKind = (problems: readonly string[], status: 400 | 409 = 400) =>
  new HttpError(
    status,
    KIND_ERROR_CODES.invalidKind,
    status === 400 ? "This voting type needs fixing" : "This voting type needs fixing first",
    { manifest: problems.join("\n") },
  );
const idTaken = (problems: readonly string[]) =>
  new HttpError(
    409,
    KIND_ERROR_CODES.idTaken,
    problems[0] ?? "You already have a voting type with that id",
    {
      manifest: problems.join("\n"),
    },
  );
const personLimit = () =>
  new HttpError(
    409,
    KIND_ERROR_CODES.kindLimit,
    `You have ${LIMITS.kindsPerPerson} voting types. Delete one to add another.`,
  );

// --- Reading rows ---

/** A stored manifest as JSON (the Worker wrote it, so it parses; null if it somehow doesn't). */
function manifestOf(row: kinds.CustomKindRow): unknown {
  try {
    return JSON.parse(row.manifest) as unknown;
  } catch {
    return null;
  }
}

const savedOf = (rows: readonly kinds.CustomKindRow[]): SavedKind[] =>
  rows.map((row) => ({ id: row.id, manifest: manifestOf(row), updatedAt: row.updated_at }));

const titleOf = (row: kinds.CustomKindRow): string =>
  manifestTitle(manifestOf(row), row.manifest_id);

const byTitle =
  <T>(title: (item: T) => string) =>
  (a: T, b: T) =>
    title(a).localeCompare(title(b), undefined, { sensitivity: "base" });

/** Row `row` checked beside its creator's other rows. */
const checkRow = (row: kinds.CustomKindRow, all: readonly kinds.CustomKindRow[]): KindCheck =>
  checkCustomKind(
    manifestOf(row),
    row.id,
    row.updated_at,
    savedOf(all.filter((other) => other.id !== row.id && other.created_by === row.created_by)),
  );

function kindDto(
  row: kinds.CustomKindRow,
  all: readonly kinds.CustomKindRow[],
  teams: readonly { kind_id: string; team_id: string; team_name: string }[],
): CustomKindDto {
  return {
    id: row.id,
    manifest: manifestOf(row),
    title: titleOf(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    problems: checkRow(row, all).problems?.slice() ?? null,
    teams: teams
      .filter((t) => t.kind_id === row.id)
      .map((t) => ({ id: t.team_id, name: t.team_name })),
  };
}

/** The `manifest` of a save request: at most LIMITS.kindRequestBytes, checked before parsing. */
async function manifestBody(c: Ctx): Promise<unknown> {
  const text = await c.req.text().catch(() => "");
  if (new TextEncoder().encode(text).length > LIMITS.kindRequestBytes) {
    throw new HttpError(413, "too_large", "That's too much JSON for one voting type");
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Refused below
  }
  if (typeof body !== "object" || body === null || !("manifest" in body)) {
    throw badRequest("Expected { manifest }");
  }
  return (body as { manifest: unknown }).manifest;
}

/** The checked kind, or the error the save answers with. */
function checkedForSave(check: KindCheck) {
  if (check.problems === null) return check;
  throw check.taken ? idTaken(check.problems) : invalidKind(check.problems);
}

/** A path's kind id, or 404 (no query for junk). */
function kindParam(c: Ctx): string {
  const id = c.req.param("kindId") ?? "";
  if (!CUSTOM_KIND_ID.test(id)) throw notFound("Voting type");
  return id;
}

const newKindId = (): string =>
  `custom-${Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** The caller's types and where each is enabled, as `CustomKindDto`s. */
async function myKinds(c: Ctx): Promise<{ rows: kinds.CustomKindRow[]; dto: CustomKindDto[] }> {
  const userId = c.var.user.id;
  const [rows, teams] = await Promise.all([
    kinds.kindsOf(c.env.DB, userId),
    kinds.kindTeams(c.env.DB, userId),
  ]);
  return { rows, dto: rows.map((row) => kindDto(row, rows, teams)).sort(byTitle((k) => k.title)) };
}

async function oneOfMine(c: Ctx, kindId: string): Promise<CustomKindDto> {
  const { dto } = await myKinds(c);
  const found = dto.find((k) => k.id === kindId);
  if (!found) throw notFound("Voting type");
  return found;
}

// --- My voting types ---

export const kindRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const { dto } = await myKinds(c);
    return c.json<MyKindsDto>({ kinds: dto, canCreate: dto.length < LIMITS.kindsPerPerson });
  })
  .post("/", async (c) => {
    const { DB } = c.env;
    const userId = c.var.user.id;
    const manifest = await manifestBody(c);
    const rows = await kinds.kindsOf(DB, userId);
    if (rows.length >= LIMITS.kindsPerPerson) throw personLimit();
    const id = newKindId();
    const now = Date.now();
    const { kind } = checkedForSave(checkCustomKind(manifest, id, now, savedOf(rows)));
    // The checked kind, re-serialised: never the submitted text
    const failed = await kinds.createKind(
      DB,
      {
        id,
        created_by: userId,
        manifest_id: kind.id,
        manifest: JSON.stringify(kind),
        created_at: now,
        updated_at: now,
      },
      LIMITS.kindsPerPerson,
    );
    if (failed === "kind_limit") throw personLimit();
    if (failed === "id_taken")
      throw idTaken([`"id": you already have a voting type with the id "${kind.id}"`]);
    return c.json<CustomKindDto>(await oneOfMine(c, id), 201);
  })
  .get("/available", async (c) => c.json<AvailableKindsDto>(await availableKinds(c)))
  .get("/:kindId", async (c) => c.json<CustomKindDto>(await oneOfMine(c, kindParam(c))))
  .put("/:kindId", async (c) => {
    const { DB } = c.env;
    const userId = c.var.user.id;
    const kindId = kindParam(c);
    const manifest = await manifestBody(c);
    const rows = await kinds.kindsOf(DB, userId);
    const row = rows.find((r) => r.id === kindId);
    if (!row) throw notFound("Voting type");
    const others = savedOf(rows.filter((r) => r.id !== kindId));
    const now = Math.max(Date.now(), row.updated_at + 1);
    const { kind } = checkedForSave(checkCustomKind(manifest, kindId, now, others));
    const broken = brokenBySave(kind, manifestOf(row), others);
    if (broken.length > 0) throw invalidKind(broken);
    const failed = await kinds.updateKind(DB, kindId, userId, kind.id, JSON.stringify(kind), now);
    if (failed === "missing") throw notFound("Voting type");
    if (failed === "id_taken")
      throw idTaken([`"id": you already have a voting type with the id "${kind.id}"`]);
    return c.json<CustomKindDto>(await oneOfMine(c, kindId));
  })
  .delete("/:kindId", async (c) => {
    const { DB } = c.env;
    const userId = c.var.user.id;
    const kindId = kindParam(c);
    const rows = await kinds.kindsOf(DB, userId);
    const row = rows.find((r) => r.id === kindId);
    if (!row) throw notFound("Voting type");
    const [user] = typesNaming(row.manifest_id, savedOf(rows.filter((r) => r.id !== kindId)));
    if (user) {
      throw new HttpError(
        409,
        KIND_ERROR_CODES.kindInUse,
        `${user.title} uses this as a next stage. Change that first.`,
      );
    }
    const deleted = await kinds.deleteKind(DB, kindId, userId, BUILTIN_IDS);
    if (deleted === "missing") throw notFound("Voting type");
    if (deleted === "last_kind") {
      const teams = await kinds.teamsWhereLast(DB, kindId, BUILTIN_IDS);
      throw new HttpError(
        409,
        KIND_ERROR_CODES.lastKind,
        `It's the only voting type on in ${teams.join(", ") || "a team"}. Ask an owner or admin there to turn another one on first.`,
      );
    }
    return c.body(null, 204);
  });

// --- A team's voting types (routes in teams.ts, after its membership check) ---

/** A saved type checked beside its creator's other types. */
export interface CheckedKind {
  row: kinds.CustomKindRow;
  check: KindCheck;
  /** Its creator's other types (only fetched when one of the rows has `next` rules). */
  others: kinds.CustomKindRow[];
}

const hasNext = (row: kinds.CustomKindRow): boolean => {
  const manifest = manifestOf(row);
  return typeof manifest === "object" && manifest !== null && "next" in manifest;
};

/**
 * `rows`, each checked (section 7.2) with the running code. A creator's other types are fetched
 * only when one of their rows has `next` rules.
 */
async function checkRows<R extends kinds.CustomKindRow>(
  db: D1Database,
  rows: readonly R[],
): Promise<(CheckedKind & { row: R })[]> {
  const creators = [...new Set(rows.filter(hasNext).map((row) => row.created_by))];
  const all = await kinds.kindsOfCreators(db, creators);
  return rows.map((row) => {
    const others = all.filter((k) => k.created_by === row.created_by && k.id !== row.id);
    return { row, others, check: checkRow(row, [row, ...others]) };
  });
}

/** Usable checked kinds as what a room picks, by title. */
async function roomKinds(c: Ctx, checked: readonly CheckedKind[]): Promise<TeamKindDto[]> {
  const usable = checked.filter((k) => k.check.problems === null);
  const names = await userNames(
    c.env.ACCOUNTS,
    usable.map((k) => k.row.created_by),
  );
  return usable
    .flatMap(({ row, check }) =>
      check.problems === null
        ? [
            {
              kind: check.resolved,
              rev: check.rev,
              createdBy: row.created_by,
              createdByName: names.get(row.created_by) ?? null,
            },
          ]
        : [],
    )
    .sort(byTitle((k) => k.kind.title));
}

/**
 * The saved types the caller can see in the team: those on, and for an owner or admin also the
 * added ones that are off and their own not yet added.
 */
async function visibleKinds(
  c: Ctx,
  teamId: string,
  manager: boolean,
): Promise<(CheckedKind & { enabled: boolean; added: boolean })[]> {
  const { DB } = c.env;
  const [added, own] = await Promise.all([
    kinds.teamKinds(DB, teamId),
    manager ? kinds.kindsOf(DB, c.var.user.id) : Promise.resolve([]),
  ]);
  const rows = [
    ...added
      .filter((row) => manager || row.enabled === 1)
      .map((row) => ({ ...row, on: row.enabled === 1, added: true })),
    ...own
      .filter((row) => !added.some((a) => a.id === row.id))
      .map((row) => ({ ...row, on: false, added: false })),
  ];
  return (await checkRows(DB, rows)).map((k) => ({ ...k, enabled: k.row.on, added: k.row.added }));
}

/**
 * `TeamDetailDto.kinds`: the built-in types (on unless turned off), then the saved types the
 * caller can see (`visibleKinds`), by title.
 */
export async function teamKindSummaries(
  c: Ctx,
  teamId: string,
  manager: boolean,
): Promise<TeamKindSummaryDto[]> {
  const [settings, custom] = await Promise.all([
    kinds.teamSettings(c.env.DB, teamId),
    visibleKinds(c, teamId, manager),
  ]);
  const names = await userNames(
    c.env.ACCOUNTS,
    custom.map((k) => k.row.created_by),
  );
  const builtIn: TeamKindSummaryDto[] = BUILTIN_KINDS.map(({ id, title }) => ({
    id,
    title,
    builtIn: true,
    enabled: !settings.some((s) => s.kind_id === id && s.enabled === 0),
    added: true,
    createdBy: null,
    createdByName: null,
    usable: true,
  }));
  const saved: TeamKindSummaryDto[] = custom
    .map(({ row, check, enabled, added }) => ({
      id: row.id,
      title: titleOf(row),
      builtIn: false,
      enabled,
      added,
      createdBy: row.created_by,
      createdByName: names.get(row.created_by) ?? null,
      usable: check.problems === null,
    }))
    .sort(byTitle((k) => k.title));
  return [...builtIn, ...saved];
}

/** GET /teams/:id/kinds: the built-in ids turned off, and the saved types on, resolved. */
export async function listTeamKinds(c: Ctx, teamId: string): Promise<TeamKindsDto> {
  const [settings, added] = await Promise.all([
    kinds.teamSettings(c.env.DB, teamId),
    kinds.teamKinds(c.env.DB, teamId),
  ]);
  const on = added.filter((row) => row.enabled === 1);
  return {
    off: BUILTIN_KINDS.filter(({ id }) =>
      settings.some((s) => s.kind_id === id && s.enabled === 0),
    ).map(({ id }) => id),
    kinds: await roomKinds(c, await checkRows(c.env.DB, on)),
  };
}

/**
 * GET /kinds/available: for a signed-in person's quick rooms, their own usable types and those
 * on in any team they are in, each once.
 */
async function availableKinds(c: Ctx): Promise<AvailableKindsDto> {
  const { DB } = c.env;
  const [own, teams] = await Promise.all([
    kinds.kindsOf(DB, c.var.user.id),
    kinds.kindsOnForMember(DB, c.var.user.id),
  ]);
  const rows = [...own, ...teams.filter((row) => !own.some((o) => o.id === row.id))];
  return { kinds: await roomKinds(c, await checkRows(DB, rows)) };
}

/** GET /teams/:id/kinds/:kindId: the saved JSON of a type the caller sees, and its stages'. */
export async function viewTeamKind(
  c: Ctx,
  teamId: string,
  manager: boolean,
): Promise<TeamKindViewDto> {
  const kindId = kindParam(c);
  const entry = (await visibleKinds(c, teamId, manager)).find((k) => k.row.id === kindId);
  if (!entry) throw notFound("Voting type");
  const { row, others } = entry;
  // The stages its `next` rules lead to, by manifest id, each once
  const stages: kinds.CustomKindRow[] = [];
  const queue = [manifestOf(row)];
  for (let manifest = queue.shift(); manifest !== undefined; manifest = queue.shift()) {
    const next = (manifest as { next?: unknown } | null)?.next;
    for (const rule of Array.isArray(next) ? next : []) {
      const ref = (rule as { kind?: unknown } | null)?.kind;
      const stage = others.find((k) => k.manifest_id === ref);
      if (stage && !stages.includes(stage)) {
        stages.push(stage);
        queue.push(manifestOf(stage));
      }
    }
  }
  const names = await userNames(c.env.ACCOUNTS, [row.created_by]);
  return {
    id: row.id,
    manifest: manifestOf(row),
    stages: stages.map(manifestOf),
    createdBy: row.created_by,
    createdByName: names.get(row.created_by) ?? null,
    updatedAt: row.updated_at,
  };
}

const MANAGERS_ONLY = "Only the team's owner or an admin can turn voting types on or off";

/** A team path's kind id: a built-in one, or a saved type's (`custom-…`); else 404. */
function teamKindParam(c: Ctx): { id: string; custom: boolean } {
  const id = c.req.param("kindId") ?? "";
  if (CUSTOM_KIND_ID.test(id)) return { id, custom: true };
  if (BUILTIN_KINDS.some((k) => k.id === id)) return { id, custom: false };
  throw notFound("Voting type");
}

/**
 * PUT (on) and DELETE (off) /teams/:id/kinds/:kindId: an owner or admin of the team. A saved
 * type is first added by its creator; it must pass the check to go on. Idempotent.
 */
export async function setTeamKind(
  c: Ctx,
  team: { id: string; name: string },
  manager: boolean,
  enabled: boolean,
): Promise<void> {
  const { DB } = c.env;
  const { id: kindId, custom } = teamKindParam(c);
  if (!manager) throw forbidden(MANAGERS_ONLY);
  if (enabled && custom) {
    // The running code's check, beside its creator's other types
    const visible = await visibleKinds(c, team.id, true);
    const entry = visible.find((k) => k.row.id === kindId);
    if (!entry) throw notFound("Voting type");
    if (entry.check.problems) throw invalidKind(entry.check.problems, 409);
  }
  const failed = await kinds.setTeamKind(DB, {
    teamId: team.id,
    kindId,
    userId: c.var.user.id,
    enabled,
    custom,
    now: Date.now(),
    limit: LIMITS.kindsPerTeam,
    builtins: BUILTIN_IDS,
  });
  if (failed === "missing") throw notFound("Voting type");
  if (failed === "forbidden") throw forbidden(MANAGERS_ONLY);
  if (failed === "kind_limit") {
    throw new HttpError(
      409,
      KIND_ERROR_CODES.kindLimit,
      `${team.name} already has ${LIMITS.kindsPerTeam} voting types of its own on. Turn one off first.`,
    );
  }
  if (failed === "last_kind") {
    throw new HttpError(
      409,
      KIND_ERROR_CODES.lastKind,
      "A team needs at least one voting type on. Turn another one on first.",
    );
  }
}
