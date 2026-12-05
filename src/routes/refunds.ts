import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { userFromBearer } from "../auth/session.js";
import { AppError } from "../errors.js";
import { newId } from "../ids.js";
import { requireMembership } from "../orgs/access.js";
import {
  canSeeEvent,
  leadTeamIds,
  leadsEvent,
} from "../orgs/teams-access.js";
import { promoteWaitlistUnits } from "../orders/promote.js";
import {
  cursorTsSql,
  encodeCursor,
  parsePagination,
} from "../pagination.js";
import { enqueueWebhookEvent } from "../webhooks/outbox.js";
import { rejectUnknownFields, requireObject } from "../validate.js";

function idempotencyKeyFromHeader(
  raw: string | string[] | undefined,
): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || value.length < 1 || value.length > 255) {
    throw new AppError(400, "validation_error", "Idempotency-Key is required");
  }
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) {
      throw new AppError(400, "validation_error", "Idempotency-Key is invalid");
    }
  }
  return value;
}

function advisoryKey(userId: string, key: string): number {
  const hex = createHash("sha256")
    .update(`idem:${userId}:${key}`)
    .digest("hex")
    .slice(0, 8);
  return Number.parseInt(hex, 16) % 2147483647;
}

export async function registerRefundRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post("/api/orgs/:orgId/orders/:orderId/refunds", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, orderId } = req.params as { orgId: string; orderId: string };

    // 401→404→403 before idempotency / body (R26 precedence pattern).
    const membership = await requireMembership(app.db, orgId, user.id);
    const order = await app.db.query<{
      id: string;
      event_id: string;
      status: string;
      total_cents: number;
    }>(`SELECT * FROM orders WHERE id = $1`, [orderId]);
    const ord = order.rows[0];
    if (!ord) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const event = await app.db.query<{
      org_id: string;
      team_id: string | null;
    }>(`SELECT org_id, team_id FROM events WHERE id = $1`, [ord.event_id]);
    if (!event.rows[0] || event.rows[0].org_id !== orgId) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    if (!(await canSeeEvent(app.db, membership, event.rows[0].team_id))) {
      throw new AppError(404, "not_found", "Resource not found");
    }

    const isOwner = membership.role === "owner";
    const isLead = await leadsEvent(
      app.db,
      orgId,
      user.id,
      event.rows[0].team_id,
    );
    if (!isOwner && !isLead) {
      throw new AppError(403, "forbidden", "Forbidden");
    }

    const key = idempotencyKeyFromHeader(req.headers["idempotency-key"]);
    const body = requireObject(req.body);
    rejectUnknownFields(body, ["ticket_ids"]);
    if (!Array.isArray(body.ticket_ids) || body.ticket_ids.length < 1) {
      throw new AppError(400, "validation_error", "ticket_ids is required");
    }
    const ticketIds = body.ticket_ids.map((id) => {
      if (typeof id !== "string" || id.length < 1) {
        throw new AppError(400, "validation_error", "ticket_ids is invalid");
      }
      return id;
    });
    const sortedIds = [...ticketIds].sort();
    const hash = createHash("sha256")
      .update(JSON.stringify(sortedIds))
      .digest("hex");

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock($1)`, [
        advisoryKey(user.id, key),
      ]);

      const existing = await client.query<{
        request_hash: string;
        response_status: number;
        response_body: unknown;
      }>(
        `SELECT request_hash, response_status, response_body
         FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
        [user.id, key],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].request_hash !== hash) {
          throw new AppError(
            409,
            "idempotency_conflict",
            "Idempotency key reused with different body",
          );
        }
        await client.query("COMMIT");
        return reply
          .status(existing.rows[0].response_status)
          .send(existing.rows[0].response_body);
      }

      // After idempotency replay: same key still returns the original 201
      // even when the order is already fully refunded.
      if (ord.status !== "paid" && ord.status !== "partially_refunded") {
        throw new AppError(
          409,
          "invalid_order_state",
          "Order cannot be refunded",
        );
      }

      await client.query(`SELECT id FROM orders WHERE id = $1 FOR UPDATE`, [
        orderId,
      ]);

      const tickets = await client.query<{
        id: string;
        order_id: string | null;
        status: string;
        ticket_type_id: string;
      }>(
        `SELECT t.id, t.order_id, t.status, t.ticket_type_id
         FROM tickets t
         WHERE t.id = ANY($1::text[])
         ORDER BY t.id ASC
         FOR UPDATE OF t`,
        [ticketIds],
      );

      if (tickets.rows.length !== ticketIds.length) {
        throw new AppError(400, "validation_error", "ticket_ids is invalid");
      }

      let amount = 0;
      const typeCounts = new Map<string, number>();
      for (const t of tickets.rows) {
        if (t.order_id !== orderId) {
          throw new AppError(400, "validation_error", "ticket_ids is invalid");
        }
        if (t.status === "void") {
          throw new AppError(
            409,
            "already_refunded",
            "Ticket already refunded",
          );
        }
        if (t.status === "checked_in") {
          throw new AppError(
            409,
            "ticket_checked_in",
            "Checked-in ticket cannot be refunded",
          );
        }
        const price = await client.query<{ unit_price_cents: number }>(
          `SELECT unit_price_cents FROM order_items
           WHERE order_id = $1 AND ticket_type_id = $2`,
          [orderId, t.ticket_type_id],
        );
        amount += price.rows[0]?.unit_price_cents ?? 0;
        typeCounts.set(
          t.ticket_type_id,
          (typeCounts.get(t.ticket_type_id) ?? 0) + 1,
        );
      }

      const typeIds = [...typeCounts.keys()].sort();
      if (typeIds.length > 0) {
        await client.query(
          `SELECT id FROM ticket_types WHERE id = ANY($1::text[])
           ORDER BY id ASC FOR UPDATE`,
          [typeIds],
        );
      }

      for (const t of tickets.rows) {
        await client.query(`UPDATE tickets SET status = 'void' WHERE id = $1`, [
          t.id,
        ]);
      }

      const remaining = await client.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM tickets
         WHERE order_id = $1 AND status <> 'void'`,
        [orderId],
      );
      const newStatus =
        Number.parseInt(remaining.rows[0].n, 10) === 0
          ? "refunded"
          : "partially_refunded";
      await client.query(`UPDATE orders SET status = $2 WHERE id = $1`, [
        orderId,
        newStatus,
      ]);

      const refundId = newId();
      await client.query(
        `INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents)
         VALUES ($1,$2,$3,'refund',$4)`,
        [refundId, orgId, orderId, amount],
      );

      for (const [ttId, n] of typeCounts) {
        await promoteWaitlistUnits(app, client, ttId, n);
      }

      const updated = await client.query(`SELECT * FROM orders WHERE id = $1`, [
        orderId,
      ]);
      const responseBody = {
        refund: {
          id: refundId,
          order_id: orderId,
          amount_cents: amount,
          ticket_ids: ticketIds,
        },
        order: {
          id: updated.rows[0].id,
          user_id: updated.rows[0].user_id,
          event_id: updated.rows[0].event_id,
          status: updated.rows[0].status,
          total_cents: updated.rows[0].total_cents,
          expires_at: updated.rows[0].expires_at
            ? new Date(updated.rows[0].expires_at).toISOString()
            : null,
          card_last4: updated.rows[0].card_last4,
          created_at: new Date(updated.rows[0].created_at).toISOString(),
        },
      };

      const actionId = `order.refunded:${refundId}`;
      await enqueueWebhookEvent(client, {
        orgId,
        eventType: "order.refunded",
        deliveryKey: actionId,
        eventTeamId: event.rows[0].team_id,
        payload: {
          id: actionId,
          type: "order.refunded",
          created_at: new Date().toISOString(),
          data: responseBody,
        },
      });

      await client.query(
        `INSERT INTO idempotency_keys (
           user_id, key, request_hash, response_status, response_body
         ) VALUES ($1,$2,$3,$4,$5)`,
        [user.id, key, hash, 201, JSON.stringify(responseBody)],
      );
      await client.query("COMMIT");
      return reply.status(201).send(responseBody);
    } catch (err) {
      await client.query("ROLLBACK");
      const code = (err as { code?: string }).code;
      if (code === "23505") {
        const raced = await app.db.query<{
          request_hash: string;
          response_status: number;
          response_body: unknown;
        }>(
          `SELECT request_hash, response_status, response_body
           FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
          [user.id, key],
        );
        if (raced.rows[0] && raced.rows[0].request_hash === hash) {
          return reply
            .status(raced.rows[0].response_status)
            .send(raced.rows[0].response_body);
        }
        throw new AppError(
          409,
          "idempotency_conflict",
          "Idempotency key reused with different body",
        );
      }
      throw err;
    } finally {
      client.release();
    }
  });

  app.get("/api/orgs/:orgId/ledger", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    const membership = await requireMembership(app.db, orgId, user.id);

    const leadRoots =
      membership.role === "owner"
        ? null
        : await leadTeamIds(app.db, orgId, user.id);
    if (membership.role !== "owner" && (leadRoots?.length ?? 0) === 0) {
      throw new AppError(403, "forbidden", "Forbidden");
    }

    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [orgId];
    let where = "le.org_id = $1";
    if (leadRoots) {
      params.push(leadRoots);
      where += ` AND EXISTS (
        SELECT 1 FROM orders o
        JOIN events e ON e.id = o.event_id
        WHERE o.id = le.order_id AND e.team_id IS NOT NULL
          AND e.team_id IN (
            WITH RECURSIVE sub AS (
              SELECT id FROM teams WHERE id = ANY($2::text[])
              UNION ALL
              SELECT t.id FROM teams t JOIN sub ON t.parent_team_id = sub.id
            )
            SELECT id FROM sub
          )
      )`;
    }
    let n = params.length;
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (le.created_at, le.id) > ($${n + 1}::timestamptz, $${n + 2})`;
      n += 2;
    }
    params.push(limit + 1);
    const result = await app.db.query<{
      id: string;
      org_id: string;
      order_id: string;
      type: string;
      amount_cents: number;
      created_at: Date | string;
      cursor_ts: string;
    }>(
      `SELECT le.*, ${cursorTsSql("le.created_at")} AS cursor_ts
       FROM ledger_entries le WHERE ${where}
       ORDER BY le.created_at ASC, le.id ASC LIMIT $${params.length}`,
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

    const summaryParams: unknown[] = [orgId];
    let summaryWhere = "le.org_id = $1";
    if (leadRoots) {
      summaryParams.push(leadRoots);
      summaryWhere += ` AND EXISTS (
        SELECT 1 FROM orders o
        JOIN events e ON e.id = o.event_id
        WHERE o.id = le.order_id AND e.team_id IS NOT NULL
          AND e.team_id IN (
            WITH RECURSIVE sub AS (
              SELECT id FROM teams WHERE id = ANY($2::text[])
              UNION ALL
              SELECT t.id FROM teams t JOIN sub ON t.parent_team_id = sub.id
            )
            SELECT id FROM sub
          )
      )`;
    }
    const summary = await app.db.query<{
      gross: string;
      refunded: string;
    }>(
      `SELECT
         COALESCE(SUM(le.amount_cents) FILTER (WHERE le.type = 'payment'), 0)::text AS gross,
         COALESCE(SUM(le.amount_cents) FILTER (WHERE le.type = 'refund'), 0)::text AS refunded
       FROM ledger_entries le WHERE ${summaryWhere}`,
      summaryParams,
    );
    const gross = Number.parseInt(summary.rows[0].gross, 10);
    const refunded = Number.parseInt(summary.rows[0].refunded, 10);

    return reply.status(200).send({
      items: page.map((r) => ({
        id: r.id,
        org_id: r.org_id,
        order_id: r.order_id,
        type: r.type,
        amount_cents: r.amount_cents,
        created_at: new Date(r.created_at).toISOString(),
      })),
      next_cursor: next,
      summary: {
        gross_cents: gross,
        refunded_cents: refunded,
        net_cents: gross - refunded,
      },
    });
  });
}
