import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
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
import { processOneDelivery } from "../src/webhooks/worker.js";

describe("R40–R43 webhooks", () => {
  let app: FastifyInstance;
  let db: Db;
  let received: Array<{
    headers: http.IncomingHttpHeaders;
    body: string;
  }>;
  let server: http.Server;
  let port: number;

  before(async () => {
    received = [];
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        received.push({
          headers: req.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.statusCode = 200;
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("no port");
    port = addr.port;

    ({ app, db } = await buildApp({
      env: { WEBHOOK_ALLOWED_HOSTS: "127.0.0.1" },
    }));
  });

  after(async () => {
    await app.close();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(async () => {
    await resetDb(db);
    received = [];
  });

  it("R40 create shows secret once; list omits; staff 403; outsider 404", async () => {
    const owner = await registerUser(app, { email: "wh-o@example.com" });
    const staff = await registerUser(app, { email: "wh-s@example.com" });
    const out = await registerUser(app, { email: "wh-x@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "W", slug: `wh-${Math.random().toString(16).slice(2, 8)}` },
    });
    const orgId = org.json().org.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/members`,
      headers: authHeader(owner.token),
      payload: { email: staff.user.email, role: "staff" },
    });

    const created = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/webhooks`,
      headers: authHeader(owner.token),
      payload: {
        url: `http://127.0.0.1:${port}/hook`,
        events: ["order.paid"],
      },
    });
    assert.equal(created.statusCode, 201);
    assert.ok(typeof created.json().secret === "string");
    assert.ok(created.json().secret.length >= 32);
    assert.equal(created.json().webhook.events[0], "order.paid");

    const list = await app.inject({
      method: "GET",
      url: `/api/orgs/${orgId}/webhooks`,
      headers: authHeader(owner.token),
    });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().items.length, 1);
    assert.equal("secret" in list.json().items[0], false);

    const st = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/webhooks`,
      headers: authHeader(staff.token),
      payload: {
        url: `http://127.0.0.1:${port}/hook`,
        events: ["order.paid"],
      },
    });
    assert.equal(st.statusCode, 403);

    const ox = await app.inject({
      method: "GET",
      url: `/api/orgs/${orgId}/webhooks`,
      headers: authHeader(out.token),
    });
    assert.equal(ox.statusCode, 404);
  });

  it("R42 rejects private hosts unless allowlisted", async () => {
    const owner = await registerUser(app, { email: "wh-u@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "U", slug: `whu-${Math.random().toString(16).slice(2, 8)}` },
    });
    const orgId = org.json().org.id as string;
    const bad = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/webhooks`,
      headers: authHeader(owner.token),
      payload: {
        url: "http://10.0.0.1/hook",
        events: ["order.paid"],
      },
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(errorBody(bad.json()).error.code, "validation_error");
  });

  it("R41/R43 order.paid delivers signed JSON without ticket codes", async () => {
    const owner = await registerUser(app, { email: "wh-d@example.com" });
    const buyer = await registerUser(app, { email: "wh-b@example.com" });
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "D", slug: `whd-${Math.random().toString(16).slice(2, 8)}` },
    });
    const orgId = org.json().org.id as string;
    const hook = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/webhooks`,
      headers: authHeader(owner.token),
      payload: {
        url: `http://127.0.0.1:${port}/hook`,
        events: ["order.paid", "order.refunded"],
      },
    });
    assert.equal(hook.statusCode, 201);
    const secret = hook.json().secret as string;
    const webhookId = hook.json().webhook.id as string;

    const event = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events`,
      headers: authHeader(owner.token),
      payload: {
        title: "E",
        description: "",
        timezone: "UTC",
        starts_at_local: "2030-10-01T10:00",
        ends_at_local: "2030-10-01T12:00",
      },
    });
    const eventId = event.json().event.id as string;
    const tt = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
      headers: authHeader(owner.token),
      payload: { name: "GA", price_cents: 500, quantity: 5 },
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
        "idempotency-key": "wh-o1",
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
    assert.equal(pay.statusCode, 200);

    assert.equal(await processOneDelivery(app), true);
    assert.equal(received.length, 1);
    const msg = received[0];
    const body = JSON.parse(msg.body) as {
      id: string;
      type: string;
      data: { tickets?: Array<{ code?: string }> };
    };
    assert.equal(body.type, "order.paid");
    assert.ok(body.id.startsWith("order.paid:"));
    assert.ok(Array.isArray(body.data.tickets));
    assert.equal(
      body.data.tickets!.every((t) => t.code === undefined),
      true,
    );

    const ts = msg.headers["x-gatehouse-timestamp"];
    const sig = msg.headers["x-gatehouse-signature"];
    assert.ok(typeof ts === "string");
    assert.ok(typeof sig === "string");
    const expect = `sha256=${createHmac("sha256", secret)
      .update(`${ts}.${msg.body}`)
      .digest("hex")}`;
    assert.equal(sig, expect);

    const deliveries = await app.inject({
      method: "GET",
      url: `/api/orgs/${orgId}/webhooks/${webhookId}/deliveries`,
      headers: authHeader(owner.token),
    });
    assert.equal(deliveries.statusCode, 200);
    assert.equal(deliveries.json().items.length, 1);
    assert.equal(deliveries.json().items[0].status_code, 200);
  });
});
