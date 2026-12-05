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

describe("R46 unknown fields and strict integers", () => {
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

  it("rejects unknown fields on register", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      payload: {
        email: "x@example.com",
        password: "password-ok-1",
        name: "X",
        extra: true,
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(errorBody(res.json()).error.code, "validation_error");
  });

  it("rejects string and float price_cents / quantity", async () => {
    const owner = await registerUser(app);
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "V", slug: "val-strict" },
    });
    const orgId = org.json().org.id;
    const event = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "E",
        description: "",
        timezone: "UTC",
        starts_at_local: "2030-01-01T10:00",
        ends_at_local: "2030-01-01T12:00",
      },
    });
    const eventId = event.json().event.id;

    const asString = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: { name: "GA", price_cents: "5", quantity: 10 },
    });
    assert.equal(asString.statusCode, 400);
    assert.equal(errorBody(asString.json()).error.code, "validation_error");

    const asFloat = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: { name: "GA", price_cents: 10.5, quantity: 10 },
    });
    assert.equal(asFloat.statusCode, 400);
    assert.equal(errorBody(asFloat.json()).error.code, "validation_error");

    const unknown = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: {
        name: "GA",
        price_cents: 100,
        quantity: 10,
        surprise: 1,
      },
    });
    assert.equal(unknown.statusCode, 400);
    assert.equal(errorBody(unknown.json()).error.code, "validation_error");
  });
});
