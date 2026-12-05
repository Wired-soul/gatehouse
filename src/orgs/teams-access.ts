import type { PoolClient } from "pg";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import type { Membership } from "./access.js";

export type TeamRole = "lead" | "member";

/** Teams the user belongs to in this org (any role). */
export async function userTeamIds(
  db: Db | PoolClient,
  orgId: string,
  userId: string,
): Promise<string[]> {
  const result = await db.query<{ team_id: string }>(
    `SELECT tm.team_id
     FROM team_members tm
     JOIN teams t ON t.id = tm.team_id
     WHERE t.org_id = $1 AND tm.user_id = $2`,
    [orgId, userId],
  );
  return result.rows.map((r) => r.team_id);
}

/** True when the user has unrestricted event access in the org. */
export async function hasUnrestrictedEventAccess(
  membership: Membership,
  db: Db | PoolClient,
): Promise<boolean> {
  if (membership.role === "owner") return true;
  const teams = await userTeamIds(db, membership.orgId, membership.userId);
  return teams.length === 0;
}

/**
 * SQL predicate (alias `e` for events) for events the user may see.
 * Owner / staff-in-no-team: always true.
 * Staff-in-teams: e.team_id IS NULL OR e.team_id in subtree of user's teams.
 * `paramOffset` is the next `$N` index to use (1-based).
 */
export async function visibleEventsSql(
  db: Db | PoolClient,
  membership: Membership,
  eventAlias = "e",
  paramOffset = 1,
): Promise<{ sql: string; params: unknown[]; nextParam: number }> {
  if (await hasUnrestrictedEventAccess(membership, db)) {
    return { sql: "TRUE", params: [], nextParam: paramOffset };
  }
  const teams = await userTeamIds(db, membership.orgId, membership.userId);
  const p = paramOffset;
  // Covered = null team OR team in subtree of any membership team.
  return {
    sql: `(
      ${eventAlias}.team_id IS NULL
      OR ${eventAlias}.team_id IN (
        WITH RECURSIVE sub AS (
          SELECT id FROM teams WHERE id = ANY($${p}::text[])
          UNION ALL
          SELECT t.id FROM teams t JOIN sub ON t.parent_team_id = sub.id
        )
        SELECT id FROM sub
      )
    )`,
    params: [teams],
    nextParam: paramOffset + 1,
  };
}

export async function canSeeEvent(
  db: Db | PoolClient,
  membership: Membership,
  eventTeamId: string | null,
): Promise<boolean> {
  if (await hasUnrestrictedEventAccess(membership, db)) return true;
  if (eventTeamId === null) return true;
  const teams = await userTeamIds(db, membership.orgId, membership.userId);
  if (teams.length === 0) return true;
  const result = await db.query<{ ok: boolean }>(
    `WITH RECURSIVE sub AS (
       SELECT id FROM teams WHERE id = ANY($1::text[])
       UNION ALL
       SELECT t.id FROM teams t JOIN sub ON t.parent_team_id = sub.id
     )
     SELECT EXISTS(SELECT 1 FROM sub WHERE id = $2) AS ok`,
    [teams, eventTeamId],
  );
  return result.rows[0]?.ok === true;
}

/** Lead of event iff event has a team in subtree of a team where user is lead. */
export async function leadsEvent(
  db: Db | PoolClient,
  orgId: string,
  userId: string,
  eventTeamId: string | null,
): Promise<boolean> {
  if (eventTeamId === null) return false;
  const result = await db.query<{ ok: boolean }>(
    `WITH RECURSIVE sub AS (
       SELECT t.id
       FROM teams t
       JOIN team_members tm ON tm.team_id = t.id
       WHERE t.org_id = $1 AND tm.user_id = $2 AND tm.role = 'lead'
       UNION ALL
       SELECT c.id FROM teams c JOIN sub ON c.parent_team_id = sub.id
     )
     SELECT EXISTS(SELECT 1 FROM sub WHERE id = $3) AS ok`,
    [orgId, userId, eventTeamId],
  );
  return result.rows[0]?.ok === true;
}

/** True if user is lead of this team or any ancestor. */
export async function leadsTeamOrAncestor(
  db: Db | PoolClient,
  teamId: string,
  userId: string,
): Promise<boolean> {
  const result = await db.query<{ ok: boolean }>(
    `WITH RECURSIVE chain AS (
       SELECT id, parent_team_id FROM teams WHERE id = $1
       UNION ALL
       SELECT t.id, t.parent_team_id FROM teams t
       JOIN chain ON t.id = chain.parent_team_id
     )
     SELECT EXISTS(
       SELECT 1 FROM chain c
       JOIN team_members tm ON tm.team_id = c.id
       WHERE tm.user_id = $2 AND tm.role = 'lead'
     ) AS ok`,
    [teamId, userId],
  );
  return result.rows[0]?.ok === true;
}

export async function teamInSubtree(
  db: Db | PoolClient,
  rootTeamIds: string[],
  candidateTeamId: string,
): Promise<boolean> {
  if (rootTeamIds.length === 0) return false;
  const result = await db.query<{ ok: boolean }>(
    `WITH RECURSIVE sub AS (
       SELECT id FROM teams WHERE id = ANY($1::text[])
       UNION ALL
       SELECT t.id FROM teams t JOIN sub ON t.parent_team_id = sub.id
     )
     SELECT EXISTS(SELECT 1 FROM sub WHERE id = $2) AS ok`,
    [rootTeamIds, candidateTeamId],
  );
  return result.rows[0]?.ok === true;
}

export async function leadTeamIds(
  db: Db | PoolClient,
  orgId: string,
  userId: string,
): Promise<string[]> {
  const result = await db.query<{ team_id: string }>(
    `SELECT tm.team_id
     FROM team_members tm
     JOIN teams t ON t.id = tm.team_id
     WHERE t.org_id = $1 AND tm.user_id = $2 AND tm.role = 'lead'`,
    [orgId, userId],
  );
  return result.rows.map((r) => r.team_id);
}

export async function requireVisibleEvent(
  db: Db | PoolClient,
  membership: Membership,
  eventTeamId: string | null,
): Promise<void> {
  if (!(await canSeeEvent(db, membership, eventTeamId))) {
    throw new AppError(404, "not_found", "Resource not found");
  }
}

/** Teams the user covers for assigning events (create). */
export async function coversTeam(
  db: Db | PoolClient,
  membership: Membership,
  teamId: string | null,
): Promise<boolean> {
  if (await hasUnrestrictedEventAccess(membership, db)) return true;
  if (teamId === null) return true;
  return canSeeEvent(db, membership, teamId);
}
