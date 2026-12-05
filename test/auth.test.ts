import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import {
  authHeader,
  buildApp,
  errorBody,
  registerUser,
  resetDb,
} from "./helpers.js";

describe("R10–R13 auth", () => {
  let app: FastifyInstance;
  let db: Db;

  before(async () => {
    ({ app, db } = await buildApp());
  });

  after(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDb(db);
  });

  it("R10 register returns 201 user+token and stores a hash", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "Ada@Example.com",
        password: "password-ok-1",
        name: "Ada",
      },
    });
    assert.equal(res.statusCode, 201);
    const body = res.json() as {
      user: { id: string; email: string; name: string; password_hash?: string };
      token: string;
    };
    assert.equal(body.user.email, "ada@example.com");
    assert.equal(body.user.name, "Ada");
    assert.equal(typeof body.token, "string");
    assert.ok(body.token.length > 20);
    assert.equal(body.user.password_hash, undefined);
    assert.ok(!("token" in body.user));

    const row = await db.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE email = $1`,
      ["ada@example.com"],
    );
    assert.ok(row.rows[0].password_hash.startsWith("$argon2"));
    assert.equal(row.rows[0].password_hash.includes("password-ok-1"), false);
  });

  it("R10 email with surrounding whitespace is 400 (no trim)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: " spaced@example.com ",
        password: "password-ok-1",
        name: "Spaced",
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(errorBody(res.json()).error.code, "validation_error");
  });

  it("R10 short password is 400 validation_error", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: { email: "a@example.com", password: "short", name: "A" },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(errorBody(res.json()).error.code, "validation_error");
  });

  it("R10 duplicate email case-insensitive is 409 email_taken", async () => {
    await registerUser(app, { email: "dup@example.com" });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "DUP@example.com",
        password: "password-ok-1",
        name: "Other",
      },
    });
    assert.equal(res.statusCode, 409);
    assert.equal(errorBody(res.json()).error.code, "email_taken");
  });

  it("R11 login success and identical failure messages", async () => {
    await registerUser(app, {
      email: "login@example.com",
      password: "password-ok-1",
    });

    const ok = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "login@example.com", password: "password-ok-1" },
    });
    assert.equal(ok.statusCode, 200);
    assert.equal(typeof ok.json().token, "string");

    const badPw = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "login@example.com", password: "wrong-password" },
    });
    const unknown = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "missing@example.com", password: "password-ok-1" },
    });
    assert.equal(badPw.statusCode, 401);
    assert.equal(unknown.statusCode, 401);
    assert.equal(errorBody(badPw.json()).error.code, "unauthenticated");
    assert.equal(errorBody(unknown.json()).error.code, "unauthenticated");
    assert.equal(
      errorBody(badPw.json()).error.message,
      errorBody(unknown.json()).error.message,
    );
  });

  it("R12: 10 wrong then correct password is 429; window expiry clears block", async () => {
    await registerUser(app, {
      email: "rate@example.com",
      password: "password-ok-1",
    });

    for (let i = 0; i < 10; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "rate@example.com", password: "wrong-password" },
      });
      assert.equal(res.statusCode, 401, `failure ${i + 1}`);
    }

    const blocked = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "rate@example.com", password: "password-ok-1" },
    });
    assert.equal(blocked.statusCode, 429);
    assert.equal(errorBody(blocked.json()).error.code, "rate_limited");

    // Correct password during the block must not reset the counter.
    const still = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "rate@example.com", password: "password-ok-1" },
    });
    assert.equal(still.statusCode, 429);

    await db.query(
      `UPDATE login_rate_limits
       SET window_started_at = now() - interval '61 seconds'
       WHERE email = $1`,
      ["rate@example.com"],
    );

    const after = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "rate@example.com", password: "password-ok-1" },
    });
    assert.equal(after.statusCode, 200);
  });

  it("R12 parallel bad logins cannot slip more than 10 past the limiter", async () => {
    await registerUser(app, {
      email: "parallel@example.com",
      password: "password-ok-1",
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: {
            email: "parallel@example.com",
            password: "wrong-password",
          },
        }),
      ),
    );

    const unauthorized = results.filter((r) => r.statusCode === 401).length;
    const limited = results.filter((r) => r.statusCode === 429).length;
    assert.equal(unauthorized + limited, 20);
    assert.ok(unauthorized <= 10, `expected ≤10 × 401, got ${unauthorized}`);
    assert.ok(limited >= 10, `expected ≥10 × 429, got ${limited}`);

    const row = await db.query<{ failure_count: number }>(
      `SELECT failure_count FROM login_rate_limits WHERE email = $1`,
      ["parallel@example.com"],
    );
    assert.equal(row.rows[0].failure_count, 10);
  });

  it("R13 me and logout", async () => {
    const { user, token } = await registerUser(app, {
      email: "me@example.com",
    });

    const me = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: authHeader(token),
    });
    assert.equal(me.statusCode, 200);
    assert.deepEqual(me.json().user, user);

    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: authHeader(token),
    });
    assert.equal(logout.statusCode, 204);

    const me2 = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: authHeader(token),
    });
    assert.equal(me2.statusCode, 401);
    assert.equal(errorBody(me2.json()).error.code, "unauthenticated");
  });
});
