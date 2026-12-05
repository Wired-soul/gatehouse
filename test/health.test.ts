import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./helpers.js";

describe("R1 health", () => {
  let app: FastifyInstance;

  before(async () => {
    ({ app } = await buildApp());
  });

  after(async () => {
    await app.close();
  });

  it("GET /api/health returns 200 {status:ok}", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-type"], "application/json; charset=utf-8");
    assert.deepEqual(res.json(), { status: "ok" });
  });
});

describe("R2 API prefix", () => {
  let app: FastifyInstance;

  before(async () => {
    ({ app } = await buildApp());
  });

  after(async () => {
    await app.close();
  });

  it("health lives under /api, not bare /health", async () => {
    const api = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(api.statusCode, 200);

    const bare = await app.inject({ method: "GET", url: "/health" });
    assert.equal(bare.statusCode, 404);
    const body = bare.json() as { error: { code: string } };
    assert.equal(body.error.code, "not_found");
  });
});
