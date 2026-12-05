import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { authHeader, buildApp, registerUser, resetDb } from "./helpers.js";
import type { Db } from "../src/db.js";

describe("security headers", () => {
  let app: FastifyInstance;
  let db: Db;

  before(async () => {
    ({ app, db } = await buildApp());
  });

  after(async () => {
    await app.close();
  });

  it("sets nosniff, no-referrer, DENY on every response", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["referrer-policy"], "no-referrer");
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.equal(res.headers["cache-control"], undefined);
  });

  it("sets Cache-Control no-store when Authorization is present", async () => {
    await resetDb(db);
    const user = await registerUser(app, { email: "hdr@example.com" });
    const res = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: authHeader(user.token),
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["referrer-policy"], "no-referrer");
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.equal(res.headers["cache-control"], "no-store");
  });
});
