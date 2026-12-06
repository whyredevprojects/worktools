/**
 * Saved voting types (`custom_kinds`) and each team's choices of voting types
 * (`team_kind_settings`), as plain D1 statements (migration 0005; section 11 of
 * docs/planning-poker/custom-kinds-ux.md). As in store.ts, every rule about who may write lives
 * in the statement itself, so a concurrent role change can't slip between a check and a write.
 */

import { IS_MANAGER } from "./store";

export interface CustomKindRow {
  /** `custom-` + 20 hex: also the kind's id in rooms. */
  id: string;
  created_by: string;
  /** The `id` inside the JSON. */
  manifest_id: string;
  /** The checked manifest, re-serialised (JSON text). */
  manifest: string;
  created_at: number;
  updated_at: number;
}

/** A saved type with its row in a team's settings. */
export interface TeamKindRow extends CustomKindRow {
  /** 1 on, 0 turned off after its creator added it. */
  enabled: number;
}

/** One row of `team_kind_settings`. */
export interface KindSettingRow {
  kind_id: string;
  enabled: number;
  added_by: string | null;
}

const KIND_COLUMNS = "k.id, k.created_by, k.manifest_id, k.manifest, k.created_at, k.updated_at";

/** The caller (`?3`) is owner or admin of the team (`?1`): a manager. */
const MANAGER_OF = `EXISTS (SELECT 1 FROM team_members
  WHERE team_id = ?1 AND user_id = ?3 AND ${IS_MANAGER})`;

/** Every voting type `userId` saved. */
export async function kindsOf(db: D1Database, userId: string): Promise<CustomKindRow[]> {
  const { results } = await db
    .prepare(`SELECT ${KIND_COLUMNS} FROM custom_kinds k WHERE k.created_by = ?`)
    .bind(userId)
    .all<CustomKindRow>();
  return results;
}

/** Thrown by D1 for a second (created_by, manifest_id). */
const isUniqueClash = (err: unknown): boolean =>
  err instanceof Error && /UNIQUE constraint failed/i.test(err.message);

/**
 * Inserts `row`, in one conditional statement: only while its creator has fewer than `limit`
 * types. Null when saved, else why not.
 */
export async function createKind(
  db: D1Database,
  row: CustomKindRow,
  limit: number,
): Promise<"kind_limit" | "id_taken" | null> {
  try {
    const res = await db
      .prepare(
        `INSERT INTO custom_kinds (id, created_by, manifest_id, manifest, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?5
         WHERE (SELECT COUNT(*) FROM custom_kinds WHERE created_by = ?2) < ?6`,
      )
      .bind(row.id, row.created_by, row.manifest_id, row.manifest, row.created_at, limit)
      .run();
    if (res.meta.changes > 0) return null;
  } catch (err) {
    if (isUniqueClash(err)) return "id_taken";
    throw err;
  }
  return "kind_limit";
}

/**
 * Replaces the manifest of kind `kindId` while `userId` created it. Null when saved, `missing`
 * (not theirs, or gone), or `id_taken`.
 */
export async function updateKind(
  db: D1Database,
  kindId: string,
  userId: string,
  manifestId: string,
  manifest: string,
  now: number,
): Promise<"missing" | "id_taken" | null> {
  try {
    const res = await db
      .prepare(
        `UPDATE custom_kinds SET manifest_id = ?3, manifest = ?4, updated_at = ?5
         WHERE id = ?1 AND created_by = ?2`,
      )
      .bind(kindId, userId, manifestId, manifest, now)
      .run();
    return res.meta.changes > 0 ? null : "missing";
  } catch (err) {
    if (isUniqueClash(err)) return "id_taken";
    throw err;
  }
}

/**
 * How many voting types other than `kind` are on in `team` (SQL expressions): the built-in
 * voting types (`?B`, a JSON array of ids) without an `enabled = 0`
 * row, plus the saved types with an `enabled = 1` row whose type still exists.
 */
const othersOn = (team: string, kind: string, builtins: string) => `(
  (SELECT COUNT(*) FROM json_each(${builtins}) b WHERE b.value <> ${kind}
     AND NOT EXISTS (SELECT 1 FROM team_kind_settings o
                     WHERE o.team_id = ${team} AND o.kind_id = b.value AND o.enabled = 0))
  + (SELECT COUNT(*) FROM team_kind_settings o JOIN custom_kinds ok ON ok.id = o.kind_id
     WHERE o.team_id = ${team} AND o.enabled = 1 AND o.kind_id <> ${kind}))`;

/**
 * Deletes kind `kindId` while `userId` created it and it isn't the last voting type on in any
 * team; its settings rows go in the same batch. `missing` when it isn't theirs (or is gone).
 */
export async function deleteKind(
  db: D1Database,
  kindId: string,
  userId: string,
  builtins: readonly string[],
): Promise<"deleted" | "missing" | "last_kind"> {
  const [del] = await db.batch([
    db
      .prepare(
        `DELETE FROM custom_kinds WHERE id = ?1 AND created_by = ?2
           AND NOT EXISTS (SELECT 1 FROM team_kind_settings s
                           WHERE s.kind_id = ?1 AND s.enabled = 1
                             AND ${othersOn("s.team_id", "?1", "?3")} = 0)`,
      )
      .bind(kindId, userId, JSON.stringify(builtins)),
    db
      .prepare(
        `DELETE FROM team_kind_settings WHERE kind_id = ?1
           AND NOT EXISTS (SELECT 1 FROM custom_kinds WHERE id = ?1)`,
      )
      .bind(kindId),
  ]);
  if ((del?.meta.changes ?? 0) > 0) return "deleted";
  const mine = await db
    .prepare("SELECT 1 AS yes FROM custom_kinds WHERE id = ? AND created_by = ?")
    .bind(kindId, userId)
    .first<{ yes: number }>();
  return mine ? "last_kind" : "missing";
}

/** The teams the kind is the last voting type on in (for `last_kind`'s message). */
export async function teamsWhereLast(
  db: D1Database,
  kindId: string,
  builtins: readonly string[],
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT t.name FROM team_kind_settings s JOIN teams t ON t.id = s.team_id
       WHERE s.kind_id = ?1 AND s.enabled = 1 AND ${othersOn("s.team_id", "?1", "?2")} = 0
       ORDER BY t.name COLLATE NOCASE`,
    )
    .bind(kindId, JSON.stringify(builtins))
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

/** For each of `userId`'s types, the teams it is on in that they are in. */
export async function kindTeams(
  db: D1Database,
  userId: string,
): Promise<{ kind_id: string; team_id: string; team_name: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT s.kind_id, t.id AS team_id, t.name AS team_name
       FROM team_kind_settings s
       JOIN custom_kinds k ON k.id = s.kind_id
       JOIN teams t ON t.id = s.team_id
       JOIN team_members cm ON cm.team_id = s.team_id AND cm.user_id = k.created_by
       WHERE k.created_by = ? AND s.enabled = 1
       ORDER BY t.name COLLATE NOCASE, t.id`,
    )
    .bind(userId)
    .all<{ kind_id: string; team_id: string; team_name: string }>();
  return results;
}

/** Every row of the team's settings: built-ins turned off, saved types added. */
export async function teamSettings(db: D1Database, teamId: string): Promise<KindSettingRow[]> {
  const { results } = await db
    .prepare("SELECT kind_id, enabled, added_by FROM team_kind_settings WHERE team_id = ?")
    .bind(teamId)
    .all<KindSettingRow>();
  return results;
}

/**
 * The saved types added to the team (on or off), with their rows. Their creators need not be in
 * the team any more: a type stays on when its creator leaves.
 */
export async function teamKinds(db: D1Database, teamId: string): Promise<TeamKindRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${KIND_COLUMNS}, s.enabled FROM team_kind_settings s
       JOIN custom_kinds k ON k.id = s.kind_id
       WHERE s.team_id = ?`,
    )
    .bind(teamId)
    .all<TeamKindRow>();
  return results;
}

/** The saved types on in any team `userId` is in (for quick rooms). */
export async function kindsOnForMember(db: D1Database, userId: string): Promise<CustomKindRow[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT ${KIND_COLUMNS} FROM team_kind_settings s
       JOIN team_members m ON m.team_id = s.team_id AND m.user_id = ?
       JOIN custom_kinds k ON k.id = s.kind_id
       WHERE s.enabled = 1`,
    )
    .bind(userId)
    .all<CustomKindRow>();
  return results;
}

/** Every type the given people saved (the stages a team's types may name). */
export async function kindsOfCreators(
  db: D1Database,
  userIds: readonly string[],
): Promise<CustomKindRow[]> {
  if (userIds.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT ${KIND_COLUMNS} FROM custom_kinds k
       WHERE k.created_by IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(userIds))
    .all<CustomKindRow>();
  return results;
}

export type SetKindFailure = "forbidden" | "missing" | "kind_limit" | "last_kind";

export interface SetKindRequest {
  teamId: string;
  kindId: string;
  userId: string;
  enabled: boolean;
  /** A saved type (`custom-…`); else a built-in id. */
  custom: boolean;
  now: number;
  /** LIMITS.kindsPerTeam: saved types on at once. */
  limit: number;
  /** BUILTIN_IDS. */
  builtins: readonly string[];
}

/**
 * Turns a voting type on or off in the team, in one conditional statement, while the caller is
 * owner or admin of the team. Idempotent. Null when it is as asked now, else why not:
 * - a saved type's first turn-on in a team is its creator's (the row records `added_by`); once
 *   added, any owner or admin turns it off and on, and the row stays;
 * - at most `limit` saved types are on;
 * - turning off never leaves the team without a voting type.
 */
export async function setTeamKind(
  db: D1Database,
  req: SetKindRequest,
): Promise<SetKindFailure | null> {
  const { teamId, kindId, userId, now } = req;
  const builtins = JSON.stringify(req.builtins);
  const guard = `${othersOn("?1", "?2", "?5")} >= 1`;
  let statement: D1PreparedStatement;
  if (req.enabled && req.custom) {
    statement = db
      .prepare(
        `INSERT INTO team_kind_settings (team_id, kind_id, enabled, added_by, changed_by, changed_at)
         SELECT ?1, k.id, 1, ?3, ?3, ?4 FROM custom_kinds k
         WHERE k.id = ?2 AND ${MANAGER_OF}
           AND (k.created_by = ?3
                OR EXISTS (SELECT 1 FROM team_kind_settings WHERE team_id = ?1 AND kind_id = ?2))
           AND (SELECT COUNT(*) FROM team_kind_settings
                WHERE team_id = ?1 AND enabled = 1 AND kind_id <> ?2
                  AND kind_id IN (SELECT id FROM custom_kinds)) < ?5
         ON CONFLICT (team_id, kind_id) DO UPDATE
           SET enabled = 1, changed_by = excluded.changed_by, changed_at = excluded.changed_at`,
      )
      .bind(teamId, kindId, userId, now, req.limit);
  } else if (req.enabled) {
    statement = db
      .prepare(
        `INSERT INTO team_kind_settings (team_id, kind_id, enabled, changed_by, changed_at)
         SELECT ?1, ?2, 1, ?3, ?4 WHERE ${MANAGER_OF}
         ON CONFLICT (team_id, kind_id) DO UPDATE
           SET enabled = 1, changed_by = excluded.changed_by, changed_at = excluded.changed_at`,
      )
      .bind(teamId, kindId, userId, now);
  } else if (req.custom) {
    // Only an added type has a row to turn off; the row (and its added_by) stays
    statement = db
      .prepare(
        `UPDATE team_kind_settings SET enabled = 0, changed_by = ?3, changed_at = ?4
         WHERE team_id = ?1 AND kind_id = ?2 AND enabled = 1 AND ${MANAGER_OF} AND ${guard}`,
      )
      .bind(teamId, kindId, userId, now, builtins);
  } else {
    statement = db
      .prepare(
        `INSERT INTO team_kind_settings (team_id, kind_id, enabled, changed_by, changed_at)
         SELECT ?1, ?2, 0, ?3, ?4 WHERE ${MANAGER_OF} AND ${guard}
         ON CONFLICT (team_id, kind_id) DO UPDATE
           SET enabled = 0, changed_by = excluded.changed_by, changed_at = excluded.changed_at`,
      )
      .bind(teamId, kindId, userId, now, builtins);
  }
  if ((await statement.run()).meta.changes > 0) return null;

  // Nothing changed: say why, from what is there now
  const row = await db
    .prepare(
      `SELECT ${MANAGER_OF} AS manager,
         (SELECT enabled FROM team_kind_settings WHERE team_id = ?1 AND kind_id = ?2) AS enabled,
         (SELECT created_by FROM custom_kinds WHERE id = ?2) AS creator`,
    )
    .bind(teamId, kindId, userId)
    .first<{ manager: number; enabled: number | null; creator: string | null }>();
  if (row?.manager !== 1) return "forbidden";
  if (req.custom) {
    if (row.creator === null) return "missing";
    if (row.enabled === null) {
      // Never added here: nothing to turn off; only its creator may add it
      if (!req.enabled) return null;
      return row.creator === userId ? "kind_limit" : "missing";
    }
    if (row.enabled === (req.enabled ? 1 : 0)) return null;
    return req.enabled ? "kind_limit" : "last_kind";
  }
  const on = row.enabled !== 0;
  if (on === req.enabled) return null;
  return "last_kind";
}
