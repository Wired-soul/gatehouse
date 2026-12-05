import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { userFromBearer } from "../auth/session.js";
import { AppError } from "../errors.js";
import { newId } from "../ids.js";
import { requireMembership, requireOwner } from "../orgs/access.js";
import {
  leadTeamIds,
  leadsTeamOrAncestor,
  teamInSubtree,
  userTeamIds,
} from "../orgs/teams-access.js";
import {
  cursorTsSql,
  encodeCursor,
  parsePagination,
} from "../pagination.js";
import {
  rejectUnknownFields,
  requireObject,
  requireString,
} from "../validate.js";

type TeamRow = {
  id: string;
  org_id: string;
  parent_team_id: string | null;
  name: string;
  depth: number;
  created_at: Date | string;
};

function serializeTeam(row: TeamRow) {
  return {
    id: row.id,
    name: row.name,
    parent_team_id: row.parent_team_id,
  };
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}

async function loadTeam(
  db: FastifyInstance["db"] | PoolClient,
  orgId: string,
  teamId: string,
): Promise<TeamRow | null> {
  const result = await db.query<TeamRow>(
    `SELECT id, org_id, parent_team_id, name, depth, created_at
     FROM teams WHERE id = $1 AND org_id = $2`,
    [teamId, orgId],
  );
  return result.rows[0] ?? null;
}

async function assertCanManageTeam(
  db: FastifyInstance["db"] | PoolClient,
  orgId: string,
  teamId: string,
  userId: string,
  role: "owner" | "staff",
): Promise<void> {
  if (role === "owner") return;
  if (!(await leadsTeamOrAncestor(db, teamId, userId))) {
    throw new AppError(403, "forbidden", "Forbidden");
  }
}

export async function registerTeamRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/orgs/:orgId/teams", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    const membership = await requireMembership(app.db, orgId, user.id);

    const body = requireObject(req.body);
    rejectUnknownFields(body, ["name", "parent_team_id"]);
    const name = requireString(body, "name", { min: 1, max: 200 });
    let parentTeamId: string | null = null;
    if ("parent_team_id" in body && body.parent_team_id !== null) {
      parentTeamId = requireString(body, "parent_team_id", { min: 1, max: 128 });
    }

    if (parentTeamId === null) {
      if (membership.role !== "owner") {
        throw new AppError(403, "forbidden", "Forbidden");
      }
    } else {
      const parent = await loadTeam(app.db, orgId, parentTeamId);
      if (!parent) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      await assertCanManageTeam(
        app.db,
        orgId,
        parentTeamId,
        user.id,
        membership.role,
      );
      if (parent.depth >= 5) {
        throw new AppError(400, "team_too_deep", "Team nesting exceeds 5 levels");
      }
    }

    const depth = parentTeamId === null ? 1 : (
      await loadTeam(app.db, orgId, parentTeamId!)
    )!.depth + 1;
    if (depth > 5) {
      throw new AppError(400, "team_too_deep", "Team nesting exceeds 5 levels");
    }

    const id = newId();
    await app.db.query(
      `INSERT INTO teams (id, org_id, parent_team_id, name, depth)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, orgId, parentTeamId, name, depth],
    );
    const row = await loadTeam(app.db, orgId, id);
    return reply.status(201).send({ team: serializeTeam(row!) });
  });

  app.get("/api/orgs/:orgId/teams", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    await requireMembership(app.db, orgId, user.id);

    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [orgId];
    let where = "org_id = $1";
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (created_at, id) > ($2::timestamptz, $3)`;
    }
    params.push(limit + 1);
    const result = await app.db.query<TeamRow & { cursor_ts: string }>(
      `SELECT id, org_id, parent_team_id, name, depth, created_at,
              ${cursorTsSql("created_at")} AS cursor_ts
       FROM teams WHERE ${where}
       ORDER BY created_at ASC, id ASC
       LIMIT $${params.length}`,
      params,
    );
    const page = result.rows.slice(0, limit);
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts,
            id: page[page.length - 1].id,
          })
        : null;
    return reply.status(200).send({
      items: page.map(serializeTeam),
      next_cursor: next,
    });
  });

  app.patch("/api/orgs/:orgId/teams/:teamId", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, teamId } = req.params as { orgId: string; teamId: string };
    await requireOwner(app.db, orgId, user.id);

    const body = requireObject(req.body);
    rejectUnknownFields(body, ["name", "parent_team_id"]);

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<TeamRow>(
        `SELECT id, org_id, parent_team_id, name, depth, created_at
         FROM teams WHERE id = $1 AND org_id = $2 FOR UPDATE`,
        [teamId, orgId],
      );
      const team = locked.rows[0];
      if (!team) {
        throw new AppError(404, "not_found", "Resource not found");
      }

      let name = team.name;
      let parentTeamId = team.parent_team_id;
      if ("name" in body) {
        name = requireString(body, "name", { min: 1, max: 200 });
      }
      if ("parent_team_id" in body) {
        if (body.parent_team_id === null) {
          parentTeamId = null;
        } else {
          parentTeamId = requireString(body, "parent_team_id", {
            min: 1,
            max: 128,
          });
        }
      }

      if (parentTeamId === teamId) {
        throw new AppError(400, "team_cycle", "Team cannot be its own parent");
      }

      if (parentTeamId !== null) {
        const parent = await loadTeam(client, orgId, parentTeamId);
        if (!parent) {
          throw new AppError(404, "not_found", "Resource not found");
        }
        // Cycle: parent is self or descendant.
        const cycle = await client.query<{ ok: boolean }>(
          `WITH RECURSIVE sub AS (
             SELECT id FROM teams WHERE id = $1
             UNION ALL
             SELECT t.id FROM teams t JOIN sub ON t.parent_team_id = sub.id
           )
           SELECT EXISTS(SELECT 1 FROM sub WHERE id = $2) AS ok`,
          [teamId, parentTeamId],
        );
        if (cycle.rows[0]?.ok) {
          throw new AppError(400, "team_cycle", "Team cannot parent under a descendant");
        }
      }

      const newDepth = parentTeamId === null ? 1 : (
        await loadTeam(client, orgId, parentTeamId!)
      )!.depth + 1;

      // Lock subtree and recompute depths; deepest must stay ≤ 5.
      await client.query(
        `WITH RECURSIVE sub AS (
           SELECT id FROM teams WHERE id = $1
           UNION ALL
           SELECT t.id FROM teams t JOIN sub ON t.parent_team_id = sub.id
         )
         SELECT id FROM teams WHERE id IN (SELECT id FROM sub) FOR UPDATE`,
        [teamId],
      );

      const oldDepth = team.depth;
      const delta = newDepth - oldDepth;

      await client.query(
        `UPDATE teams SET name = $1, parent_team_id = $2, depth = $3
         WHERE id = $4`,
        [name, parentTeamId, newDepth, teamId],
      );

      if (delta !== 0) {
        await client.query(
          `WITH RECURSIVE sub AS (
             SELECT id, depth FROM teams WHERE parent_team_id = $1
             UNION ALL
             SELECT t.id, t.depth FROM teams t JOIN sub ON t.parent_team_id = sub.id
           )
           UPDATE teams SET depth = depth + $2
           WHERE id IN (SELECT id FROM sub)`,
          [teamId, delta],
        );
      }

      const deepest = await client.query<{ max: number | null }>(
        `WITH RECURSIVE sub AS (
           SELECT id, depth FROM teams WHERE id = $1
           UNION ALL
           SELECT t.id, t.depth FROM teams t JOIN sub ON t.parent_team_id = sub.id
         )
         SELECT MAX(depth)::int AS max FROM sub`,
        [teamId],
      );
      if ((deepest.rows[0]?.max ?? 0) > 5) {
        throw new AppError(400, "team_too_deep", "Team nesting exceeds 5 levels");
      }

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    const updated = await loadTeam(app.db, orgId, teamId);
    return reply.status(200).send({ team: serializeTeam(updated!) });
  });

  app.delete("/api/orgs/:orgId/teams/:teamId", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, teamId } = req.params as { orgId: string; teamId: string };
    await requireOwner(app.db, orgId, user.id);

    const team = await loadTeam(app.db, orgId, teamId);
    if (!team) {
      throw new AppError(404, "not_found", "Resource not found");
    }

    const children = await app.db.query(
      `SELECT 1 FROM teams WHERE parent_team_id = $1 LIMIT 1`,
      [teamId],
    );
    const events = await app.db.query(
      `SELECT 1 FROM events WHERE team_id = $1 LIMIT 1`,
      [teamId],
    );
    if ((children.rowCount ?? 0) > 0 || (events.rowCount ?? 0) > 0) {
      throw new AppError(409, "team_not_empty", "Team still has children or events");
    }

    await app.db.query(`DELETE FROM teams WHERE id = $1`, [teamId]);
    return reply.status(204).send();
  });

  app.get("/api/orgs/:orgId/teams/:teamId/members", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, teamId } = req.params as { orgId: string; teamId: string };
    await requireMembership(app.db, orgId, user.id);
    const team = await loadTeam(app.db, orgId, teamId);
    if (!team) {
      throw new AppError(404, "not_found", "Resource not found");
    }

    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [teamId];
    let where = "tm.team_id = $1";
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (tm.created_at, tm.user_id) > ($2::timestamptz, $3)`;
    }
    params.push(limit + 1);
    const result = await app.db.query<{
      user_id: string;
      email: string;
      name: string;
      role: "lead" | "member";
      created_at: Date | string;
      cursor_ts: string;
    }>(
      `SELECT tm.user_id, u.email::text AS email, u.name, tm.role, tm.created_at,
              ${cursorTsSql("tm.created_at")} AS cursor_ts
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE ${where}
       ORDER BY tm.created_at ASC, tm.user_id ASC
       LIMIT $${params.length}`,
      params,
    );
    const page = result.rows.slice(0, limit);
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts,
            id: page[page.length - 1].user_id,
          })
        : null;
    return reply.status(200).send({
      items: page.map((r) => ({
        user: { id: r.user_id, email: r.email, name: r.name },
        role: r.role,
      })),
      next_cursor: next,
    });
  });

  app.post("/api/orgs/:orgId/teams/:teamId/members", async (req, reply) => {
    const actor = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, teamId } = req.params as { orgId: string; teamId: string };
    const membership = await requireMembership(app.db, orgId, actor.id);

    const team = await loadTeam(app.db, orgId, teamId);
    if (!team) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    await assertCanManageTeam(
      app.db,
      orgId,
      teamId,
      actor.id,
      membership.role,
    );

    const body = requireObject(req.body);
    rejectUnknownFields(body, ["user_id", "role"]);
    const targetUserId = requireString(body, "user_id", { min: 1, max: 128 });
    const role = requireString(body, "role", { min: 1, max: 20 });
    if (role !== "lead" && role !== "member") {
      throw new AppError(400, "validation_error", "role must be lead or member");
    }

    const orgMember = await app.db.query(
      `SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2`,
      [orgId, targetUserId],
    );
    if ((orgMember.rowCount ?? 0) === 0) {
      throw new AppError(404, "not_found", "Resource not found");
    }

    const existingTeams = await userTeamIds(app.db, orgId, targetUserId);
    if (membership.role !== "owner") {
      // Lead: target must already be in this subtree; cannot be first team.
      if (existingTeams.length === 0) {
        throw new AppError(403, "forbidden", "Forbidden");
      }
      const leadRoots = await leadTeamIds(app.db, orgId, actor.id);
      const inSubtree = await Promise.all(
        existingTeams.map((tid) => teamInSubtree(app.db, leadRoots, tid)),
      );
      if (!inSubtree.some(Boolean)) {
        throw new AppError(403, "forbidden", "Forbidden");
      }
      if (!(await teamInSubtree(app.db, leadRoots, teamId))) {
        throw new AppError(403, "forbidden", "Forbidden");
      }
    }

    const targetUser = await app.db.query<{
      id: string;
      email: string;
      name: string;
    }>(`SELECT id, email::text AS email, name FROM users WHERE id = $1`, [
      targetUserId,
    ]);
    if (!targetUser.rows[0]) {
      throw new AppError(404, "not_found", "Resource not found");
    }

    try {
      await app.db.query(
        `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`,
        [teamId, targetUserId, role],
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(409, "already_member", "User is already a member");
      }
      throw err;
    }

    return reply.status(201).send({
      team_id: teamId,
      user: {
        id: targetUser.rows[0].id,
        email: targetUser.rows[0].email,
        name: targetUser.rows[0].name,
      },
      role,
    });
  });

  app.delete(
    "/api/orgs/:orgId/teams/:teamId/members/:userId",
    async (req, reply) => {
      const actor = await userFromBearer(app.db, req.headers.authorization);
      const { orgId, teamId, userId } = req.params as {
        orgId: string;
        teamId: string;
        userId: string;
      };
      const membership = await requireMembership(app.db, orgId, actor.id);
      const team = await loadTeam(app.db, orgId, teamId);
      if (!team) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      await assertCanManageTeam(
        app.db,
        orgId,
        teamId,
        actor.id,
        membership.role,
      );

      const existing = await app.db.query(
        `SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`,
        [teamId, userId],
      );
      if ((existing.rowCount ?? 0) === 0) {
        throw new AppError(404, "not_found", "Resource not found");
      }

      const remaining = await userTeamIds(app.db, orgId, userId);
      if (membership.role !== "owner" && remaining.length <= 1) {
        // Removing last team membership — owner only (includes self).
        throw new AppError(403, "forbidden", "Forbidden");
      }

      await app.db.query(
        `DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`,
        [teamId, userId],
      );
      return reply.status(204).send();
    },
  );
}
