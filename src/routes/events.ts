import type { FastifyInstance } from "fastify";
import { userFromBearer } from "../auth/session.js";
import { remainingForTicketType, soldPlusHeld } from "../events/remaining.js";
import { AppError } from "../errors.js";
import { newId } from "../ids.js";
import {
  requireMembership,
  requireOwner,
  requireStaffOrOwner,
} from "../orgs/access.js";
import {
  coversTeam,
  leadsEvent,
  requireVisibleEvent,
  visibleEventsSql,
} from "../orgs/teams-access.js";
import {
  cursorTsSql,
  encodeCursor,
  parsePagination,
} from "../pagination.js";
import {
  assertEndsAfterStarts,
  assertIanaZone,
  localToUtc,
} from "../time/local.js";
import {
  rejectUnknownFields,
  requireInt,
  requireObject,
  requireString,
} from "../validate.js";
import { enqueueWebhookEvent } from "../webhooks/outbox.js";

type EventRow = {
  id: string;
  org_id: string;
  title: string;
  description: string;
  timezone: string;
  starts_at_local: string;
  ends_at_local: string;
  starts_at: Date | string;
  ends_at: Date | string;
  status: "draft" | "published" | "cancelled";
  cover_bytes: Buffer | null;
  team_id: string | null;
  created_at: Date | string;
  cursor_ts?: string;
};

type TicketTypeRow = {
  id: string;
  event_id: string;
  name: string;
  price_cents: number;
  quantity: number;
  max_per_order: number;
  sales_start: Date | string | null;
  sales_end: Date | string | null;
  created_at: Date | string;
};

function toIsoZ(value: Date | string): string {
  const d = value instanceof Date ? value : new Date(value);
  return d.toISOString();
}

function coverUrl(row: EventRow): string | null {
  return row.cover_bytes ? `/api/events/${row.id}/cover` : null;
}

function serializeEvent(row: EventRow) {
  return {
    id: row.id,
    org_id: row.org_id,
    title: row.title,
    description: row.description,
    timezone: row.timezone,
    starts_at_local: row.starts_at_local,
    ends_at_local: row.ends_at_local,
    starts_at: toIsoZ(row.starts_at),
    ends_at: toIsoZ(row.ends_at),
    status: row.status,
    cover_url: coverUrl(row),
    team_id: row.team_id,
  };
}

async function serializeTicketType(
  app: FastifyInstance,
  row: TicketTypeRow,
) {
  const remaining = await remainingForTicketType(
    app.db,
    row.id,
    row.quantity,
  );
  return {
    id: row.id,
    event_id: row.event_id,
    name: row.name,
    price_cents: row.price_cents,
    quantity: row.quantity,
    max_per_order: row.max_per_order,
    sales_start: row.sales_start ? toIsoZ(row.sales_start) : null,
    sales_end: row.sales_end ? toIsoZ(row.sales_end) : null,
    remaining,
  };
}

async function loadEvent(
  app: FastifyInstance,
  eventId: string,
): Promise<EventRow | null> {
  const result = await app.db.query<EventRow>(
    `SELECT id, org_id, title, description, timezone,
            starts_at_local, ends_at_local, starts_at, ends_at,
            status, cover_bytes, team_id, created_at
     FROM events WHERE id = $1`,
    [eventId],
  );
  return result.rows[0] ?? null;
}

function optionalUtcTimestamp(
  body: Record<string, unknown>,
  field: string,
): string | null | undefined {
  if (!(field in body)) return undefined;
  const value = body[field];
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new AppError(400, "validation_error", `${field} is invalid`);
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new AppError(400, "validation_error", `${field} is invalid`);
  }
  return d.toISOString();
}

export async function registerEventRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post("/api/orgs/:orgId/events", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    const membership = await requireStaffOrOwner(app.db, orgId, user.id);

    const body = requireObject(req.body);
    rejectUnknownFields(body, [
      "title",
      "description",
      "timezone",
      "starts_at_local",
      "ends_at_local",
      "team_id",
    ]);
    const title = requireString(body, "title", { min: 1, max: 500 });
    const description = requireString(body, "description", {
      min: 0,
      max: 20_000,
    });
    const timezone = requireString(body, "timezone", { min: 1, max: 100 });
    const startsAtLocal = requireString(body, "starts_at_local", {
      min: 1,
      max: 40,
    });
    const endsAtLocal = requireString(body, "ends_at_local", {
      min: 1,
      max: 40,
    });

    let teamId: string | null = null;
    if ("team_id" in body) {
      if (body.team_id === null) {
        teamId = null;
      } else {
        teamId = requireString(body, "team_id", { min: 1, max: 128 });
        const team = await app.db.query(
          `SELECT 1 FROM teams WHERE id = $1 AND org_id = $2`,
          [teamId, orgId],
        );
        if ((team.rowCount ?? 0) === 0) {
          throw new AppError(404, "not_found", "Resource not found");
        }
      }
    }
    if (!(await coversTeam(app.db, membership, teamId))) {
      throw new AppError(403, "forbidden", "Forbidden");
    }

    assertIanaZone(timezone);
    const starts = localToUtc(startsAtLocal, timezone);
    const ends = localToUtc(endsAtLocal, timezone);
    assertEndsAfterStarts(starts.utcIso, ends.utcIso);

    const id = newId();
    await app.db.query(
      `INSERT INTO events (
         id, org_id, title, description, timezone,
         starts_at_local, ends_at_local, starts_at, ends_at, status, team_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft',$10)`,
      [
        id,
        orgId,
        title,
        description,
        timezone,
        starts.local,
        ends.local,
        starts.utcIso,
        ends.utcIso,
        teamId,
      ],
    );

    const event = await loadEvent(app, id);
    return reply.status(201).send({ event: serializeEvent(event!) });
  });

  app.get("/api/orgs/:orgId/events", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    const membership = await requireMembership(app.db, orgId, user.id);

    const { limit, cursor } = parsePagination(
      req.query as Record<string, unknown>,
    );
    const params: unknown[] = [orgId];
    const vis = await visibleEventsSql(app.db, membership, "e", 2);
    params.push(...vis.params);
    let where = `e.org_id = $1 AND (${vis.sql})`;
    let paramN = params.length;
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where += ` AND (e.created_at, e.id) > ($${paramN + 1}::timestamptz, $${paramN + 2}::text)`;
      paramN += 2;
    }
    params.push(limit + 1);

    const result = await app.db.query<EventRow>(
      `SELECT e.id, e.org_id, e.title, e.description, e.timezone,
              e.starts_at_local, e.ends_at_local, e.starts_at, e.ends_at,
              e.status, e.cover_bytes, e.team_id, e.created_at,
              ${cursorTsSql("e.created_at")} AS cursor_ts
       FROM events e
       WHERE ${where}
       ORDER BY e.created_at ASC, e.id ASC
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
      items: page.map(serializeEvent),
      next_cursor: next,
    });
  });

  app.get("/api/orgs/:orgId/events/:eventId", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, eventId } = req.params as {
      orgId: string;
      eventId: string;
    };
    const membership = await requireMembership(app.db, orgId, user.id);

    const event = await loadEvent(app, eventId);
    if (!event || event.org_id !== orgId) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    await requireVisibleEvent(app.db, membership, event.team_id);

    const types = await app.db.query<TicketTypeRow>(
      `SELECT * FROM ticket_types WHERE event_id = $1
       ORDER BY created_at ASC, id ASC`,
      [eventId],
    );
    const ticket_types = [];
    for (const row of types.rows) {
      ticket_types.push(await serializeTicketType(app, row));
    }
    return reply
      .status(200)
      .send({ event: serializeEvent(event), ticket_types });
  });

  app.patch("/api/orgs/:orgId/events/:eventId", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, eventId } = req.params as {
      orgId: string;
      eventId: string;
    };
    const membership = await requireStaffOrOwner(app.db, orgId, user.id);

    const event = await loadEvent(app, eventId);
    if (!event || event.org_id !== orgId) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    await requireVisibleEvent(app.db, membership, event.team_id);
    if (event.status === "cancelled") {
      throw new AppError(409, "event_cancelled", "Event is cancelled");
    }

    const body = requireObject(req.body);
    rejectUnknownFields(body, [
      "title",
      "description",
      "timezone",
      "starts_at_local",
      "ends_at_local",
      "team_id",
    ]);
    let title = event.title;
    let description = event.description;
    let timezone = event.timezone;
    let startsAtLocal = event.starts_at_local;
    let endsAtLocal = event.ends_at_local;
    let teamId = event.team_id;

    if ("title" in body) {
      title = requireString(body, "title", { min: 1, max: 500 });
    }
    if ("description" in body) {
      description = requireString(body, "description", {
        min: 0,
        max: 20_000,
      });
    }
    if ("timezone" in body) {
      timezone = requireString(body, "timezone", { min: 1, max: 100 });
      assertIanaZone(timezone);
    }
    if ("starts_at_local" in body) {
      startsAtLocal = requireString(body, "starts_at_local", {
        min: 1,
        max: 40,
      });
    }
    if ("ends_at_local" in body) {
      endsAtLocal = requireString(body, "ends_at_local", { min: 1, max: 40 });
    }
    if ("team_id" in body) {
      if (body.team_id === null) {
        teamId = null;
      } else {
        teamId = requireString(body, "team_id", { min: 1, max: 128 });
        const team = await app.db.query(
          `SELECT 1 FROM teams WHERE id = $1 AND org_id = $2`,
          [teamId, orgId],
        );
        if ((team.rowCount ?? 0) === 0) {
          throw new AppError(404, "not_found", "Resource not found");
        }
      }
      if (teamId !== event.team_id) {
        if (membership.role !== "owner") {
          const leadsCurrent = await leadsEvent(
            app.db,
            orgId,
            user.id,
            event.team_id,
          );
          const leadsNew =
            teamId === null
              ? false
              : await leadsEvent(app.db, orgId, user.id, teamId);
          if (teamId === null || !leadsCurrent || !leadsNew) {
            throw new AppError(403, "forbidden", "Forbidden");
          }
        }
      }
    }

    const starts = localToUtc(startsAtLocal, timezone);
    const ends = localToUtc(endsAtLocal, timezone);
    assertEndsAfterStarts(starts.utcIso, ends.utcIso);

    await app.db.query(
      `UPDATE events SET
         title = $1, description = $2, timezone = $3,
         starts_at_local = $4, ends_at_local = $5,
         starts_at = $6, ends_at = $7, team_id = $8
       WHERE id = $9`,
      [
        title,
        description,
        timezone,
        starts.local,
        ends.local,
        starts.utcIso,
        ends.utcIso,
        teamId,
        eventId,
      ],
    );
    const updated = await loadEvent(app, eventId);
    return reply.status(200).send({ event: serializeEvent(updated!) });
  });

  app.post("/api/orgs/:orgId/events/:eventId/publish", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, eventId } = req.params as {
      orgId: string;
      eventId: string;
    };
    const membership = await requireStaffOrOwner(app.db, orgId, user.id);

    const event = await loadEvent(app, eventId);
    if (!event || event.org_id !== orgId) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    await requireVisibleEvent(app.db, membership, event.team_id);
    if (event.status === "cancelled") {
      throw new AppError(409, "event_cancelled", "Event is cancelled");
    }
    if (event.status === "published") {
      return reply.status(200).send({ event: serializeEvent(event) });
    }

    const count = await app.db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM ticket_types WHERE event_id = $1`,
      [eventId],
    );
    if (Number.parseInt(count.rows[0].n, 10) < 1) {
      throw new AppError(
        409,
        "no_ticket_types",
        "Event needs at least one ticket type",
      );
    }

    await app.db.query(
      `UPDATE events SET status = 'published' WHERE id = $1`,
      [eventId],
    );
    const updated = await loadEvent(app, eventId);
    return reply.status(200).send({ event: serializeEvent(updated!) });
  });

  app.post("/api/orgs/:orgId/events/:eventId/cancel", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId, eventId } = req.params as {
      orgId: string;
      eventId: string;
    };
    await requireOwner(app.db, orgId, user.id);

    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<EventRow>(
        `SELECT id, org_id, title, description, timezone,
                starts_at_local, ends_at_local, starts_at, ends_at,
                status, cover_bytes, team_id, created_at
         FROM events WHERE id = $1 FOR UPDATE`,
        [eventId],
      );
      const event = locked.rows[0];
      if (!event || event.org_id !== orgId) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      if (event.status === "cancelled") {
        throw new AppError(409, "event_cancelled", "Event is cancelled");
      }

      // Lock paid orders, then sum prices of tickets that will be newly voided.
      await client.query(
        `SELECT id FROM orders
         WHERE event_id = $1 AND status IN ('paid', 'partially_refunded')
         ORDER BY id ASC FOR UPDATE`,
        [eventId],
      );
      const refundable = await client.query<{
        order_id: string;
        amount: string;
      }>(
        `SELECT o.id AS order_id,
                COALESCE(SUM(oi.unit_price_cents), 0)::text AS amount
         FROM orders o
         JOIN tickets t ON t.order_id = o.id
         JOIN order_items oi
           ON oi.order_id = o.id AND oi.ticket_type_id = t.ticket_type_id
         WHERE o.event_id = $1
           AND o.status IN ('paid', 'partially_refunded')
           AND t.status <> 'void'
         GROUP BY o.id
         ORDER BY o.id ASC`,
        [eventId],
      );

      await client.query(
        `UPDATE tickets SET status = 'void'
         WHERE event_id = $1 AND status <> 'void'`,
        [eventId],
      );

      for (const row of refundable.rows) {
        const amount = Number.parseInt(row.amount, 10);
        await client.query(
          `UPDATE orders SET status = 'refunded' WHERE id = $1`,
          [row.order_id],
        );
        if (amount > 0) {
          const refundId = newId();
          await client.query(
            `INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents)
             VALUES ($1,$2,$3,'refund',$4)`,
            [refundId, orgId, row.order_id, amount],
          );
          await enqueueWebhookEvent(client, {
            orgId,
            eventType: "order.refunded",
            deliveryKey: `order.refunded:${row.order_id}:cancel:${eventId}`,
            eventTeamId: event.team_id,
            payload: {
              id: `order.refunded:${row.order_id}:cancel:${eventId}`,
              type: "order.refunded",
              created_at: new Date().toISOString(),
              data: {
                order_id: row.order_id,
                amount_cents: amount,
                reason: "event_cancelled",
              },
            },
          });
        }
      }

      await client.query(
        `UPDATE orders SET status = 'cancelled'
         WHERE event_id = $1 AND status = 'pending'`,
        [eventId],
      );
      // Event cancel clears waitlist with no promotions (R29 exception).
      await client.query(
        `DELETE FROM waitlist_entries
         WHERE ticket_type_id IN (
           SELECT id FROM ticket_types WHERE event_id = $1
         )`,
        [eventId],
      );
      await client.query(
        `UPDATE events SET status = 'cancelled' WHERE id = $1`,
        [eventId],
      );

      await enqueueWebhookEvent(client, {
        orgId,
        eventType: "event.cancelled",
        deliveryKey: `event.cancelled:${eventId}`,
        eventTeamId: event.team_id,
        payload: {
          id: `event.cancelled:${eventId}`,
          type: "event.cancelled",
          created_at: new Date().toISOString(),
          data: { event: serializeEvent(event) },
        },
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    const updated = await loadEvent(app, eventId);
    return reply.status(200).send({ event: serializeEvent(updated!) });
  });

  app.post(
    "/api/orgs/:orgId/events/:eventId/ticket-types",
    async (req, reply) => {
      const user = await userFromBearer(app.db, req.headers.authorization);
      const { orgId, eventId } = req.params as {
        orgId: string;
        eventId: string;
      };
      const membership = await requireStaffOrOwner(app.db, orgId, user.id);

      const event = await loadEvent(app, eventId);
      if (!event || event.org_id !== orgId) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      await requireVisibleEvent(app.db, membership, event.team_id);
      if (event.status === "cancelled") {
        throw new AppError(409, "event_cancelled", "Event is cancelled");
      }

      const body = requireObject(req.body);
      rejectUnknownFields(body, [
        "name",
        "price_cents",
        "quantity",
        "max_per_order",
        "sales_start",
        "sales_end",
      ]);
      const name = requireString(body, "name", { min: 1, max: 200 });
      const price_cents = requireInt(body, "price_cents", {
        min: 0,
        max: 100_000_000,
      })!;
      const quantity = requireInt(body, "quantity", {
        min: 1,
        max: 1_000_000,
      })!;
      const max_per_order =
        requireInt(body, "max_per_order", {
          min: 1,
          max: 1000,
          required: false,
        }) ?? 10;
      const sales_start = optionalUtcTimestamp(body, "sales_start") ?? null;
      const sales_end = optionalUtcTimestamp(body, "sales_end") ?? null;

      const id = newId();
      await app.db.query(
        `INSERT INTO ticket_types (
           id, event_id, name, price_cents, quantity, max_per_order,
           sales_start, sales_end
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          id,
          eventId,
          name,
          price_cents,
          quantity,
          max_per_order,
          sales_start,
          sales_end,
        ],
      );
      const row = await app.db.query<TicketTypeRow>(
        `SELECT * FROM ticket_types WHERE id = $1`,
        [id],
      );
      return reply
        .status(201)
        .send({ ticket_type: await serializeTicketType(app, row.rows[0]) });
    },
  );

  app.patch(
    "/api/orgs/:orgId/events/:eventId/ticket-types/:ttId",
    async (req, reply) => {
      const user = await userFromBearer(app.db, req.headers.authorization);
      const { orgId, eventId, ttId } = req.params as {
        orgId: string;
        eventId: string;
        ttId: string;
      };
      const membership = await requireStaffOrOwner(app.db, orgId, user.id);

      const event = await loadEvent(app, eventId);
      if (!event || event.org_id !== orgId) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      await requireVisibleEvent(app.db, membership, event.team_id);
      if (event.status === "cancelled") {
        throw new AppError(409, "event_cancelled", "Event is cancelled");
      }

      const existing = await app.db.query<TicketTypeRow>(
        `SELECT * FROM ticket_types WHERE id = $1 AND event_id = $2`,
        [ttId, eventId],
      );
      const row = existing.rows[0];
      if (!row) {
        throw new AppError(404, "not_found", "Resource not found");
      }

      const body = requireObject(req.body);
      rejectUnknownFields(body, [
        "name",
        "price_cents",
        "quantity",
        "max_per_order",
        "sales_start",
        "sales_end",
      ]);
      let name = row.name;
      let price_cents = row.price_cents;
      let quantity = row.quantity;
      let max_per_order = row.max_per_order;
      let sales_start = row.sales_start ? toIsoZ(row.sales_start) : null;
      let sales_end = row.sales_end ? toIsoZ(row.sales_end) : null;

      if ("name" in body) {
        name = requireString(body, "name", { min: 1, max: 200 });
      }
      if ("price_cents" in body) {
        price_cents = requireInt(body, "price_cents", {
          min: 0,
          max: 100_000_000,
        })!;
      }
      if ("quantity" in body) {
        quantity = requireInt(body, "quantity", {
          min: 1,
          max: 1_000_000,
        })!;
        const used = await soldPlusHeld(app.db, ttId);
        if (quantity < used) {
          throw new AppError(
            409,
            "quantity_below_sold",
            "quantity is below sold plus held",
          );
        }
      }
      if ("max_per_order" in body) {
        max_per_order = requireInt(body, "max_per_order", {
          min: 1,
          max: 1000,
        })!;
      }
      if ("sales_start" in body) {
        sales_start = optionalUtcTimestamp(body, "sales_start") ?? null;
      }
      if ("sales_end" in body) {
        sales_end = optionalUtcTimestamp(body, "sales_end") ?? null;
      }

      await app.db.query(
        `UPDATE ticket_types SET
           name = $1, price_cents = $2, quantity = $3, max_per_order = $4,
           sales_start = $5, sales_end = $6
         WHERE id = $7`,
        [
          name,
          price_cents,
          quantity,
          max_per_order,
          sales_start,
          sales_end,
          ttId,
        ],
      );
      const updated = await app.db.query<TicketTypeRow>(
        `SELECT * FROM ticket_types WHERE id = $1`,
        [ttId],
      );
      return reply.status(200).send({
        ticket_type: await serializeTicketType(app, updated.rows[0]),
      });
    },
  );

  app.get("/api/events", async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    const { limit, cursor } = parsePagination(query);
    const orgSlug =
      typeof query.org === "string" && query.org.length > 0
        ? query.org
        : null;

    const params: unknown[] = [];
    const whereParts = [`e.status = 'published'`];
    if (orgSlug) {
      params.push(orgSlug);
      whereParts.push(`o.slug = $${params.length}`);
    }
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      whereParts.push(
        `(e.created_at, e.id) > ($${params.length - 1}::timestamptz, $${params.length}::text)`,
      );
    }
    params.push(limit + 1);

    const result = await app.db.query<EventRow>(
      `SELECT e.id, e.org_id, e.title, e.description, e.timezone,
              e.starts_at_local, e.ends_at_local, e.starts_at, e.ends_at,
              e.status, e.cover_bytes, e.created_at,
              ${cursorTsSql("e.created_at")} AS cursor_ts
       FROM events e
       JOIN organizations o ON o.id = e.org_id
       WHERE ${whereParts.join(" AND ")}
       ORDER BY e.created_at ASC, e.id ASC
       LIMIT $${params.length}`,
      params,
    );

    // Unknown org slug → empty list (join yields no rows).
    const page = result.rows.slice(0, limit);
    const next =
      result.rows.length > limit
        ? encodeCursor({
            createdAt: page[page.length - 1].cursor_ts!,
            id: page[page.length - 1].id,
          })
        : null;

    return reply.status(200).send({
      items: page.map(serializeEvent),
      next_cursor: next,
    });
  });

  app.get("/api/events/:eventId", async (req, reply) => {
    const { eventId } = req.params as { eventId: string };
    const event = await loadEvent(app, eventId);
    if (!event || event.status !== "published") {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const types = await app.db.query<TicketTypeRow>(
      `SELECT * FROM ticket_types WHERE event_id = $1
       ORDER BY created_at ASC, id ASC`,
      [eventId],
    );
    const ticket_types = [];
    for (const row of types.rows) {
      ticket_types.push(await serializeTicketType(app, row));
    }
    return reply
      .status(200)
      .send({ event: serializeEvent(event), ticket_types });
  });
}
