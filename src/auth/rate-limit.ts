import type { PoolClient } from "pg";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";

const WINDOW_SECONDS = 60;
const MAX_FAILURES = 10;

export async function assertLoginNotRateLimited(
  db: Db | PoolClient,
  email: string,
): Promise<void> {
  const result = await db.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM login_failures
     WHERE email = $1 AND attempted_at > now() - ($2::text || ' seconds')::interval`,
    [email, String(WINDOW_SECONDS)],
  );
  const count = Number.parseInt(result.rows[0]?.count ?? "0", 10);
  if (count > MAX_FAILURES) {
    throw new AppError(429, "rate_limited", "Too many login attempts");
  }
}

export async function recordLoginFailure(
  db: Db | PoolClient,
  email: string,
): Promise<void> {
  await db.query(`INSERT INTO login_failures (email) VALUES ($1)`, [email]);
}
