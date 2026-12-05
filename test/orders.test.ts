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

const eventBody = {
  title: "Show",
  description: "",
  timezone: "UTC",
  starts_at_local: "2030-06-01T18:00",
  ends_at_local: "2030-06-01T21:00",
};

async function setupPublished(
  app: FastifyInstance,
  opts: {
    price_cents?: number;
    quantity?: number;
    max_per_order?: number;
    slug?: string;
  } = {},
) {
  const owner = await registerUser(app);
  const org = await app.inject({
    method: "POST",
    url: "/api/orgs",
    headers: authHeader(owner.token),
    payload: {
      name: "O",
      slug: opts.slug ?? `ord-${Math.random().toString(16).slice(2, 8)}`,
    },
  });
  const orgId = org.json().org.id as string;
  const event = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events`,
    headers: authHeader(owner.token),
    payload: eventBody,
  });
  const eventId = event.json().event.id as string;
  const tt = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
    headers: authHeader(owner.token),
    payload: {
      name: "GA",
      price_cents: opts.price_cents ?? 1000,
      quantity: opts.quantity ?? 10,
      ...(opts.max_per_order !== undefined
        ? { max_per_order: opts.max_per_order }
        : {}),
    },
  });
  const ttId = tt.json().ticket_type.id as string;
  await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events/${eventId}/publish`,
    headers: authHeader(owner.token),
  });
  return { owner, orgId, eventId, ttId };
}

describe("R26–R31 orders", () => {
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

  it("R26 hold then pay; free order paid immediately", async () => {
    const paid = await setupPublished(app, { price_cents: 500, quantity: 5 });
    const buyer = await registerUser(app, { email: "buyer@example.com" });
    const order = await app.inject({
      method: "POST",
      url: `/api/events/${paid.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "key-pay-1",
      },
      payload: { items: [{ ticket_type_id: paid.ttId, quantity: 2 }] },
    });
    assert.equal(order.statusCode, 201);
    assert.equal(order.json().order.status, "pending");
    assert.ok(order.json().order.expires_at);

    const pay = await app.inject({
      method: "POST",
      url: `/api/orders/${order.json().order.id}/pay`,
      headers: authHeader(buyer.token),
      payload: { card_number: "4242424242424242" },
    });
    assert.equal(pay.statusCode, 200);
    assert.equal(pay.json().order.status, "paid");
    assert.equal(pay.json().tickets.length, 2);
    assert.equal(pay.json().order.card_last4, "4242");

    const free = await setupPublished(app, { price_cents: 0, quantity: 3 });
    const freeOrder = await app.inject({
      method: "POST",
      url: `/api/events/${free.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "key-free-1",
      },
      payload: { items: [{ ticket_type_id: free.ttId, quantity: 1 }] },
    });
    assert.equal(freeOrder.statusCode, 201);
    assert.equal(freeOrder.json().order.status, "paid");
    assert.equal(freeOrder.json().tickets.length, 1);
  });

  it("R26 draft event is 404 before idempotency consumes key", async () => {
    const owner = await registerUser(app);
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "D", slug: "draft-ord" },
    });
    const event = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.json().org.id}/events`,
      headers: authHeader(owner.token),
      payload: eventBody,
    });
    const buyer = await registerUser(app, { email: "d@example.com" });
    const res = await app.inject({
      method: "POST",
      url: `/api/events/${event.json().event.id}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "draft-key",
      },
      payload: { items: [{ ticket_type_id: "x", quantity: 1 }] },
    });
    assert.equal(res.statusCode, 404);
    // Same key can be reused later (not consumed on 404).
    const published = await setupPublished(app, { quantity: 2 });
    const ok = await app.inject({
      method: "POST",
      url: `/api/events/${published.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "draft-key",
      },
      payload: { items: [{ ticket_type_id: published.ttId, quantity: 1 }] },
    });
    assert.equal(ok.statusCode, 201);
  });

  it("R26 sold_out and max_per_order_exceeded", async () => {
    const ctx = await setupPublished(app, {
      quantity: 2,
      max_per_order: 2,
      price_cents: 100,
    });
    const buyer = await registerUser(app);
    const over = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "max-1",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 3 }] },
    });
    assert.equal(over.statusCode, 400);
    assert.equal(errorBody(over.json()).error.code, "max_per_order_exceeded");

    await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "hold-all",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 2 }] },
    });
    const other = await registerUser(app, { email: "o2@example.com" });
    const sold = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(other.token),
        "idempotency-key": "sold-1",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] },
    });
    assert.equal(sold.statusCode, 409);
    assert.equal(errorBody(sold.json()).error.code, "sold_out");
  });

  it("R27 idempotency replay, conflict, and 10 concurrent same key", async () => {
    const ctx = await setupPublished(app, { quantity: 20 });
    const buyer = await registerUser(app);
    const body = { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] };
    const a = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "same-key",
      },
      payload: body,
    });
    assert.equal(a.statusCode, 201);
    const b = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "same-key",
      },
      payload: body,
    });
    assert.equal(b.statusCode, 201);
    assert.equal(b.json().order.id, a.json().order.id);

    const conflict = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "same-key",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 2 }] },
    });
    assert.equal(conflict.statusCode, 409);
    assert.equal(
      errorBody(conflict.json()).error.code,
      "idempotency_conflict",
    );

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({
          method: "POST",
          url: `/api/events/${ctx.eventId}/orders`,
          headers: {
            ...authHeader(buyer.token),
            "idempotency-key": "concurrent-key",
          },
          payload: body,
        }),
      ),
    );
    assert.ok(results.every((r) => r.statusCode === 201));
    const ids = new Set(results.map((r) => r.json().order.id));
    assert.equal(ids.size, 1);
  });

  it("R27 replay after event starts returns original, not sales_closed", async () => {
    const ctx = await setupPublished(app, { quantity: 5 });
    const buyer = await registerUser(app, { email: "replay-sc@example.com" });
    const body = { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] };
    const first = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "replay-after-start",
      },
      payload: body,
    });
    assert.equal(first.statusCode, 201);
    const orderId = first.json().order.id as string;

    await db.query(
      `UPDATE events SET starts_at = now() - interval '1 hour',
         ends_at = now() + interval '1 hour' WHERE id = $1`,
      [ctx.eventId],
    );

    const fresh = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "fresh-after-start",
      },
      payload: body,
    });
    assert.equal(fresh.statusCode, 409);
    assert.equal(errorBody(fresh.json()).error.code, "sales_closed");

    const replay = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "replay-after-start",
      },
      payload: body,
    });
    assert.equal(replay.statusCode, 201);
    assert.equal(replay.json().order.id, orderId);
  });

  it("R26 50 parallel buyers for last 10 tickets → exactly 10 sold", async () => {
    const ctx = await setupPublished(app, {
      price_cents: 0,
      quantity: 10,
      max_per_order: 1,
    });
    const buyers = [];
    for (let i = 0; i < 50; i++) {
      buyers.push(await registerUser(app, { email: `p${i}@example.com` }));
    }
    const results = await Promise.all(
      buyers.map((b, i) =>
        app.inject({
          method: "POST",
          url: `/api/events/${ctx.eventId}/orders`,
          headers: {
            ...authHeader(b.token),
            "idempotency-key": `parallel-${i}`,
          },
          payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] },
        }),
      ),
    );
    const ok = results.filter((r) => r.statusCode === 201);
    const soldOut = results.filter(
      (r) =>
        r.statusCode === 409 &&
        errorBody(r.json()).error.code === "sold_out",
    );
    assert.equal(ok.length, 10);
    assert.equal(soldOut.length, 40);
    const tickets = await db.query(
      `SELECT COUNT(*)::int AS n FROM tickets WHERE ticket_type_id = $1 AND status = 'valid'`,
      [ctx.ttId],
    );
    assert.equal(tickets.rows[0].n, 10);
  });

  it("R28 staff/owner pay another's order is 403; outsider 404", async () => {
    const ctx = await setupPublished(app, { price_cents: 100, quantity: 5 });
    const buyer = await registerUser(app, { email: "buy28@example.com" });
    const staff = await registerUser(app, { email: "stf28@example.com" });
    const out = await registerUser(app, { email: "out28@example.com" });
    await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/members`,
      headers: authHeader(ctx.owner.token),
      payload: { email: staff.user.email, role: "staff" },
    });
    const order = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "authz-1",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] },
    });
    const orderId = order.json().order.id as string;

    const staffPay = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/pay`,
      headers: authHeader(staff.token),
      payload: { card_number: "4242424242424242" },
    });
    assert.equal(staffPay.statusCode, 403);

    const outPay = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/pay`,
      headers: authHeader(out.token),
      payload: { card_number: "4242424242424242" },
    });
    assert.equal(outPay.statusCode, 404);
  });

  it("R29 cancel releases inventory; expiry marks expired", async () => {
    const ctx = await setupPublished(app, { quantity: 1, price_cents: 100 });
    const buyer = await registerUser(app);
    const order = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "cancel-1",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] },
    });
    const cancel = await app.inject({
      method: "POST",
      url: `/api/orders/${order.json().order.id}/cancel`,
      headers: authHeader(buyer.token),
    });
    assert.equal(cancel.statusCode, 200);
    assert.equal(cancel.json().order.status, "cancelled");

    const again = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "cancel-2",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] },
    });
    assert.equal(again.statusCode, 201);

    await db.query(
      `UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [again.json().order.id],
    );
    const payExpired = await app.inject({
      method: "POST",
      url: `/api/orders/${again.json().order.id}/pay`,
      headers: authHeader(buyer.token),
      payload: { card_number: "4242424242424242" },
    });
    assert.equal(payExpired.statusCode, 409);
    assert.equal(
      errorBody(payExpired.json()).error.code,
      "invalid_order_state",
    );
  });

  it("R28 cards: decline stays pending; invalid_card; double pay", async () => {
    const ctx = await setupPublished(app, { quantity: 3, price_cents: 100 });
    const buyer = await registerUser(app);
    const order = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "card-1",
      },
      payload: { items: [{ ticket_type_id: ctx.ttId, quantity: 1 }] },
    });
    const orderId = order.json().order.id as string;
    const declined = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/pay`,
      headers: authHeader(buyer.token),
      payload: { card_number: "4000000000000002" },
    });
    assert.equal(declined.statusCode, 402);
    assert.equal(errorBody(declined.json()).error.code, "payment_declined");

    const bad = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/pay`,
      headers: authHeader(buyer.token),
      payload: { card_number: "4111111111111111" },
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(errorBody(bad.json()).error.code, "invalid_card");

    const ok = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/pay`,
      headers: authHeader(buyer.token),
      payload: { card_number: "4242424242424242" },
    });
    assert.equal(ok.statusCode, 200);
    const twice = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/pay`,
      headers: authHeader(buyer.token),
      payload: { card_number: "4242424242424242" },
    });
    assert.equal(twice.statusCode, 409);
  });
});
