import type { PoolClient } from "pg";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import type { PublicUser } from "../types.js";
import { hashToken, newSessionToken, SESSION_TTL_MS } from "./tokens.js";

type UserRow = {
  id: string;
  email: string;
  name: string;
};

export function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, email: row.email, name: row.name };
}

export async function createSession(
  db: Db | PoolClient,
  userId: string,
): Promise<string> {
  const token = newSessionToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
    [tokenHash, userId, expiresAt.toISOString()],
  );
  return token;
}

export async function revokeSession(
  db: Db | PoolClient,
  token: string,
): Promise<void> {
  await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [
    hashToken(token),
  ]);
}

export async function userFromBearer(
  db: Db | PoolClient,
  authorization: string | undefined,
): Promise<PublicUser> {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw new AppError(401, "unauthenticated", "Authentication required");
  }
  const token = authorization.slice("Bearer ".length).trim();
  if (!token) {
    throw new AppError(401, "unauthenticated", "Authentication required");
  }

  const result = await db.query<UserRow>(
    `SELECT u.id, u.email::text AS email, u.name
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  const row = result.rows[0];
  if (!row) {
    throw new AppError(401, "unauthenticated", "Authentication required");
  }
  return toPublicUser(row);
}
