import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PoolClient } from "pg";
import { userFromBearer } from "../auth/session.js";
import { remainingForTicketType } from "../events/remaining.js";
import { AppError } from "../errors.js";
import { newId } from "../ids.js";
import { requireMembership, requireStaffOrOwner } from "../orgs/access.js";
import { canSeeEvent, visibleEventsSql } from "../orgs/teams-access.js";
import { promoteWaitlistUnits } from "../orders/promote.js";
import {
  cursorTsSql,
  encodeCursor,
  parsePagination,
} from "../pagination.js";
import { enqueueWebhookEvent } from "../webhooks/outbox.js";
import {
  rejectUnknownFields,
  requireInt,
  requireObject,
  requireString,
} from "../validate.js";

type OrderRow = {
  id: string;
  user_id: string;
  event_id: string;
  status: string;
  total_cents: number;
  expires_at: Date | string | null;
  card_last4: string | null;
  created_at: Date | string;
  cursor_ts?: string;
};

type TicketRow = {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
  event_id: string;
  holder_email: string;
  holder_name: string;
  code: string;
  status: string;
  checked_in_at: Date | string | null;
  created_at: Date | string;
  cursor_ts?: string;
};

function toIsoZ(value: Date | string | null): string | null {
  if (value === null) return null;
  const d = value instanceof Date ? value : new Date(value);
  return d.toISOString();
}

function ticketCode(): string {
  return randomBytes(32).toString("hex");
}

function serializeOrder(row: OrderRow) {
  return {
    id: row.id,
    user_id: row.user_id,
    event_id: row.event_id,
    status: row.status,
    total_cents: row.total_cents,
    expires_at: toIsoZ(row.expires_at),
    card_last4: row.card_last4,
    created_at: toIsoZ(row.created_at),
  };
}

function serializeTicket(row: TicketRow) {
  return {
    id: row.id,
    order_id: row.order_id,
    ticket_type_id: row.ticket_type_id,
    event_id: row.event_id,
    holder_email: row.holder_email,
    holder_name: row.holder_name,
    code: row.code,
    status: row.status,
    checked_in_at: toIsoZ(row.checked_in_at),
  };
}

function normalizeItems(
  items: Array<{ ticket_type_id: string; quantity: number }>,
): Array<{ ticket_type_id: string; quantity: number }> {
  const map = new Map<string, number>();
  for (const item of items) {
    map.set(
      item.ticket_type_id,
      (map.get(item.ticket_type_id) ?? 0) + item.quantity,
    );
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity }));
}

function requestHash(
  items: Array<{ ticket_type_id: string; quantity: number }>,
): string {
  return createHash("sha256")
    .update(JSON.stringify(normalizeItems(items)))
    .digest("hex");
}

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

async function expireIfNeeded(
  app: FastifyInstance,
  db: FastifyInstance["db"] | PoolClient,
  order: OrderRow,
): Promise<OrderRow> {
  if (
    order.status === "pending" &&
    order.expires_at &&
    new Date(order.expires_at).getTime() <= Date.now()
  ) {
    const client =
      "release" in db
        ? (db as PoolClient)
        : await (db as FastifyInstance["db"]).connect();
    const owns = !("release" in db);
    try {
      if (owns) await client.query("BEGIN");
      const locked = await client.query<OrderRow>(
        `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
        [order.id],
      );
      const row = locked.rows[0];
      if (
        row &&
        row.status === "pending" &&
        row.expires_at &&
        new Date(row.expires_at).getTime() <= Date.now()
      ) {
        const items = await client.query<{
          ticket_type_id: string;
          quantity: number;
        }>(
          `SELECT ticket_type_id, quantity FROM order_items WHERE order_id = $1`,
          [row.id],
        );
        await client.query(
          `UPDATE orders SET status = 'expired' WHERE id = $1 AND status = 'pending'`,
          [row.id],
        );
        for (const item of items.rows) {
          await promoteWaitlistUnits(
            app,
            client,
            item.ticket_type_id,
            item.quantity,
          );
        }
        if (owns) await client.query("COMMIT");
        return { ...row, status: "expired" };
      }
      if (owns) await client.query("COMMIT");
      return row ?? order;
    } catch (err) {
      if (owns) await client.query("ROLLBACK");
      throw err;
    } finally {
      if (owns) (client as PoolClient).release();
    }
  }
  return order;
}

async function loadOrder(
  db: FastifyInstance["db"] | PoolClient,
  orderId: string,
): Promise<OrderRow | null> {
  const result = await db.query<OrderRow>(
    `SELECT * FROM orders WHERE id = $1`,
    [orderId],
  );
  return result.rows[0] ?? null;
}

async function loadTicketsForOrder(
  db: FastifyInstance["db"] | PoolClient,
  orderId: string,
): Promise<TicketRow[]> {
  const result = await db.query<TicketRow>(
    `SELECT * FROM tickets WHERE order_id = $1 ORDER BY created_at ASC, id ASC`,
    [orderId],
  );
  return result.rows;
}

async function issueTickets(
  client: PoolClient,
  orderId: string,
  eventId: string,
  holderEmail: string,
  holderName: string,
  lines: Array<{ ticket_type_id: string; quantity: number }>,
): Promise<TicketRow[]> {
  const tickets: TicketRow[] = [];
  for (const line of lines) {
    for (let i = 0; i < line.quantity; i++) {
      const id = newId();
      const code = ticketCode();
      const inserted = await client.query<TicketRow>(
        `INSERT INTO tickets (
           id, order_id, ticket_type_id, event_id, holder_email, holder_name, code, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'valid')
         RETURNING *`,
        [
          id,
          orderId,
          line.ticket_type_id,
          eventId,
          holderEmail,
          holderName,
          code,
        ],
      );
      tickets.push(inserted.rows[0]);
    }
  }
  return tickets;
}

async function assertBuyerOrOrgAuthz(
  db: FastifyInstance["db"] | PoolClient,
  order: OrderRow,
  userId: string,
  action: "pay" | "cancel" | "get",
): Promise<void> {
  if (order.user_id === userId) return;
  const ev = await db.query<{ org_id: string; team_id: string | null }>(
    `SELECT org_id, team_id FROM events WHERE id = $1`,
    [order.event_id],
  );
  const row = ev.rows[0];
  if (!row) {
    throw new AppError(404, "not_found", "Resource not found");
  }
  const mem = await db.query<{ role: string }>(
    `SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2`,
    [row.org_id, userId],
  );
  if (!mem.rows[0]) {
    throw new AppError(404, "not_found", "Resource not found");
  }
  if (action === "pay" || action === "cancel") {
    // Owner/staff of the org see the order but cannot pay/cancel another's.
    throw new AppError(403, "forbidden", "Forbidden");
  }
  const membership = await requireMembership(db, row.org_id, userId);
  if (!(await canSeeEvent(db, membership, row.team_id))) {
    throw new AppError(404, "not_found", "Resource not found");
  }
}

function parseItems(body: Record<string, unknown>) {
  rejectUnknownFields(body, ["items"]);
  if (!Array.isArray(body.items) || body.items.length < 1) {
    throw new AppError(400, "validation_error", "items is required");
  }
  const rawItems: Array<{ ticket_type_id: string; quantity: number }> = [];
  for (const raw of body.items) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AppError(400, "validation_error", "items entry is invalid");
    }
    const item = raw as Record<string, unknown>;
    rejectUnknownFields(item, ["ticket_type_id", "quantity"]);
    const ticket_type_id = requireString(item, "ticket_type_id", {
      min: 1,
      max: 128,
    });
    const quantity = requireInt(item, "quantity", { min: 1, max: 1000 })!;
    rawItems.push({ ticket_type_id, quantity });
  }
  return normalizeItems(rawItems);
}

export async function registerOrderRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post("/api/events/:eventId/orders", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { eventId } = req.params as { eventId: string };

    // R26: published/unknown/draft/cancelled → 404 before idempotency or body.
    const event = await app.db.query<{
      id: string;
      status: string;
      starts_at: Date | string;
      org_id: string;
    }>(`SELECT id, status, starts_at, org_id FROM events WHERE id = $1`, [
      eventId,
    ]);
    const ev = event.rows[0];
    if (!ev || ev.status !== "published") {
      throw new AppError(404, "not_found", "Resource not found");
    }

    const key = idempotencyKeyFromHeader(req.headers["idempotency-key"]);
    const body = requireObject(req.body);
    const items = parseItems(body);
    const hash = requestHash(items);

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock($1)`, [
        advisoryKey(user.id, key),
      ]);

      const existingKey = await client.query<{
        request_hash: string;
        response_status: number;
        response_body: unknown;
      }>(
        `SELECT request_hash, response_status, response_body
         FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
        [user.id, key],
      );
      if (existingKey.rows[0]) {
        if (existingKey.rows[0].request_hash !== hash) {
          throw new AppError(
            409,
            "idempotency_conflict",
            "Idempotency key reused with different body",
          );
        }
        await client.query("COMMIT");
        return reply
          .status(existingKey.rows[0].response_status)
          .send(existingKey.rows[0].response_body);
      }

      // After idempotency replay: a stored key still returns the original
      // response even if the event has since started (sales_closed).
      if (new Date(ev.starts_at).getTime() <= Date.now()) {
        throw new AppError(409, "sales_closed", "Sales are closed");
      }

      const typeIds = items.map((i) => i.ticket_type_id).sort();
      const types = await client.query<{
        id: string;
        event_id: string;
        price_cents: number;
        quantity: number;
        max_per_order: number;
        sales_start: Date | string | null;
        sales_end: Date | string | null;
      }>(
        `SELECT * FROM ticket_types
         WHERE id = ANY($1::text[])
         ORDER BY id ASC
         FOR UPDATE`,
        [typeIds],
      );
      const byId = new Map(types.rows.map((r) => [r.id, r]));

      let total = 0;
      for (const item of items) {
        const tt = byId.get(item.ticket_type_id);
        if (!tt || tt.event_id !== eventId) {
          throw new AppError(
            400,
            "validation_error",
            "ticket_type_id is invalid",
          );
        }
        if (item.quantity > tt.max_per_order) {
          throw new AppError(
            400,
            "max_per_order_exceeded",
            "Quantity exceeds max_per_order",
          );
        }
        const now = Date.now();
        if (tt.sales_start && new Date(tt.sales_start).getTime() > now) {
          throw new AppError(409, "sales_closed", "Sales are closed");
        }
        if (tt.sales_end && new Date(tt.sales_end).getTime() <= now) {
          throw new AppError(409, "sales_closed", "Sales are closed");
        }
        const remaining = await remainingForTicketType(
          client,
          tt.id,
          tt.quantity,
        );
        if (item.quantity > remaining) {
          throw new AppError(409, "sold_out", "Not enough tickets remaining");
        }
        total += tt.price_cents * item.quantity;
      }

      const orderId = newId();
      const holdSeconds = app.config.orderHoldSeconds;
      const expiresAt =
        total === 0
          ? null
          : new Date(Date.now() + holdSeconds * 1000).toISOString();
      const status = total === 0 ? "paid" : "pending";

      await client.query(
        `INSERT INTO orders (
           id, user_id, event_id, status, total_cents, expires_at
         ) VALUES ($1,$2,$3,$4,$5,$6)`,
        [orderId, user.id, eventId, status, total, expiresAt],
      );
      for (const item of items) {
        const tt = byId.get(item.ticket_type_id)!;
        await client.query(
          `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents)
           VALUES ($1,$2,$3,$4)`,
          [orderId, item.ticket_type_id, item.quantity, tt.price_cents],
        );
      }

      let tickets: TicketRow[] = [];
      if (status === "paid") {
        tickets = await issueTickets(
          client,
          orderId,
          eventId,
          user.email,
          user.name,
          items,
        );
        const eventMeta = await client.query<{
          org_id: string;
          team_id: string | null;
        }>(`SELECT org_id, team_id FROM events WHERE id = $1`, [eventId]);
        const actionId = `order.paid:${orderId}`;
        const orderRow = (await loadOrder(client, orderId))!;
        await enqueueWebhookEvent(client, {
          orgId: eventMeta.rows[0].org_id,
          eventType: "order.paid",
          deliveryKey: actionId,
          eventTeamId: eventMeta.rows[0].team_id,
          payload: {
            id: actionId,
            type: "order.paid",
            created_at: new Date().toISOString(),
            data: {
              order: serializeOrder(orderRow),
              tickets: tickets.map((t) => {
                const s = serializeTicket(t);
                const { code: _c, ...rest } = s;
                return rest;
              }),
            },
          },
        });
      }

      const order = (await loadOrder(client, orderId))!;
      const responseBody = {
        order: serializeOrder(order),
        tickets: tickets.map(serializeTicket),
      };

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
      throw err;
    } finally {
      client.release();
    }
  });

  app.post("/api/orders/:orderId/pay", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orderId } = req.params as { orderId: string };
    const body = requireObject(req.body);
    rejectUnknownFields(body, ["card_number"]);
    const card = requireString(body, "card_number", { min: 1, max: 32 });

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<OrderRow>(
        `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
        [orderId],
      );
      let order = locked.rows[0];
      if (!order) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      await assertBuyerOrOrgAuthz(client, order, user.id, "pay");
      order = await expireIfNeeded(app, client, order);

      if (order.status !== "pending") {
        await client.query("COMMIT");
        throw new AppError(409, "invalid_order_state", "Order is not pending");
      }

      if (card === "4000000000000002") {
        await client.query("COMMIT");
        throw new AppError(402, "payment_declined", "Payment declined");
      }
      if (card !== "4242424242424242") {
        await client.query("ROLLBACK");
        throw new AppError(400, "invalid_card", "Card number is invalid");
      }

      const items = await client.query<{
        ticket_type_id: string;
        quantity: number;
      }>(
        `SELECT ticket_type_id, quantity FROM order_items WHERE order_id = $1`,
        [orderId],
      );

      const paid = await client.query(
        `UPDATE orders SET status = 'paid', card_last4 = $2, expires_at = NULL
         WHERE id = $1 AND status = 'pending'
         RETURNING *`,
        [orderId, card.slice(-4)],
      );
      if (!paid.rows[0]) {
        throw new AppError(409, "invalid_order_state", "Order is not pending");
      }

      const tickets = await issueTickets(
        client,
        orderId,
        order.event_id,
        user.email,
        user.name,
        items.rows,
      );

      const org = await client.query<{ org_id: string }>(
        `SELECT org_id FROM events WHERE id = $1`,
        [order.event_id],
      );
      await client.query(
        `INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents)
         VALUES ($1,$2,$3,'payment',$4)`,
        [newId(), org.rows[0].org_id, orderId, order.total_cents],
      );

      const paidOrder = (await loadOrder(client, orderId))!;
      const eventMeta = await client.query<{ team_id: string | null }>(
        `SELECT team_id FROM events WHERE id = $1`,
        [order.event_id],
      );
      const actionId = `order.paid:${orderId}`;
      await enqueueWebhookEvent(client, {
        orgId: org.rows[0].org_id,
        eventType: "order.paid",
        deliveryKey: actionId,
        eventTeamId: eventMeta.rows[0]?.team_id ?? null,
        payload: {
          id: actionId,
          type: "order.paid",
          created_at: new Date().toISOString(),
          data: {
            order: serializeOrder(paidOrder),
            tickets: tickets.map((t) => {
              const s = serializeTicket(t);
              const { code: _c, ...rest } = s;
              return rest;
            }),
          },
        },
      });

      await client.query("COMMIT");
      const updated = (await loadOrder(app.db, orderId))!;
      return reply.status(200).send({
        order: serializeOrder(updated),
        tickets: tickets.map(serializeTicket),
      });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  app.post("/api/orders/:orderId/cancel", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orderId } = req.params as { orderId: string };

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<OrderRow>(
        `SELECT * FROM orders WHERE id = $1 FOR UPDATE`,
        [orderId],
      );
      let order = locked.rows[0];
      if (!order) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      await assertBuyerOrOrgAuthz(client, order, user.id, "cancel");
      order = await expireIfNeeded(app, client, order);

      if (order.status !== "pending") {
        await client.query("COMMIT");
        throw new AppError(409, "invalid_order_state", "Order is not pending");
      }

      const items = await client.query<{
        ticket_type_id: string;
        quantity: number;
      }>(
        `SELECT ticket_type_id, quantity FROM order_items WHERE order_id = $1`,
        [orderId],
      );
      await client.query(
        `UPDATE orders SET status = 'cancelled' WHERE id = $1`,
        [orderId],
      );
      for (const item of items.rows) {
        await promoteWaitlistUnits(
          app,
          client,
          item.ticket_type_id,
          item.quantity,
        );
      }
      await client.query("COMMIT");
      const updated = (await loadOrder(app.db, orderId))!;
      return reply.status(200).send({ order: serializeOrder(updated) });
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  });

  app.get("/api/orders/:orderId", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orderId } = req.params as { orderId: string };
    let order = await loadOrder(app.db, orderId);
    if (!order) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    order = await expireIfNeeded(app, app.db, order);
    await assertBuyerOrOrgAuthz(app.db, order, user.id, "get");
    const tickets = await loadTicketsForOrder(app.db, orderId);
    return reply.status(200).send({
      order: serializeOrder(order),
      tickets: tickets.map(serializeTicket),
    });
  });

  app.get("/api/me/orders", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [user.id];
    let where = "user_id = $1";
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (created_at, id) > ($2::timestamptz, $3)`;
    }
    params.push(limit + 1);
    const result = await app.db.query<OrderRow>(
      `SELECT *, ${cursorTsSql("created_at")} AS cursor_ts
       FROM orders WHERE ${where}
       ORDER BY created_at ASC, id ASC LIMIT $${params.length}`,
      params,
    );
    const page = result.rows.slice(0, limit);
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts!,
            id: page[page.length - 1].id,
          })
        : null;
    return reply.status(200).send({
      items: page.map(serializeOrder),
      next_cursor: next,
    });
  });

  app.get("/api/me/tickets", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [user.email];
    let where = "holder_email = $1";
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (created_at, id) > ($2::timestamptz, $3)`;
    }
    params.push(limit + 1);
    const result = await app.db.query<TicketRow>(
      `SELECT *, ${cursorTsSql("created_at")} AS cursor_ts
       FROM tickets WHERE ${where}
       ORDER BY created_at ASC, id ASC LIMIT $${params.length}`,
      params,
    );
    const page = result.rows.slice(0, limit);
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts!,
            id: page[page.length - 1].id,
          })
        : null;
    return reply.status(200).send({
      items: page.map(serializeTicket),
      next_cursor: next,
    });
  });

  app.get("/api/orgs/:orgId/orders", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    const membership = await requireStaffOrOwner(app.db, orgId, user.id);
    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [orgId];
    const vis = await visibleEventsSql(app.db, membership, "e", 2);
    params.push(...vis.params);
    let where = `e.org_id = $1 AND (${vis.sql})`;
    let n = params.length;
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (o.created_at, o.id) > ($${n + 1}::timestamptz, $${n + 2})`;
      n += 2;
    }
    params.push(limit + 1);
    const result = await app.db.query<OrderRow>(
      `SELECT o.*, ${cursorTsSql("o.created_at")} AS cursor_ts
       FROM orders o
       JOIN events e ON e.id = o.event_id
       WHERE ${where}
       ORDER BY o.created_at ASC, o.id ASC
       LIMIT $${params.length}`,
      params,
    );
    const page = result.rows.slice(0, limit);
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts!,
            id: page[page.length - 1].id,
          })
        : null;
    return reply.status(200).send({
      items: page.map(serializeOrder),
      next_cursor: next,
    });
  });
}
