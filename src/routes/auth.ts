import type { FastifyInstance } from "fastify";
import {
  assertLoginNotRateLimited,
  recordLoginFailure,
} from "../auth/rate-limit.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import {
  createSession,
  revokeSession,
  toPublicUser,
  userFromBearer,
} from "../auth/session.js";
import { AppError } from "../errors.js";
import { newId } from "../ids.js";
import {
  rejectUnknownFields,
  requireEmail,
  requireObject,
  requirePassword,
  requireString,
} from "../validate.js";

const LOGIN_FAIL_MESSAGE = "Invalid email or password";

/** Precomputed argon2id hash for timing parity when the email is unknown. */
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=65536,t=3,p=4$mO97MqVLp49BFHOXOfDp7Q$JenNKEoBONUQ9aPpI+cq9Fm2Ev32bDJNpXd5L7yBgOU";

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/auth/register", async (req, reply) => {
    const body = requireObject(req.body);
    rejectUnknownFields(body, ["email", "password", "name"]);
    const email = requireEmail(body);
    const password = requirePassword(body);
    const name = requireString(body, "name", { min: 1, max: 200 });

    const passwordHash = await hashPassword(password);
    const id = newId();

    try {
      await app.db.query(
        `INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)`,
        [id, email, name, passwordHash],
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(409, "email_taken", "Email already registered");
      }
      throw err;
    }

    const token = await createSession(app.db, id);
    const user = toPublicUser({ id, email, name });
    return reply.status(201).send({ user, token });
  });

  app.post("/api/auth/login", async (req, reply) => {
    const body = requireObject(req.body);
    rejectUnknownFields(body, ["email", "password"]);
    const email = requireEmail(body);
    const password = requirePassword(body);

    await assertLoginNotRateLimited(app.db, email);

    const result = await app.db.query<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
    }>(
      `SELECT id, email::text AS email, name, password_hash FROM users WHERE email = $1`,
      [email],
    );
    const row = result.rows[0];
    const hash = row?.password_hash ?? DUMMY_PASSWORD_HASH;
    const passwordOk = await verifyPassword(hash, password);
    const ok = row !== undefined && passwordOk;

    if (!ok) {
      const recorded = await recordLoginFailure(app.db, email);
      if (recorded.rateLimited) {
        throw new AppError(429, "rate_limited", "Too many login attempts");
      }
      throw new AppError(401, "unauthenticated", LOGIN_FAIL_MESSAGE);
    }

    // Successful login does not clear in-window failures (block is time-based).
    const token = await createSession(app.db, row.id);
    return reply.status(200).send({
      user: toPublicUser(row),
      token,
    });
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const header = req.headers.authorization;
    await userFromBearer(app.db, header);
    const token = header!.slice("Bearer ".length).trim();
    await revokeSession(app.db, token);
    return reply.status(204).send();
  });

  app.get("/api/me", async (req, reply) => {
    const user = await userFromBearer(app.db, req.headers.authorization);
    return reply.status(200).send({ user });
  });
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "23505"
  );
}
