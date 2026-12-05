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

async function soldOutEvent(app: FastifyInstance, quantity = 1) {
  const owner = await registerUser(app, {
    email: `wo-${Math.random().toString(16).slice(2, 8)}@example.com`,
  });
  const buyer = await registerUser(app, {
    email: `wb-${Math.random().toString(16).slice(2, 8)}@example.com`,
  });
  const org = await app.inject({
    method: "POST",
    url: "/api/orgs",
    headers: authHeader(owner.token),
    payload: {
      name: "W",
      slug: `w-${Math.random().toString(16).slice(2, 8)}`,
    },
  });
  const orgId = org.json().org.id as string;
  const event = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events`,
    headers: authHeader(owner.token),
    payload: {
      title: "W",
      description: "",
      timezone: "UTC",
      starts_at_local: "2030-09-01T10:00",
      ends_at_local: "2030-09-01T12:00",
    },
  });
  const eventId = event.json().event.id as string;
  const tt = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
    headers: authHeader(owner.token),
    payload: { name: "GA", price_cents: 1000, quantity },
  });
  const ttId = tt.json().ticket_type.id as string;
  await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events/${eventId}/publish`,
    headers: authHeader(owner.token),
  });
  const order = await app.inject({
    method: "POST",
    url: `/api/events/${eventId}/orders`,
    headers: {
      ...authHeader(buyer.token),
      "idempotency-key": `w-o-${Math.random().toString(16).slice(2)}`,
    },
    payload: { items: [{ ticket_type_id: ttId, quantity }] },
  });
  assert.equal(order.statusCode, 201);
  const pay = await app.inject({
    method: "POST",
    url: `/api/orders/${order.json().order.id}/pay`,
    headers: authHeader(buyer.token),
    payload: { card_number: "4242424242424242" },
  });
  assert.equal(pay.statusCode, 200);
  return {
    owner,
    buyer,
    orgId,
    eventId,
    ttId,
    orderId: order.json().order.id as string,
    tickets: pay.json().tickets as Array<{ id: string }>,
  };
}

describe("R34 waitlist", () => {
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

  it("R34 join/leave/me; not_sold_out; already_on_waitlist; positions FIFO", async () => {
    const ctx = await soldOutEvent(app, 1);
    const a = await registerUser(app, { email: "wa@example.com" });
    const b = await registerUser(app, { email: "wb2@example.com" });
    const base = `/api/events/${ctx.eventId}/ticket-types/${ctx.ttId}/waitlist`;

    const early = await app.inject({
      method: "POST",
      url: base,
      headers: authHeader(a.token),
    });
    // Still sold out after paid order — join ok.
    assert.equal(early.statusCode, 201);
    assert.equal(early.json().position, 1);

    const twice = await app.inject({
      method: "POST",
      url: base,
      headers: authHeader(a.token),
    });
    assert.equal(twice.statusCode, 409);
    assert.equal(errorBody(twice.json()).error.code, "already_on_waitlist");

    const second = await app.inject({
      method: "POST",
      url: base,
      headers: authHeader(b.token),
    });
    assert.equal(second.statusCode, 201);
    assert.equal(second.json().position, 2);

    const me = await app.inject({
      method: "GET",
      url: `${base}/me`,
      headers: authHeader(a.token),
    });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().position, 1);

    await app.inject({
      method: "DELETE",
      url: base,
      headers: authHeader(a.token),
    });
    const meGone = await app.inject({
      method: "GET",
      url: `${base}/me`,
      headers: authHeader(a.token),
    });
    assert.equal(meGone.statusCode, 404);
    const bMe = await app.inject({
      method: "GET",
      url: `${base}/me`,
      headers: authHeader(b.token),
    });
    assert.equal(bMe.json().position, 1);

    const leaveMissing = await app.inject({
      method: "DELETE",
      url: base,
      headers: authHeader(a.token),
    });
    assert.equal(leaveMissing.statusCode, 404);

    // Not sold out → 409 (publish with leftover inventory, no purchase).
    const owner2 = await registerUser(app, { email: "open@example.com" });
    const org2 = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner2.token),
      payload: { name: "O", slug: `open-${Math.random().toString(16).slice(2, 8)}` },
    });
    const org2Id = org2.json().org.id as string;
    const ev2 = await app.inject({
      method: "POST",
      url: `/api/orgs/${org2Id}/events`,
      headers: authHeader(owner2.token),
      payload: {
        title: "Open",
        description: "",
        timezone: "UTC",
        starts_at_local: "2030-09-01T10:00",
        ends_at_local: "2030-09-01T12:00",
      },
    });
    const ev2Id = ev2.json().event.id as string;
    const tt2 = await app.inject({
      method: "POST",
      url: `/api/orgs/${org2Id}/events/${ev2Id}/ticket-types`,
      headers: authHeader(owner2.token),
      payload: { name: "GA", price_cents: 500, quantity: 5 },
    });
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org2Id}/events/${ev2Id}/publish`,
      headers: authHeader(owner2.token),
    });
    const notSold = await app.inject({
      method: "POST",
      url: `/api/events/${ev2Id}/ticket-types/${tt2.json().ticket_type.id}/waitlist`,
      headers: authHeader(a.token),
    });
    assert.equal(notSold.statusCode, 409);
    assert.equal(errorBody(notSold.json()).error.code, "not_sold_out");
  });

  it("R34 promote on cancel and refund; event cancel clears without promote", async () => {
    const ctx = await soldOutEvent(app, 1);
    const waiter = await registerUser(app, { email: "prom@example.com" });
    const join = await app.inject({
      method: "POST",
      url: `/api/events/${ctx.eventId}/ticket-types/${ctx.ttId}/waitlist`,
      headers: authHeader(waiter.token),
    });
    assert.equal(join.statusCode, 201);

    const cancel = await app.inject({
      method: "POST",
      url: `/api/orders/${ctx.orderId}/cancel`,
      headers: authHeader(ctx.buyer.token),
    });
    // Paid order cannot cancel — refund instead for promotion path.
    assert.equal(cancel.statusCode, 409);

    const refund = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(ctx.owner.token),
        "idempotency-key": "w-ref",
      },
      payload: { ticket_ids: [ctx.tickets[0].id] },
    });
    assert.equal(refund.statusCode, 201);

    const promoted = await db.query<{ user_id: string; status: string }>(
      `SELECT user_id, status FROM orders
       WHERE event_id = $1 AND user_id = $2`,
      [ctx.eventId, waiter.user.id],
    );
    assert.equal(promoted.rows.length, 1);
    assert.equal(promoted.rows[0].status, "pending");
    const still = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM waitlist_entries
       WHERE ticket_type_id = $1 AND user_id = $2`,
      [ctx.ttId, waiter.user.id],
    );
    assert.equal(still.rows[0].n, "0");

    // Event cancel clears waitlist without promoting.
    const ctx2 = await soldOutEvent(app, 1);
    const w2 = await registerUser(app, { email: "noprom@example.com" });
    await app.inject({
      method: "POST",
      url: `/api/events/${ctx2.eventId}/ticket-types/${ctx2.ttId}/waitlist`,
      headers: authHeader(w2.token),
    });
    const evCancel = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx2.orgId}/events/${ctx2.eventId}/cancel`,
      headers: authHeader(ctx2.owner.token),
    });
    assert.equal(evCancel.statusCode, 200);
    const noPromo = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM orders WHERE user_id = $1`,
      [w2.user.id],
    );
    assert.equal(noPromo.rows[0].n, "0");
    const cleared = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM waitlist_entries WHERE ticket_type_id = $1`,
      [ctx2.ttId],
    );
    assert.equal(cleared.rows[0].n, "0");
  });

  it("R34 join before sales window or after event start is sales_closed", async () => {
    const owner = await registerUser(app, { email: "win@example.com" });
    const waiter = await registerUser(app, { email: "winw@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: {
        name: "Win",
        slug: `win-${Math.random().toString(16).slice(2, 8)}`,
      },
    });
    const orgId = org.json().org.id as string;
    const event = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "W",
        description: "",
        timezone: "UTC",
        starts_at_local: "2030-11-01T10:00",
        ends_at_local: "2030-11-01T12:00",
      },
    });
    const eventId = event.json().event.id as string;
    const tt = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: {
        name: "GA",
        price_cents: 1000,
        quantity: 1,
        sales_start: "2031-01-01T00:00:00.000Z",
        sales_end: "2031-06-01T00:00:00.000Z",
      },
    });
    assert.equal(tt.statusCode, 201);
    const ttId = tt.json().ticket_type.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/publish`,
      headers: authHeader(owner.token),
    });
    // Sell out so join would otherwise be allowed.
    await db.query(
      `INSERT INTO orders (id, user_id, event_id, status, total_cents)
       VALUES ($1,$2,$3,'paid',1000)`,
      ["ord-win", owner.user.id, eventId],
    );
    await db.query(
      `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents)
       VALUES ('ord-win',$1,1,1000)`,
      [ttId],
    );
    await db.query(
      `INSERT INTO tickets (
         id, order_id, ticket_type_id, event_id, holder_email, holder_name, code, status
       ) VALUES ('t-win','ord-win',$1,$2,'a@b.c','A','codewin','valid')`,
      [ttId, eventId],
    );

    const beforeWindow = await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/ticket-types/${ttId}/waitlist`,
      headers: authHeader(waiter.token),
    });
    assert.equal(beforeWindow.statusCode, 409);
    assert.equal(errorBody(beforeWindow.json()).error.code, "sales_closed");

    // Open the sales window, then move the event into the past → still closed.
    await db.query(
      `UPDATE ticket_types SET sales_start = now() - interval '1 day',
         sales_end = now() + interval '30 days' WHERE id = $1`,
      [ttId],
    );
    await db.query(
      `UPDATE events SET starts_at = now() - interval '1 hour',
         ends_at = now() + interval '1 hour' WHERE id = $1`,
      [eventId],
    );
    const afterStart = await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/ticket-types/${ttId}/waitlist`,
      headers: authHeader(waiter.token),
    });
    assert.equal(afterStart.statusCode, 409);
    assert.equal(errorBody(afterStart.json()).error.code, "sales_closed");

    // Leave and /me are not sales-window gated (join-only).
    await db.query(
      `INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1,$2)`,
      [ttId, waiter.user.id],
    );
    const me = await app.inject({
      method: "GET",
      url: `/api/events/${eventId}/ticket-types/${ttId}/waitlist/me`,
      headers: authHeader(waiter.token),
    });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().position, 1);
    const leave = await app.inject({
      method: "DELETE",
      url: `/api/events/${eventId}/ticket-types/${ttId}/waitlist`,
      headers: authHeader(waiter.token),
    });
    assert.equal(leave.statusCode, 204);
  });
});
