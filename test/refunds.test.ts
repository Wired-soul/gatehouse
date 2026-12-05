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

async function paidOrder(app: FastifyInstance) {
  const owner = await registerUser(app, { email: "own-r@example.com" });
  const buyer = await registerUser(app, { email: "buy-r@example.com" });
  const org = await app.inject({
    method: "POST",
    url: "/api/orgs",
    headers: authHeader(owner.token),
    payload: { name: "R", slug: `ref-${Math.random().toString(16).slice(2, 8)}` },
  });
  const orgId = org.json().org.id as string;
  const event = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events`,
    headers: authHeader(owner.token),
    payload: {
      title: "E",
      description: "",
      timezone: "UTC",
      starts_at_local: "2030-07-01T10:00",
      ends_at_local: "2030-07-01T12:00",
    },
  });
  const eventId = event.json().event.id as string;
  const tt = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
    headers: authHeader(owner.token),
    payload: { name: "GA", price_cents: 1000, quantity: 10 },
  });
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
      "idempotency-key": `o-${Math.random().toString(16).slice(2)}`,
    },
    payload: {
      items: [{ ticket_type_id: tt.json().ticket_type.id, quantity: 2 }],
    },
  });
  const pay = await app.inject({
    method: "POST",
    url: `/api/orders/${order.json().order.id}/pay`,
    headers: authHeader(buyer.token),
    payload: { card_number: "4242424242424242" },
  });
  return {
    owner,
    buyer,
    orgId,
    orderId: order.json().order.id as string,
    tickets: pay.json().tickets as Array<{ id: string }>,
  };
}

describe("R32–R33 refunds and ledger", () => {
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

  it("R32 partial then full refund; ledger summary matches", async () => {
    const ctx = await paidOrder(app);
    const partial = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(ctx.owner.token),
        "idempotency-key": "ref-1",
      },
      payload: { ticket_ids: [ctx.tickets[0].id] },
    });
    assert.equal(partial.statusCode, 201);
    assert.equal(partial.json().order.status, "partially_refunded");

    const full = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(ctx.owner.token),
        "idempotency-key": "ref-2",
      },
      payload: { ticket_ids: [ctx.tickets[1].id] },
    });
    assert.equal(full.statusCode, 201);
    assert.equal(full.json().order.status, "refunded");

    const ledger = await app.inject({
      method: "GET",
      url: `/api/orgs/${ctx.orgId}/ledger`,
      headers: authHeader(ctx.owner.token),
    });
    assert.equal(ledger.statusCode, 200);
    assert.equal(ledger.json().summary.gross_cents, 2000);
    assert.equal(ledger.json().summary.refunded_cents, 2000);
    assert.equal(ledger.json().summary.net_cents, 0);

    // Same key after full refund replays original 201 (not invalid_order_state).
    const replay = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(ctx.owner.token),
        "idempotency-key": "ref-2",
      },
      payload: { ticket_ids: [ctx.tickets[1].id] },
    });
    assert.equal(replay.statusCode, 201);
    assert.equal(replay.json().order.id, full.json().order.id);
    assert.equal(replay.json().refund.id, full.json().refund.id);
  });

  it("R32 staff forbidden; already_refunded; ticket_checked_in", async () => {
    const ctx = await paidOrder(app);
    const staff = await registerUser(app, { email: "stf-r@example.com" });
    await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/members`,
      headers: authHeader(ctx.owner.token),
      payload: { email: staff.user.email, role: "staff" },
    });
    const forbidden = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(staff.token),
        "idempotency-key": "ref-s",
      },
      payload: { ticket_ids: [ctx.tickets[0].id] },
    });
    assert.equal(forbidden.statusCode, 403);

    await db.query(`UPDATE tickets SET status = 'checked_in', checked_in_at = now() WHERE id = $1`, [
      ctx.tickets[1].id,
    ]);
    const checked = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(ctx.owner.token),
        "idempotency-key": "ref-ci",
      },
      payload: { ticket_ids: [ctx.tickets[1].id] },
    });
    assert.equal(checked.statusCode, 409);
    assert.equal(errorBody(checked.json()).error.code, "ticket_checked_in");

    await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(ctx.owner.token),
        "idempotency-key": "ref-ok",
      },
      payload: { ticket_ids: [ctx.tickets[0].id] },
    });
    const again = await app.inject({
      method: "POST",
      url: `/api/orgs/${ctx.orgId}/orders/${ctx.orderId}/refunds`,
      headers: {
        ...authHeader(ctx.owner.token),
        "idempotency-key": "ref-again",
      },
      payload: { ticket_ids: [ctx.tickets[0].id] },
    });
    assert.equal(again.statusCode, 409);
    assert.equal(errorBody(again.json()).error.code, "already_refunded");
  });

  it("R56 lead refunds led events; ledger scoped; concurrent same key once", async () => {
    const owner = await registerUser(app, { email: "own-lead-r@example.com" });
    const lead = await registerUser(app, { email: "lead-r@example.com" });
    const buyer = await registerUser(app, { email: "buy-lead-r@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "LR", slug: `lr-${Math.random().toString(16).slice(2, 8)}` },
    });
    const orgId = org.json().org.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/members`,
      headers: authHeader(owner.token),
      payload: { email: lead.user.email, role: "staff" },
    });
    const teamA = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/teams`,
      headers: authHeader(owner.token),
      payload: { name: "A" },
    });
    const teamB = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/teams`,
      headers: authHeader(owner.token),
      payload: { name: "B" },
    });
    const aId = teamA.json().team.id as string;
    const bId = teamB.json().team.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/teams/${aId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: lead.user.id, role: "lead" },
    });

    async function paidOnTeam(teamId: string | null, slug: string) {
      const event = await app.inject({
        method: "POST",
        url: `/api/orgs/${orgId}/events`,
        headers: authHeader(owner.token),
        payload: {
          title: slug,
          description: "",
          timezone: "UTC",
          starts_at_local: "2030-07-01T10:00",
          ends_at_local: "2030-07-01T12:00",
          ...(teamId ? { team_id: teamId } : {}),
        },
      });
      const eventId = event.json().event.id as string;
      const tt = await app.inject({
        method: "POST",
        url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
        headers: authHeader(owner.token),
        payload: { name: "GA", price_cents: 1000, quantity: 5 },
      });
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
          "idempotency-key": `lo-${slug}-${Math.random().toString(16).slice(2)}`,
        },
        payload: {
          items: [{ ticket_type_id: tt.json().ticket_type.id, quantity: 1 }],
        },
      });
      const pay = await app.inject({
        method: "POST",
        url: `/api/orders/${order.json().order.id}/pay`,
        headers: authHeader(buyer.token),
        payload: { card_number: "4242424242424242" },
      });
      return {
        orderId: order.json().order.id as string,
        ticketId: (pay.json().tickets as Array<{ id: string }>)[0].id,
      };
    }

    const led = await paidOnTeam(aId, "led");
    // Null-team events are visible to team-scoped staff but not led → 403.
    const unled = await paidOnTeam(null, "unled");
    // Other team is hidden → 404 (not 403).
    const hidden = await paidOnTeam(bId, "hid");

    const ok = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/orders/${led.orderId}/refunds`,
      headers: {
        ...authHeader(lead.token),
        "idempotency-key": "lead-ref-ok",
      },
      payload: { ticket_ids: [led.ticketId] },
    });
    assert.equal(ok.statusCode, 201);

    const deny = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/orders/${unled.orderId}/refunds`,
      headers: {
        ...authHeader(lead.token),
        "idempotency-key": "lead-ref-deny",
      },
      payload: { ticket_ids: [unled.ticketId] },
    });
    assert.equal(deny.statusCode, 403);

    const hiddenRes = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/orders/${hidden.orderId}/refunds`,
      headers: {
        ...authHeader(lead.token),
        "idempotency-key": "lead-ref-hid",
      },
      payload: { ticket_ids: [hidden.ticketId] },
    });
    assert.equal(hiddenRes.statusCode, 404);

    const leadLedger = await app.inject({
      method: "GET",
      url: `/api/orgs/${orgId}/ledger`,
      headers: authHeader(lead.token),
    });
    assert.equal(leadLedger.statusCode, 200);
    assert.equal(leadLedger.json().summary.gross_cents, 1000);
    assert.equal(leadLedger.json().summary.refunded_cents, 1000);

    const ownerLedger = await app.inject({
      method: "GET",
      url: `/api/orgs/${orgId}/ledger`,
      headers: authHeader(owner.token),
    });
    assert.equal(ownerLedger.json().summary.gross_cents, 3000);
    assert.equal(ownerLedger.json().summary.refunded_cents, 1000);

    // Concurrent same key on a fresh paid order → one refund, all replay.
    const again = await paidOnTeam(aId, "conc");
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({
          method: "POST",
          url: `/api/orgs/${orgId}/orders/${again.orderId}/refunds`,
          headers: {
            ...authHeader(lead.token),
            "idempotency-key": "lead-ref-conc",
          },
          payload: { ticket_ids: [again.ticketId] },
        }),
      ),
    );
    assert.ok(results.every((r) => r.statusCode === 201));
    const refundIds = new Set(
      results.map((r) => (r.json() as { refund: { id: string } }).refund.id),
    );
    assert.equal(refundIds.size, 1);
    const refundCount = await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM ledger_entries WHERE order_id = $1 AND type = 'refund'`,
      [again.orderId],
    );
    assert.equal(refundCount.rows[0].n, 1);
  });

  it("R33 ledger gross/refunded/net after concurrent buy and refund", async () => {
    const owner = await registerUser(app, { email: "own-l@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "L", slug: `led-${Math.random().toString(16).slice(2, 8)}` },
    });
    const orgId = org.json().org.id as string;
    const event = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "E",
        description: "",
        timezone: "UTC",
        starts_at_local: "2030-07-01T10:00",
        ends_at_local: "2030-07-01T12:00",
      },
    });
    const eventId = event.json().event.id as string;
    const tt = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: { name: "GA", price_cents: 500, quantity: 20 },
    });
    const ttId = tt.json().ticket_type.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/publish`,
      headers: authHeader(owner.token),
    });

    const buyers = [];
    for (let i = 0; i < 5; i++) {
      buyers.push(
        await registerUser(app, { email: `lb${i}@example.com` }),
      );
    }
    const paid = await Promise.all(
      buyers.map(async (b, i) => {
        const order = await app.inject({
          method: "POST",
          url: `/api/events/${eventId}/orders`,
          headers: {
            ...authHeader(b.token),
            "idempotency-key": `lb-o-${i}`,
          },
          payload: { items: [{ ticket_type_id: ttId, quantity: 2 }] },
        });
        const pay = await app.inject({
          method: "POST",
          url: `/api/orders/${order.json().order.id}/pay`,
          headers: authHeader(b.token),
          payload: { card_number: "4242424242424242" },
        });
        return {
          orderId: order.json().order.id as string,
          tickets: pay.json().tickets as Array<{ id: string }>,
        };
      }),
    );

    await Promise.all(
      paid.map((p, i) =>
        app.inject({
          method: "POST",
          url: `/api/orgs/${orgId}/orders/${p.orderId}/refunds`,
          headers: {
            ...authHeader(owner.token),
            "idempotency-key": `lb-r-${i}`,
          },
          payload: { ticket_ids: [p.tickets[0].id] },
        }),
      ),
    );

    const ledger = await app.inject({
      method: "GET",
      url: `/api/orgs/${orgId}/ledger`,
      headers: authHeader(owner.token),
    });
    assert.equal(ledger.statusCode, 200);
    // 5 orders × 1000 = 5000 gross; 5 partial refunds × 500 = 2500
    assert.equal(ledger.json().summary.gross_cents, 5000);
    assert.equal(ledger.json().summary.refunded_cents, 2500);
    assert.equal(ledger.json().summary.net_cents, 2500);
  });
});
