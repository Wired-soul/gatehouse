import type { PoolClient } from "pg";
import type { Db } from "../db.js";

/** remaining = quantity − sold − held (pending order lines). */
export async function remainingForTicketType(
  db: Db | PoolClient,
  ticketTypeId: string,
  quantity: number,
): Promise<number> {
  const sold = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM tickets
     WHERE ticket_type_id = $1 AND status IN ('valid', 'checked_in')`,
    [ticketTypeId],
  );
  const held = await db.query<{ n: string }>(
    `SELECT COALESCE(SUM(oi.quantity), 0)::text AS n
     FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE oi.ticket_type_id = $1
       AND o.status = 'pending'
       AND (o.expires_at IS NULL OR o.expires_at > now())`,
    [ticketTypeId],
  );
  const soldN = Number.parseInt(sold.rows[0]?.n ?? "0", 10);
  const heldN = Number.parseInt(held.rows[0]?.n ?? "0", 10);
  return quantity - soldN - heldN;
}

export async function soldPlusHeld(
  db: Db | PoolClient,
  ticketTypeId: string,
): Promise<number> {
  const sold = await db.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM tickets
     WHERE ticket_type_id = $1 AND status IN ('valid', 'checked_in')`,
    [ticketTypeId],
  );
  const held = await db.query<{ n: string }>(
    `SELECT COALESCE(SUM(oi.quantity), 0)::text AS n
     FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE oi.ticket_type_id = $1
       AND o.status = 'pending'
       AND (o.expires_at IS NULL OR o.expires_at > now())`,
    [ticketTypeId],
  );
  return (
    Number.parseInt(sold.rows[0]?.n ?? "0", 10) +
    Number.parseInt(held.rows[0]?.n ?? "0", 10)
  );
}
