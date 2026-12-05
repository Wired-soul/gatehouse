import type { FastifyInstance } from "fastify";
import { promoteWaitlistUnits } from "./promote.js";

/** Lazy + sweeper: expire due pending orders and promote waitlist per released unit. */
export async function sweepExpiredOrders(app: FastifyInstance): Promise<number> {
  const due = await app.db.query<{ id: string }>(
    `SELECT id FROM orders
     WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= now()
     ORDER BY expires_at ASC
     LIMIT 100`,
  );
  let n = 0;
  for (const row of due.rows) {
    const client = await app.db.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<{
        id: string;
        status: string;
        expires_at: Date | string | null;
      }>(`SELECT id, status, expires_at FROM orders WHERE id = $1 FOR UPDATE`, [
        row.id,
      ]);
      const order = locked.rows[0];
      if (
        !order ||
        order.status !== "pending" ||
        !order.expires_at ||
        new Date(order.expires_at).getTime() > Date.now()
      ) {
        await client.query("COMMIT");
        continue;
      }
      const items = await client.query<{
        ticket_type_id: string;
        quantity: number;
      }>(`SELECT ticket_type_id, quantity FROM order_items WHERE order_id = $1`, [
        order.id,
      ]);
      await client.query(
        `UPDATE orders SET status = 'expired' WHERE id = $1 AND status = 'pending'`,
        [order.id],
      );
      for (const item of items.rows) {
        await promoteWaitlistUnits(app, client, item.ticket_type_id, item.quantity);
      }
      await client.query("COMMIT");
      n += 1;
    } catch (err) {
      await client.query("ROLLBACK");
      app.log?.error?.({ err, orderId: row.id }, "expire sweep failed");
    } finally {
      client.release();
    }
  }
  return n;
}

export function startExpirySweeper(app: FastifyInstance): NodeJS.Timeout {
  return setInterval(() => {
    void sweepExpiredOrders(app);
  }, 2_000);
}
