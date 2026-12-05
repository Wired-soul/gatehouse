import type { PoolClient } from "pg";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";

const WINDOW_SECONDS = 60;
/** Block once this many failures are stored in the window (11th attempt → 429). */
const MAX_FAILURES = 10;

/**
 * Spec says "more than 10 failed logins". We read that as: after 10 stored
 * failures in 60s, further attempts (including a correct password) are 429.
 * See DECISIONS.md D11.
 */
export async function assertLoginNotRateLimited(
  db: Db | PoolClient,
  email: string,
): Promise<void> {
  const result = await db.query<{ failure_count: number }>(
    `SELECT failure_count FROM login_rate_limits
     WHERE email = $1
       AND window_started_at > now() - ($2::text || ' seconds')::interval`,
    [email, String(WINDOW_SECONDS)],
  );
  const count = result.rows[0]?.failure_count ?? 0;
  if (count >= MAX_FAILURES) {
    throw new AppError(429, "rate_limited", "Too many login attempts");
  }
}

/**
 * Atomically record a failure. Returns whether this attempt is rate-limited
 * (already at 10 in-window failures before increment). Concurrent upserts on
 * the same email serialize on the primary key so parallel bad logins cannot
 * all slip through under the limit.
 */
export async function recordLoginFailure(
  db: Db | PoolClient,
  email: string,
): Promise<{ rateLimited: boolean; failureCount: number }> {
  const result = await db.query<{ failure_count: number }>(
    `INSERT INTO login_rate_limits AS t (email, failure_count, window_started_at)
     VALUES ($1, 1, now())
     ON CONFLICT (email) DO UPDATE SET
       failure_count = CASE
         WHEN t.window_started_at <= now() - ($2::text || ' seconds')::interval THEN 1
         WHEN t.failure_count >= $3 THEN t.failure_count
         ELSE t.failure_count + 1
       END,
       window_started_at = CASE
         WHEN t.window_started_at <= now() - ($2::text || ' seconds')::interval THEN now()
         ELSE t.window_started_at
       END
     WHERE
       t.window_started_at <= now() - ($2::text || ' seconds')::interval
       OR t.failure_count < $3
     RETURNING failure_count`,
    [email, String(WINDOW_SECONDS), MAX_FAILURES],
  );

  if (result.rowCount === 0) {
    // Already at MAX_FAILURES in the active window: UPDATE skipped.
    return { rateLimited: true, failureCount: MAX_FAILURES };
  }

  const failureCount = result.rows[0].failure_count;
  return {
    rateLimited: failureCount > MAX_FAILURES,
    failureCount,
  };
}
