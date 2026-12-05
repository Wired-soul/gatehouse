import type { PoolClient } from "pg";
import { newId } from "../ids.js";

/**
 * Enqueue one pending delivery per matching org webhook.
 * No network I/O — worker delivers later. Unique (webhook_id, delivery_key).
 */
export async function enqueueWebhookEvent(
  client: PoolClient,
  opts: {
    orgId: string;
    eventType: string;
    deliveryKey: string;
    payload: unknown;
    /** When set, only owner webhooks + lead webhooks for leads who lead this team. */
    eventTeamId?: string | null;
  },
): Promise<void> {
  const hooks = await client.query<{
    id: string;
    event_types: string[];
    owner_user_id: string | null;
  }>(
    `SELECT id, event_types, owner_user_id FROM webhooks WHERE org_id = $1`,
    [opts.orgId],
  );

  for (const hook of hooks.rows) {
    if (!hook.event_types.includes(opts.eventType)) continue;

    if (hook.owner_user_id) {
      if (opts.eventTeamId == null) continue;
      const leads = await client.query<{ ok: boolean }>(
        `WITH RECURSIVE sub AS (
           SELECT t.id
           FROM teams t
           JOIN team_members tm ON tm.team_id = t.id
           WHERE t.org_id = $1 AND tm.user_id = $2 AND tm.role = 'lead'
           UNION ALL
           SELECT c.id FROM teams c JOIN sub ON c.parent_team_id = sub.id
         )
         SELECT EXISTS(SELECT 1 FROM sub WHERE id = $3) AS ok`,
        [opts.orgId, hook.owner_user_id, opts.eventTeamId],
      );
      if (!leads.rows[0]?.ok) continue;
    }

    await client.query(
      `INSERT INTO webhook_deliveries (
         id, webhook_id, delivery_key, event_type, payload, status, next_attempt_at
       ) VALUES ($1,$2,$3,$4,$5,'pending', now())
       ON CONFLICT (webhook_id, delivery_key) DO NOTHING`,
      [
        newId(),
        hook.id,
        opts.deliveryKey,
        opts.eventType,
        JSON.stringify(opts.payload),
      ],
    );
  }
}
