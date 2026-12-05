import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import {
  authHeader,
  buildApp,
  registerUser,
  resetDb,
} from "./helpers.js";

async function walkPages(
  app: FastifyInstance,
  url: string,
  token: string,
  idOf: (item: unknown) => string,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10; i++) {
    const q = cursor
      ? `${url}${url.includes("?") ? "&" : "?"}limit=1&cursor=${encodeURIComponent(cursor)}`
      : `${url}${url.includes("?") ? "&" : "?"}limit=1`;
    const res = await app.inject({
      method: "GET",
      url: q,
      headers: authHeader(token),
    });
    assert.equal(res.statusCode, 200, q);
    const body = res.json() as {
      items: unknown[];
      next_cursor: string | null;
    };
    assert.equal(body.items.length, 1);
    ids.push(idOf(body.items[0]));
    cursor = body.next_cursor;
    if (!cursor) break;
  }
  assert.equal(cursor, null);
  return ids;
}

describe("R6 cursor pagination no repeats", () => {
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

  it("R6 org events, public events, members, org/me orders, me tickets: 3 distinct ids", async () => {
    const owner = await registerUser(app, { email: "cur-own@example.com" });
    const m2 = await registerUser(app, { email: "cur-m2@example.com" });
    const m3 = await registerUser(app, { email: "cur-m3@example.com" });
    const buyer = await registerUser(app, { email: "cur-buy@example.com" });

    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "Cur", slug: `cur-${Math.random().toString(16).slice(2, 8)}` },
    });
    const orgId = org.json().org.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/members`,
      headers: authHeader(owner.token),
      payload: { email: m2.user.email, role: "staff" },
    });
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/members`,
      headers: authHeader(owner.token),
      payload: { email: m3.user.email, role: "staff" },
    });

    const eventIds: string[] = [];
    const ttIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const ev = await app.inject({
        method: "POST",
        url: `/api/orgs/${orgId}/events`,
        headers: authHeader(owner.token),
        payload: {
          title: `E${i}`,
          description: "",
          timezone: "UTC",
          starts_at_local: "2030-08-01T10:00",
          ends_at_local: "2030-08-01T12:00",
        },
      });
      assert.equal(ev.statusCode, 201);
      const eventId = ev.json().event.id as string;
      eventIds.push(eventId);
      const tt = await app.inject({
        method: "POST",
        url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
        headers: authHeader(owner.token),
        payload: { name: "GA", price_cents: 0, quantity: 10 },
      });
      ttIds.push(tt.json().ticket_type.id as string);
      await app.inject({
        method: "POST",
        url: `/api/orgs/${orgId}/events/${eventId}/publish`,
        headers: authHeader(owner.token),
      });
    }

    for (let i = 0; i < 3; i++) {
      const order = await app.inject({
        method: "POST",
        url: `/api/events/${eventIds[i]}/orders`,
        headers: {
          ...authHeader(buyer.token),
          "idempotency-key": `cur-o-${i}`,
        },
        payload: { items: [{ ticket_type_id: ttIds[i], quantity: 1 }] },
      });
      assert.equal(order.statusCode, 201);
    }

    const orgEventIds = await walkPages(
      app,
      `/api/orgs/${orgId}/events`,
      owner.token,
      (it) => (it as { id: string }).id,
    );
    assert.equal(orgEventIds.length, 3);
    assert.equal(new Set(orgEventIds).size, 3);

    const publicIds = await walkPages(
      app,
      `/api/events`,
      owner.token,
      (it) => (it as { id: string }).id,
    );
    assert.equal(publicIds.length, 3);
    assert.equal(new Set(publicIds).size, 3);

    const memberIds = await walkPages(
      app,
      `/api/orgs/${orgId}/members`,
      owner.token,
      (it) => (it as { user: { id: string } }).user.id,
    );
    assert.equal(memberIds.length, 3);
    assert.equal(new Set(memberIds).size, 3);

    const orgOrderIds = await walkPages(
      app,
      `/api/orgs/${orgId}/orders`,
      owner.token,
      (it) => (it as { id: string }).id,
    );
    assert.equal(orgOrderIds.length, 3);
    assert.equal(new Set(orgOrderIds).size, 3);

    const meOrderIds = await walkPages(
      app,
      `/api/me/orders`,
      buyer.token,
      (it) => (it as { id: string }).id,
    );
    assert.equal(meOrderIds.length, 3);
    assert.equal(new Set(meOrderIds).size, 3);

    const meTicketIds = await walkPages(
      app,
      `/api/me/tickets`,
      buyer.token,
      (it) => (it as { id: string }).id,
    );
    assert.equal(meTicketIds.length, 3);
    assert.equal(new Set(meTicketIds).size, 3);
  });
});
