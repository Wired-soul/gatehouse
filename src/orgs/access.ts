import type { PoolClient } from "pg";
import type { Db } from "../db.js";
import { AppError } from "../errors.js";
import type { MembershipRole } from "../types.js";

export type Membership = {
  orgId: string;
  userId: string;
  role: MembershipRole;
};

export async function requireMembership(
  db: Db | PoolClient,
  orgId: string,
  userId: string,
): Promise<Membership> {
  const result = await db.query<{ role: MembershipRole }>(
    `SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2`,
    [orgId, userId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new AppError(404, "not_found", "Resource not found");
  }
  return { orgId, userId, role: row.role };
}

export async function requireOwner(
  db: Db | PoolClient,
  orgId: string,
  userId: string,
): Promise<Membership> {
  const membership = await requireMembership(db, orgId, userId);
  if (membership.role !== "owner") {
    throw new AppError(403, "forbidden", "Forbidden");
  }
  return membership;
}

export async function requireStaffOrOwner(
  db: Db | PoolClient,
  orgId: string,
  userId: string,
): Promise<Membership> {
  return requireMembership(db, orgId, userId);
}

export async function orgExists(
  db: Db | PoolClient,
  orgId: string,
): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM organizations WHERE id = $1`, [
    orgId,
  ]);
  return (result.rowCount ?? 0) > 0;
}
