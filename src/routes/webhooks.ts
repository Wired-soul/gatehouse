import type { FastifyInstance } from "fastify";
import { userFromBearer } from "../auth/session.js";
import { AppError } from "../errors.js";
import { newId } from "../ids.js";
import { requireMembership } from "../orgs/access.js";
import { leadTeamIds } from "../orgs/teams-access.js";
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
import { newWebhookSecret } from "../webhooks/sign.js";
import { resolveWebhookUrl } from "../webhooks/url-rules.js";

const ALLOWED_EVENTS = [
  "order.paid",
  "order.refunded",
  "ticket.checked_in",
  "waitlist.promoted",
  "event.cancelled",
] as const;

type EventType = (typeof ALLOWED_EVENTS)[number];

function parseEventTypes(raw: unknown): EventType[] {
  if (!Array.isArray(raw) || raw.length < 1) {
    throw new AppError(400, "validation_error", "events is required");
  }
  const out: EventType[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !ALLOWED_EVENTS.includes(item as EventType)) {
      throw new AppError(400, "validation_error", "events contains invalid type");
    }
    if (!out.includes(item as EventType)) out.push(item as EventType);
  }
  return out;
}

export async function registerWebhookRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post("/api/orgs/:orgId/webhooks", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    const membership = await requireMembership(app.db, orgId, user.id);

    const body = requireObject(req.body);
    rejectUnknownFields(body, ["url", "events"]);
    const url = requireString(body, "url", { min: 1, max: 2048 });
    const events = parseEventTypes(body.events);

    const isOwner = membership.role === "owner";
    const leads = isOwner ? [] : await leadTeamIds(app.db, orgId, user.id);
    if (!isOwner && leads.length === 0) {
      throw new AppError(403, "forbidden", "Forbidden");
    }

    await resolveWebhookUrl(url, app.config.webhookAllowedHosts);

    const id = newId();
    const secret = newWebhookSecret();
    const ownerUserId = isOwner ? null : user.id;
    await app.db.query(
      `INSERT INTO webhooks (id, org_id, url, event_types, secret, owner_user_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, orgId, url, events, secret, ownerUserId],
    );

    return reply.status(201).send({
      webhook: {
        id,
        url,
        events,
        created_at: new Date().toISOString(),
      },
      secret,
    });
  });

  app.get("/api/orgs/:orgId/webhooks", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    const membership = await requireMembership(app.db, orgId, user.id);

    const isOwner = membership.role === "owner";
    const leads = isOwner ? null : await leadTeamIds(app.db, orgId, user.id);
    if (!isOwner && (leads?.length ?? 0) === 0) {
      throw new AppError(403, "forbidden", "Forbidden");
    }

    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [orgId];
    let where = "org_id = $1";
    if (!isOwner) {
      params.push(user.id);
      where += ` AND owner_user_id = $2`;
    }
    let n = params.length;
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (created_at, id) > ($${n + 1}::timestamptz, $${n + 2})`;
      n += 2;
    }
    params.push(limit + 1);
    const result = await app.db.query<{
      id: string;
      url: string;
      event_types: string[];
      created_at: Date | string;
      cursor_ts: string;
    }>(
      `SELECT id, url, event_types, created_at,
              ${cursorTsSql("created_at")} AS cursor_ts
       FROM webhooks WHERE ${where}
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
      items: page.map((r) => ({
        id: r.id,
        url: r.url,
        events: r.event_types,
        created_at: new Date(r.created_at).toISOString(),
      })),
      next_cursor: next,
    });
  });

  app.delete("/api/orgs/:orgId/webhooks/:webhookId", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, webhookId } = req.params as {
      orgId: string;
      webhookId: string;
    };
    const membership = await requireMembership(app.db, orgId, user.id);
    const hook = await app.db.query<{
      id: string;
      owner_user_id: string | null;
    }>(`SELECT id, owner_user_id FROM webhooks WHERE id = $1 AND org_id = $2`, [
      webhookId,
      orgId,
    ]);
    if (!hook.rows[0]) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    if (membership.role === "owner") {
      // owner can delete any
    } else if (hook.rows[0].owner_user_id !== user.id) {
      throw new AppError(404, "not_found", "Resource not found");
    } else {
      const leads = await leadTeamIds(app.db, orgId, user.id);
      if (leads.length === 0) {
        throw new AppError(403, "forbidden", "Forbidden");
      }
    }
    await app.db.query(`DELETE FROM webhooks WHERE id = $1`, [webhookId]);
    return reply.status(204).send();
  });

  app.get(
    "/api/orgs/:orgId/webhooks/:webhookId/deliveries",
    async (req, reply) => {
      const user = await userFromBearer(app.db, req.headers.authorization);
      const { orgId, webhookId } = req.params as {
        orgId: string;
        webhookId: string;
      };
      const membership = await requireMembership(app.db, orgId, user.id);
      const hook = await app.db.query<{
        id: string;
        owner_user_id: string | null;
      }>(
        `SELECT id, owner_user_id FROM webhooks WHERE id = $1 AND org_id = $2`,
        [webhookId, orgId],
      );
      if (!hook.rows[0]) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      if (
        membership.role !== "owner" &&
        hook.rows[0].owner_user_id !== user.id
      ) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      if (membership.role !== "owner") {
        const leads = await leadTeamIds(app.db, orgId, user.id);
        if (leads.length === 0) {
          throw new AppError(403, "forbidden", "Forbidden");
        }
      }

      const { limit, cursor } = parsePagination(
        req.query as Record<string, unknown>,
      );
      const params: unknown[] = [webhookId];
      let where = "webhook_id = $1";
      if (cursor) {
        params.push(cursor.createdAt, cursor.id);
        where += ` AND (created_at, id) > ($2::timestamptz, $3)`;
      }
      params.push(limit + 1);
      const result = await app.db.query<{
        id: string;
        status_code: number | null;
        created_at: Date | string;
        cursor_ts: string;
      }>(
        `SELECT id, status_code, created_at,
                ${cursorTsSql("created_at")} AS cursor_ts
         FROM webhook_delivery_attempts
         WHERE ${where}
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
        items: page.map((r) => ({
          id: r.id,
          status_code: r.status_code,
          created_at: new Date(r.created_at).toISOString(),
        })),
        next_cursor: next,
      });
    },
  );
}
