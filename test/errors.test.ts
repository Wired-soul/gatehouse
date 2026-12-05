import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp, errorBody } from "./helpers.js";

describe("R3 error envelope", () => {
  let app: FastifyInstance;

  before(async () => {
    ({ app } = await buildApp());
  });

  after(async () => {
    await app.close();
  });

  it("unknown route returns 404 not_found in spec shape", async () => {
    const res = await app.inject({ method: "GET", url: "/api/does-not-exist" });
    assert.equal(res.statusCode, 404);
    const body = errorBody(res.json());
    assert.equal(body.error.code, "not_found");
    assert.equal(typeof body.error.message, "string");
    assert.ok(body.error.message.length > 0);
    assert.equal(Object.keys(body).length, 1);
    assert.equal(Object.keys(body.error).sort().join(","), "code,message");
  });
});

describe("R5 status precedence (unauthenticated before 404)", () => {
  let app: FastifyInstance;

  before(async () => {
    ({ app } = await buildApp());
  });

  after(async () => {
    await app.close();
  });

  it("org route without token returns 401 unauthenticated", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/orgs/any-org-id",
    });
    assert.equal(res.statusCode, 401);
    const body = errorBody(res.json());
    assert.equal(body.error.code, "unauthenticated");
  });
});

describe("R7 auth header", () => {
  let app: FastifyInstance;

  before(async () => {
    ({ app } = await buildApp());
  });

  after(async () => {
    await app.close();
  });

  it("invalid bearer returns 401 unauthenticated", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/orgs/any-org-id",
      headers: { authorization: "Bearer not-a-real-token" },
    });
    assert.equal(res.statusCode, 401);
    assert.equal(errorBody(res.json()).error.code, "unauthenticated");
  });
});
