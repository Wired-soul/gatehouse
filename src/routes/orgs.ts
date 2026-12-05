import type { FastifyInstance } from "fastify";
import { userFromBearer } from "../auth/session.js";
import { AppError } from "../errors.js";
import { newId } from "../ids.js";
import { requireMembership, requireOwner } from "../orgs/access.js";
import {
  cursorTsSql,
  encodeCursor,
  parsePagination,
} from "../pagination.js";
import type { MembershipRole, Org, PublicUser } from "../types.js";
import {
  rejectUnknownFields,
  requireEmail,
  requireObject,
  requireRole,
  requireSlug,
  requireString,
} from "../validate.js";

type OrgRow = {
  id: string;
  name: string;
  slug: string;
  created_at: Date | string;
  cursor_ts?: string;
  role?: MembershipRole;
};

type MemberRow = {
  user_id: string;
  email: string;
  name: string;
  role: MembershipRole;
  created_at: Date | string;
  cursor_ts?: string;
};

function toOrg(row: OrgRow): Org {
  return { id: row.id, name: row.name, slug: row.slug };
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}

export async function registerOrgRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/orgs", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const body = requireObject(req.body);
    rejectUnknownFields(body, ["name", "slug"]);
    const name = requireString(body, "name", { min: 1, max: 200 });
    const slug = requireSlug(body);
    const id = newId();

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`,
        [id, name, slug],
      );
      await client.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [id, user.id],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      if (isUniqueViolation(err)) {
        throw new AppError(409, "slug_taken", "Slug already taken");
      }
      throw err;
    } finally {
      client.release();
    }

    return reply.status(201).send({ org: { id, name, slug } });
  });

  app.get("/api/orgs", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );

    const params: unknown[] = [user.id];
    let where = `m.user_id = $1`;
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (m.created_at, o.id) > ($2::timestamptz, $3::text)`;
    }
    params.push(limit + 1);

    const result = await app.db.query<OrgRow>(
      `SELECT o.id, o.name, o.slug, m.created_at, m.role,
              ${cursorTsSql("m.created_at")} AS cursor_ts
       FROM memberships m
       JOIN organizations o ON o.id = m.org_id
       WHERE ${where}
       ORDER BY m.created_at ASC, o.id ASC
       LIMIT $${params.length}`,
      params,
    );

    const page = result.rows.slice(0, limit);
    // Spec: flat {id, name, slug, role} (not nested {org, role}).
    const items = page.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      role: row.role as MembershipRole,
    }));
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts!,
            id: page[page.length - 1].id,
          })
        : null;

    return reply.status(200).send({ items, next_cursor: next });
  });

  app.get("/api/orgs/:orgId", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    await requireMembership(app.db, orgId, user.id);

    const result = await app.db.query<OrgRow>(
      `SELECT id, name, slug, created_at FROM organizations WHERE id = $1`,
      [orgId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    return reply.status(200).send({ org: toOrg(row) });
  });

  app.get("/api/orgs/:orgId/members", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    await requireMembership(app.db, orgId, user.id);

    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [orgId];
    let where = `m.org_id = $1`;
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (m.created_at, m.user_id) > ($2::timestamptz, $3::text)`;
    }
    params.push(limit + 1);

    const result = await app.db.query<MemberRow>(
      `SELECT m.user_id, u.email::text AS email, u.name, m.role, m.created_at,
              ${cursorTsSql("m.created_at")} AS cursor_ts
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE ${where}
       ORDER BY m.created_at ASC, m.user_id ASC
       LIMIT $${params.length}`,
      params,
    );

    const page = result.rows.slice(0, limit);
    const items = page.map((row) => ({
      user: {
        id: row.user_id,
        email: row.email,
        name: row.name,
      } satisfies PublicUser,
      role: row.role,
    }));
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts!,
            id: page[page.length - 1].user_id,
          })
        : null;

    return reply.status(200).send({ items, next_cursor: next });
  });

  app.post("/api/orgs/:orgId/members", async (req, reply) => {
    const actor = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    await requireOwner(app.db, orgId, actor.id);

    const body = requireObject(req.body);
    rejectUnknownFields(body, ["email", "role"]);
    const email = requireEmail(body);
    const role = requireRole(body);

    const userResult = await app.db.query<{
      id: string;
      email: string;
      name: string;
    }>(`SELECT id, email::text AS email, name FROM users WHERE email = $1`, [
      email,
    ]);
    const target = userResult.rows[0];
    if (!target) {
      throw new AppError(404, "not_found", "Resource not found");
    }

    try {
      await app.db.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)`,
        [orgId, target.id, role],
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(409, "already_member", "User is already a member");
      }
      throw err;
    }

    return reply.status(201).send({
      user: { id: target.id, email: target.email, name: target.name },
      role,
    });
  });

  app.patch("/api/orgs/:orgId/members/:userId", async (req, reply) => {
    const actor = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, userId } = req.params as { orgId: string; userId: string };
    // Precedence: 401 (above) → 404/403 → 400 validation → 409 last_owner.
    await requireOwner(app.db, orgId, actor.id);
    const body = requireObject(req.body);
    rejectUnknownFields(body, ["role"]);
    const role = requireRole(body);

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      // Lock every membership row for this org so last-owner checks serialize.
      await client.query(
        `SELECT user_id FROM memberships WHERE org_id = $1 FOR UPDATE`,
        [orgId],
      );
      await requireOwner(client, orgId, actor.id);

      const target = await client.query<{ role: MembershipRole }>(
        `SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2`,
        [orgId, userId],
      );
      if (!target.rows[0]) {
        throw new AppError(404, "not_found", "Resource not found");
      }

      if (target.rows[0].role === "owner" && role !== "owner") {
        const owners = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM memberships
           WHERE org_id = $1 AND role = 'owner'`,
          [orgId],
        );
        if (Number.parseInt(owners.rows[0].count, 10) <= 1) {
          throw new AppError(409, "last_owner", "Cannot demote the last owner");
        }
      }

      await client.query(
        `UPDATE memberships SET role = $1 WHERE org_id = $2 AND user_id = $3`,
        [role, orgId, userId],
      );

      const userResult = await client.query<{
        id: string;
        email: string;
        name: string;
      }>(`SELECT id, email::text AS email, name FROM users WHERE id = $1`, [
        userId,
      ]);
      await client.query("COMMIT");
      const u = userResult.rows[0];
      return reply.status(200).send({
        user: { id: u.id, email: u.email, name: u.name },
        role,
      });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  app.delete("/api/orgs/:orgId/members/:userId", async (req, reply) => {
    const actor = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, userId } = req.params as { orgId: string; userId: string };
    await requireOwner(app.db, orgId, actor.id);

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT user_id FROM memberships WHERE org_id = $1 FOR UPDATE`,
        [orgId],
      );
      await requireOwner(client, orgId, actor.id);

      const target = await client.query<{ role: MembershipRole }>(
        `SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2`,
        [orgId, userId],
      );
      if (!target.rows[0]) {
        throw new AppError(404, "not_found", "Resource not found");
      }

      if (target.rows[0].role === "owner") {
        const owners = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM memberships
           WHERE org_id = $1 AND role = 'owner'`,
          [orgId],
        );
        if (Number.parseInt(owners.rows[0].count, 10) <= 1) {
          throw new AppError(409, "last_owner", "Cannot remove the last owner");
        }
      }

      await client.query(
        `DELETE FROM team_members
         WHERE user_id = $2
           AND team_id IN (SELECT id FROM teams WHERE org_id = $1)`,
        [orgId, userId],
      );
      await client.query(
        `DELETE FROM memberships WHERE org_id = $1 AND user_id = $2`,
        [orgId, userId],
      );
      await client.query("COMMIT");
      return reply.status(204).send();
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });
}
