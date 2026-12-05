import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { newId } from "../src/ids.js";
import {
  authHeader,
  buildApp,
  errorBody,
  registerUser,
  resetDb,
} from "./helpers.js";

async function createOrg(app: FastifyInstance, token: string, slug: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/orgs",
    headers: authHeader(token),
    payload: { name: "Events Org", slug },
  });
  assert.equal(res.statusCode, 201);
  return res.json().org as { id: string };
}

const futureStart = "2027-06-01T10:00";
const futureEnd = "2027-06-01T12:00";

describe("R19–R25 events and ticket types", () => {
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

  it("R19 create/list/get draft; staff can create; outsider 404", async () => {
    const owner = await registerUser(app, { email: "eo@example.com" });
    const staff = await registerUser(app, { email: "es@example.com" });
    const out = await registerUser(app, { email: "ex@example.com" });
    const org = await createOrg(app, owner.token, "evt-org");
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(owner.token),
      payload: { email: "es@example.com", role: "staff" },
    });

    const created = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(staff.token),
      payload: {
        title: "Show",
        description: "Desc",
        timezone: "America/Toronto",
        starts_at_local: futureStart,
        ends_at_local: futureEnd,
      },
    });
    assert.equal(created.statusCode, 201);
    const event = created.json().event;
    assert.equal(event.status, "draft");
    assert.equal(event.starts_at_local, futureStart);
    assert.match(event.starts_at, /Z$/);
    assert.equal(event.cover_url, null);

    const list = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
    });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().items.length, 1);

    const got = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/events/${event.id}`,
      headers: authHeader(owner.token),
    });
    assert.equal(got.statusCode, 200);
    assert.deepEqual(got.json().ticket_types, []);

    const denied = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/events/${event.id}`,
      headers: authHeader(out.token),
    });
    assert.equal(denied.statusCode, 404);
  });

  it("R20 DST gap, fall-back earlier, ends after starts, unknown zone", async () => {
    const owner = await registerUser(app, { email: "tz@example.com" });
    const org = await createOrg(app, owner.token, "tz-org");

    const gap = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "Gap",
        description: "",
        timezone: "America/Toronto",
        starts_at_local: "2027-03-14T02:30",
        ends_at_local: "2027-03-14T04:00",
      },
    });
    assert.equal(gap.statusCode, 400);
    assert.equal(errorBody(gap.json()).error.code, "invalid_local_time");

    const fold = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "Fold",
        description: "",
        timezone: "America/Toronto",
        starts_at_local: "2026-11-01T01:30",
        ends_at_local: "2026-11-01T03:00",
      },
    });
    assert.equal(fold.statusCode, 201);
    // Earlier occurrence of 01:30 is EDT (UTC-4) → 05:30Z
    assert.equal(fold.json().event.starts_at, "2026-11-01T05:30:00.000Z");

    const order = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "Bad",
        description: "",
        timezone: "America/Toronto",
        starts_at_local: futureEnd,
        ends_at_local: futureStart,
      },
    });
    assert.equal(order.statusCode, 400);
    assert.equal(errorBody(order.json()).error.code, "validation_error");

    const zone = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "Bad zone",
        description: "",
        timezone: "Not/AZone",
        starts_at_local: futureStart,
        ends_at_local: futureEnd,
      },
    });
    assert.equal(zone.statusCode, 400);
    assert.equal(errorBody(zone.json()).error.code, "validation_error");
  });

  it("R21–R23 patch, publish, cancel", async () => {
    const owner = await registerUser(app, { email: "pub@example.com" });
    const staff = await registerUser(app, { email: "pubs@example.com" });
    const org = await createOrg(app, owner.token, "pub-org");
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(owner.token),
      payload: { email: "pubs@example.com", role: "staff" },
    });

    const created = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "T",
        description: "D",
        timezone: "UTC",
        starts_at_local: futureStart,
        ends_at_local: futureEnd,
      },
    });
    const eventId = created.json().event.id;

    const pubEmpty = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/publish`,
      headers: authHeader(staff.token),
    });
    assert.equal(pubEmpty.statusCode, 409);
    assert.equal(errorBody(pubEmpty.json()).error.code, "no_ticket_types");

    const tt = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/ticket-types`,
      headers: authHeader(staff.token),
      payload: { name: "GA", price_cents: 1000, quantity: 10 },
    });
    assert.equal(tt.statusCode, 201);
    assert.equal(tt.json().ticket_type.max_per_order, 10);
    assert.equal(tt.json().ticket_type.remaining, 10);

    const published = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/publish`,
      headers: authHeader(staff.token),
    });
    assert.equal(published.statusCode, 200);
    assert.equal(published.json().event.status, "published");

    const again = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/publish`,
      headers: authHeader(staff.token),
    });
    assert.equal(again.statusCode, 200);

    const patch = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/events/${eventId}`,
      headers: authHeader(staff.token),
      payload: { title: "Retitled" },
    });
    assert.equal(patch.statusCode, 200);
    assert.equal(patch.json().event.title, "Retitled");
    assert.equal(patch.json().event.description, "D");

    const staffCancel = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/cancel`,
      headers: authHeader(staff.token),
    });
    assert.equal(staffCancel.statusCode, 403);

    const cancel = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/cancel`,
      headers: authHeader(owner.token),
    });
    assert.equal(cancel.statusCode, 200);
    assert.equal(cancel.json().event.status, "cancelled");

    const patchCancelled = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/events/${eventId}`,
      headers: authHeader(owner.token),
      payload: { title: "Nope" },
    });
    assert.equal(patchCancelled.statusCode, 409);
    assert.equal(errorBody(patchCancelled.json()).error.code, "event_cancelled");

    const cancelAgain = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/cancel`,
      headers: authHeader(owner.token),
    });
    assert.equal(cancelAgain.statusCode, 409);
  });

  it("R24 remaining and quantity_below_sold", async () => {
    const owner = await registerUser(app, { email: "rem@example.com" });
    const org = await createOrg(app, owner.token, "rem-org");
    const created = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "T",
        description: "",
        timezone: "UTC",
        starts_at_local: futureStart,
        ends_at_local: futureEnd,
      },
    });
    const eventId = created.json().event.id;
    const tt = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: { name: "GA", price_cents: 0, quantity: 5 },
    });
    const ttId = tt.json().ticket_type.id;

    // Simulate 2 sold + 1 held
    const orderId = newId();
    await db.query(
      `INSERT INTO orders (id, user_id, event_id, status, total_cents, expires_at)
       VALUES ($1, $2, $3, 'pending', 0, now() + interval '10 minutes')`,
      [orderId, owner.user.id, eventId],
    );
    await db.query(
      `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents)
       VALUES ($1, $2, 1, 0)`,
      [orderId, ttId],
    );
    await db.query(
      `INSERT INTO tickets (id, order_id, ticket_type_id, event_id, holder_email, code, status)
       VALUES ($1, NULL, $2, $3, 'a@example.com', $4, 'valid'),
              ($5, NULL, $2, $3, 'b@example.com', $6, 'checked_in')`,
      [newId(), ttId, eventId, `code-${newId()}`, newId(), `code-${newId()}`],
    );

    const got = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/events/${eventId}`,
      headers: authHeader(owner.token),
    });
    assert.equal(got.json().ticket_types[0].remaining, 2); // 5 - 2 sold - 1 held

    const tooLow = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/events/${eventId}/ticket-types/${ttId}`,
      headers: authHeader(owner.token),
      payload: { quantity: 2 },
    });
    assert.equal(tooLow.statusCode, 409);
    assert.equal(errorBody(tooLow.json()).error.code, "quantity_below_sold");
  });

  it("R25 public list/detail published only", async () => {
    const owner = await registerUser(app, { email: "pub2@example.com" });
    const org = await createOrg(app, owner.token, "public-org");
    const draft = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "Draft",
        description: "",
        timezone: "UTC",
        starts_at_local: futureStart,
        ends_at_local: futureEnd,
      },
    });
    const draftId = draft.json().event.id;
    const live = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "Live",
        description: "",
        timezone: "UTC",
        starts_at_local: futureStart,
        ends_at_local: futureEnd,
      },
    });
    const liveId = live.json().event.id;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${liveId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: { name: "GA", price_cents: 0, quantity: 1 },
    });
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${liveId}/publish`,
      headers: authHeader(owner.token),
    });

    const list = await app.inject({ method: "GET", url: "/api/events" });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().items.length, 1);
    assert.equal(list.json().items[0].id, liveId);

    const filtered = await app.inject({
      method: "GET",
      url: "/api/events?org=public-org",
    });
    assert.equal(filtered.json().items.length, 1);

    const unknown = await app.inject({
      method: "GET",
      url: "/api/events?org=no-such-slug",
    });
    assert.equal(unknown.json().items.length, 0);

    const detail = await app.inject({
      method: "GET",
      url: `/api/events/${liveId}`,
    });
    assert.equal(detail.statusCode, 200);

    const draftDetail = await app.inject({
      method: "GET",
      url: `/api/events/${draftId}`,
    });
    assert.equal(draftDetail.statusCode, 404);
  });

  it("R23 cancel refunds paid tickets into ledger; pending cancelled; waitlist cleared", async () => {
    const owner = await registerUser(app, { email: "cx@example.com" });
    const buyer = await registerUser(app, { email: "cxb@example.com" });
    const waiter = await registerUser(app, { email: "cxw@example.com" });
    const org = await createOrg(app, owner.token, "cx-org");
    const created = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "CancelMe",
        description: "",
        timezone: "UTC",
        starts_at_local: futureStart,
        ends_at_local: futureEnd,
      },
    });
    const eventId = created.json().event.id as string;
    const tt = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: { name: "GA", price_cents: 1500, quantity: 2 },
    });
    const ttId = tt.json().ticket_type.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/publish`,
      headers: authHeader(owner.token),
    });

    const paid = await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "cx-paid",
      },
      payload: { items: [{ ticket_type_id: ttId, quantity: 1 }] },
    });
    assert.equal(paid.statusCode, 201);
    const pay = await app.inject({
      method: "POST",
      url: `/api/orders/${paid.json().order.id}/pay`,
      headers: authHeader(buyer.token),
      payload: { card_number: "4242424242424242" },
    });
    assert.equal(pay.statusCode, 200);

    const pending = await app.inject({
      method: "POST",
      url: `/api/events/${eventId}/orders`,
      headers: {
        ...authHeader(buyer.token),
        "idempotency-key": "cx-pend",
      },
      payload: { items: [{ ticket_type_id: ttId, quantity: 1 }] },
    });
    assert.equal(pending.statusCode, 201);

    // Waitlist may not be wired yet; insert a row to prove cancel clears it.
    await db.query(
      `INSERT INTO waitlist_entries (ticket_type_id, user_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [ttId, waiter.user.id],
    );

    const cancel = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${eventId}/cancel`,
      headers: authHeader(owner.token),
    });
    assert.equal(cancel.statusCode, 200);

    const paidOrder = await db.query<{ status: string }>(
      `SELECT status FROM orders WHERE id = $1`,
      [paid.json().order.id],
    );
    assert.equal(paidOrder.rows[0].status, "refunded");
    const pendOrder = await db.query<{ status: string }>(
      `SELECT status FROM orders WHERE id = $1`,
      [pending.json().order.id],
    );
    assert.equal(pendOrder.rows[0].status, "cancelled");

    const voids = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM tickets
       WHERE event_id = $1 AND status = 'void'`,
      [eventId],
    );
    assert.equal(Number.parseInt(voids.rows[0].n, 10) >= 1, true);

    const ledger = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/ledger`,
      headers: authHeader(owner.token),
    });
    assert.equal(ledger.statusCode, 200);
    assert.equal(ledger.json().summary.gross_cents, 1500);
    assert.equal(ledger.json().summary.refunded_cents, 1500);
    assert.equal(ledger.json().summary.net_cents, 0);

    const wait = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM waitlist_entries WHERE ticket_type_id = $1`,
      [ttId],
    );
    assert.equal(wait.rows[0].n, "0");
  });
});
