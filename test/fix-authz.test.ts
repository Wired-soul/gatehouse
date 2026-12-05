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

describe("authz and error fixes", () => {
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

  it("PATCH members: staff gets 403 before body validation", async () => {
    const owner = await registerUser(app, { email: "own@example.com" });
    const staff = await registerUser(app, { email: "stf@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "O", slug: "patch-ord" },
    });
    const orgId = org.json().org.id;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/members`,
      headers: authHeader(owner.token),
      payload: { email: "stf@example.com", role: "staff" },
    });

    const res = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${orgId}/members/${owner.user.id}`,
      headers: authHeader(staff.token),
      payload: { role: "not-a-role" },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(errorBody(res.json()).error.code, "forbidden");
  });

  it("PATCH members: outsider gets 404 before body validation", async () => {
    const owner = await registerUser(app, { email: "own2@example.com" });
    const out = await registerUser(app, { email: "out2@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "O", slug: "patch-out" },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.json().org.id}/members/${owner.user.id}`,
      headers: authHeader(out.token),
      payload: {},
    });
    assert.equal(res.statusCode, 404);
    assert.equal(errorBody(res.json()).error.code, "not_found");
  });

  it("malformed JSON returns 400 validation_error not 500", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { "content-type": "application/json" },
      payload: "{not-json",
    });
    assert.equal(res.statusCode, 400);
    assert.equal(errorBody(res.json()).error.code, "validation_error");
  });
});
