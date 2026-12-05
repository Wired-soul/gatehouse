import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import type { FastifyInstance } from "fastify";
import { remainingForTicketType } from "../events/remaining.js";
import { newId } from "../ids.js";
import { enqueueWebhookEvent } from "../webhooks/outbox.js";

/**
 * Promote up to `units` waitlist entries for a ticket type.
 * Must run inside an open transaction that already holds FOR UPDATE on the type.
 */
export async function promoteWaitlistUnits(
  app: FastifyInstance,
  client: PoolClient,
  ticketTypeId: string,
  units: number,
): Promise<void> {
  for (let u = 0; u < units; u++) {
    const tt = await client.query<{
      id: string;
      event_id: string;
      quantity: number;
      price_cents: number;
    }>(`SELECT id, event_id, quantity, price_cents FROM ticket_types WHERE id = $1`, [
      ticketTypeId,
    ]);
    const type = tt.rows[0];
    if (!type) return;
    const remaining = await remainingForTicketType(
      client,
      type.id,
      type.quantity,
    );
    if (remaining < 1) return;

    const next = await client.query<{ user_id: string }>(
      `SELECT user_id FROM waitlist_entries
       WHERE ticket_type_id = $1
       ORDER BY created_at ASC, user_id ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [ticketTypeId],
    );
    const userId = next.rows[0]?.user_id;
    if (!userId) return;

    const user = await client.query<{ email: string; name: string }>(
      `SELECT email::text AS email, name FROM users WHERE id = $1`,
      [userId],
    );
    const orderId = newId();
    const free = type.price_cents === 0;
    const expiresAt = free
      ? null
      : new Date(Date.now() + app.config.orderHoldSeconds * 1000).toISOString();

    await client.query(
      `INSERT INTO orders (id, user_id, event_id, status, total_cents, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        orderId,
        userId,
        type.event_id,
        free ? "paid" : "pending",
        type.price_cents,
        expiresAt,
      ],
    );
    await client.query(
      `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents)
       VALUES ($1,$2,1,$3)`,
      [orderId, ticketTypeId, type.price_cents],
    );
    if (free) {
      await client.query(
        `INSERT INTO tickets (
           id, order_id, ticket_type_id, event_id, holder_email, holder_name, code, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'valid')`,
        [
          newId(),
          orderId,
          ticketTypeId,
          type.event_id,
          user.rows[0].email,
          user.rows[0].name,
          randomBytes(32).toString("hex"),
        ],
      );
    }
    await client.query(
      `DELETE FROM waitlist_entries WHERE ticket_type_id = $1 AND user_id = $2`,
      [ticketTypeId, userId],
    );

    const event = await client.query<{
      org_id: string;
      team_id: string | null;
    }>(`SELECT org_id, team_id FROM events WHERE id = $1`, [type.event_id]);
    if (event.rows[0]) {
      await enqueueWebhookEvent(client, {
        orgId: event.rows[0].org_id,
        eventType: "waitlist.promoted",
        deliveryKey: `waitlist.promoted:${orderId}`,
        eventTeamId: event.rows[0].team_id,
        payload: {
          id: `waitlist.promoted:${orderId}`,
          type: "waitlist.promoted",
          created_at: new Date().toISOString(),
          data: {
            order_id: orderId,
            user_id: userId,
            ticket_type_id: ticketTypeId,
            event_id: type.event_id,
          },
        },
      });
    }
  }
}
