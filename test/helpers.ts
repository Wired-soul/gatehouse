import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";
import { createPool, type Db, waitForDb } from "../src/db.js";
import { migrate } from "../src/migrate.js";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  throw new Error(
    "DATABASE_URL is required for tests (set in env or via test/setup-env.ts)",
  );
}

let sharedPool: Db | null = null;

export async function getTestDb(): Promise<Db> {
  if (!sharedPool) {
    sharedPool = createPool(DATABASE_URL);
    await waitForDb(sharedPool, 40);
    await migrate(sharedPool);
  }
  return sharedPool;
}

export async function resetDb(db: Db): Promise<void> {
  await db.query(`
    TRUNCATE login_rate_limits, login_failures, sessions,
             team_members, teams, memberships, organizations, users
    RESTART IDENTITY CASCADE
  `);
}

export async function buildApp(
  opts: { env?: NodeJS.Dict<string> } = {},
): Promise<{
  app: FastifyInstance;
  db: Db;
}> {
  const db = await getTestDb();
  await resetDb(db);
  const app = await createApp({
    logger: false,
    db,
    env: { DATABASE_URL, ...(opts.env ?? {}) },
  });
  return { app, db };
}

export function errorBody(payload: unknown): {
  error: { code: string; message: string };
} {
  return payload as { error: { code: string; message: string } };
}

export function authHeader(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

export async function registerUser(
  app: FastifyInstance,
  overrides: Partial<{
    email: string;
    password: string;
    name: string;
  }> = {},
): Promise<{ user: { id: string; email: string; name: string }; token: string }> {
  const email =
    overrides.email ?? `user-${Math.random().toString(16).slice(2)}@example.com`;
  const password = overrides.password ?? "password-ok-1";
  const name = overrides.name ?? "Test User";
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email, password, name },
  });
  if (res.statusCode !== 201) {
    throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  }
  return res.json();
}
