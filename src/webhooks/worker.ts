import http from "node:http";
import https from "node:https";
import type { FastifyInstance } from "fastify";
import { newId } from "../ids.js";
import { signWebhookPayload } from "./sign.js";
import { resolveWebhookUrl } from "./url-rules.js";

type DeliveryRow = {
  id: string;
  webhook_id: string;
  delivery_key: string;
  event_type: string;
  payload: unknown;
  attempt_count: number;
  url: string;
  secret: string;
};

async function postOnce(
  resolved: { href: string; address: string; family: 4 | 6 },
  headers: Record<string, string>,
  body: string,
): Promise<{ statusCode: number | null }> {
  const url = new URL(resolved.href);
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: resolved.address,
        servername: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: {
          ...headers,
          Host: url.host,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        timeout: 5000,
        // Never follow redirects: treat 3xx as failure via status check.
      },
      (res) => {
        res.resume();
        resolve({ statusCode: res.statusCode ?? null });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ statusCode: null });
    });
    req.on("error", () => resolve({ statusCode: null }));
    req.write(body);
    req.end();
  });
}

export async function processOneDelivery(
  app: FastifyInstance,
): Promise<boolean> {
  const client = await app.db.connect();
  let claimed: DeliveryRow | null = null;
  try {
    await client.query("BEGIN");
    const row = await client.query<DeliveryRow>(
      `SELECT d.id, d.webhook_id, d.delivery_key, d.event_type, d.payload,
              d.attempt_count, w.url, w.secret
       FROM webhook_deliveries d
       JOIN webhooks w ON w.id = d.webhook_id
       WHERE d.status = 'pending'
         AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= now())
       ORDER BY d.next_attempt_at ASC NULLS FIRST, d.created_at ASC
       FOR UPDATE OF d SKIP LOCKED
       LIMIT 1`,
    );
    claimed = row.rows[0] ?? null;
    if (!claimed) {
      await client.query("COMMIT");
      return false;
    }
    await client.query(
      `UPDATE webhook_deliveries
       SET attempt_count = attempt_count + 1, next_attempt_at = now() + interval '1 hour'
       WHERE id = $1`,
      [claimed.id],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const attempt = (claimed.attempt_count ?? 0) + 1;
  const rawBody = JSON.stringify(claimed.payload);
  const ts = Math.floor(Date.now() / 1000);
  let statusCode: number | null = null;
  try {
    const resolved = await resolveWebhookUrl(
      claimed.url,
      app.config.webhookAllowedHosts,
    );
    const sig = signWebhookPayload(claimed.secret, ts, rawBody);
    const res = await postOnce(
      resolved,
      {
        "X-Gatehouse-Timestamp": String(ts),
        "X-Gatehouse-Signature": sig,
      },
      rawBody,
    );
    statusCode = res.statusCode;
  } catch {
    statusCode = null;
  }

  const ok =
    statusCode !== null && statusCode >= 200 && statusCode < 300;

  const client2 = await app.db.connect();
  try {
    await client2.query("BEGIN");
    await client2.query(
      `INSERT INTO webhook_delivery_attempts (id, delivery_id, webhook_id, status_code)
       VALUES ($1,$2,$3,$4)`,
      [newId(), claimed.id, claimed.webhook_id, statusCode],
    );
    if (ok) {
      await client2.query(
        `UPDATE webhook_deliveries
         SET status = 'delivered', last_status_code = $2, next_attempt_at = NULL
         WHERE id = $1`,
        [claimed.id, statusCode],
      );
    } else if (attempt >= 5) {
      await client2.query(
        `UPDATE webhook_deliveries
         SET status = 'failed', last_status_code = $2, next_attempt_at = NULL
         WHERE id = $1`,
        [claimed.id, statusCode],
      );
    } else {
      const base = app.config.webhookRetryBaseSeconds;
      const delaySec = base * 2 ** (attempt - 1);
      await client2.query(
        `UPDATE webhook_deliveries
         SET status = 'pending', last_status_code = $2,
             next_attempt_at = now() + ($3::text || ' seconds')::interval
         WHERE id = $1`,
        [claimed.id, statusCode, String(delaySec)],
      );
    }
    await client2.query("COMMIT");
  } catch (err) {
    await client2.query("ROLLBACK");
    throw err;
  } finally {
    client2.release();
  }
  return true;
}

export function startWebhookWorker(app: FastifyInstance): NodeJS.Timeout {
  return setInterval(() => {
    void processOneDelivery(app).catch((err) => {
      app.log.error({ err }, "webhook worker error");
    });
  }, 250);
}
