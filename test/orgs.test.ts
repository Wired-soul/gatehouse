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

async function createOrg(
  app: FastifyInstance,
  token: string,
  slug: string,
  name = "Acme",
) {
  const res = await app.inject({
    method: "POST",
    url: "/api/orgs",
    headers: authHeader(token),
    payload: { name, slug },
  });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().org as { id: string; name: string; slug: string };
}

describe("R14–R18 orgs and members", () => {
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

  it("R14 create/list orgs; invalid and duplicate slug", async () => {
    const owner = await registerUser(app, { email: "owner@example.com" });
    const other = await registerUser(app, { email: "other@example.com" });

    const created = await createOrg(app, owner.token, "acme-co");
    assert.equal(created.slug, "acme-co");

    const bad = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "X", slug: "BAD" },
    });
    assert.equal(bad.statusCode, 400);
    assert.equal(errorBody(bad.json()).error.code, "validation_error");

    const dup = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(owner.token),
      payload: { name: "X", slug: "acme-co" },
    });
    assert.equal(dup.statusCode, 409);
    assert.equal(errorBody(dup.json()).error.code, "slug_taken");

    const list = await app.inject({
      method: "GET",
      url: "/api/orgs",
      headers: authHeader(owner.token),
    });
    assert.equal(list.statusCode, 200);
    const items = list.json().items as Array<{
      id: string;
      name: string;
      slug: string;
      role: string;
    }>;
    assert.equal(items.length, 1);
    assert.equal(items[0].id, created.id);
    assert.equal(items[0].name, created.name);
    assert.equal(items[0].slug, created.slug);
    assert.equal(items[0].role, "owner");
    assert.equal("org" in items[0], false);

    const otherList = await app.inject({
      method: "GET",
      url: "/api/orgs",
      headers: authHeader(other.token),
    });
    assert.equal(otherList.json().items.length, 0);
  });

  it("R4/R15 get org: member 200, outsider 404, unauth 401", async () => {
    const owner = await registerUser(app, { email: "owner2@example.com" });
    const outsider = await registerUser(app, { email: "out@example.com" });
    const org = await createOrg(app, owner.token, "org-get");

    const ok = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}`,
      headers: authHeader(owner.token),
    });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json().org.id, org.id);

    const denied = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}`,
      headers: authHeader(outsider.token),
    });
    assert.equal(denied.statusCode, 404);
    assert.equal(errorBody(denied.json()).error.code, "not_found");

    const unauth = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}`,
    });
    assert.equal(unauth.statusCode, 401);
  });

  it("R16–R17 members list/add with tenant and role checks", async () => {
    const owner = await registerUser(app, { email: "owner3@example.com" });
    const staffUser = await registerUser(app, {
      email: "staff@example.com",
      name: "Staff",
    });
    const outsider = await registerUser(app, { email: "out3@example.com" });
    const org = await createOrg(app, owner.token, "org-members");

    const added = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(owner.token),
      payload: { email: "staff@example.com", role: "staff" },
    });
    assert.equal(added.statusCode, 201);
    assert.equal(added.json().role, "staff");
    assert.equal(added.json().user.email, "staff@example.com");

    const unknown = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(owner.token),
      payload: { email: "nope@example.com", role: "staff" },
    });
    assert.equal(unknown.statusCode, 404);

    const again = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(owner.token),
      payload: { email: "staff@example.com", role: "owner" },
    });
    assert.equal(again.statusCode, 409);
    assert.equal(errorBody(again.json()).error.code, "already_member");

    const staffAdd = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(staffUser.token),
      payload: { email: "out3@example.com", role: "staff" },
    });
    assert.equal(staffAdd.statusCode, 403);
    assert.equal(errorBody(staffAdd.json()).error.code, "forbidden");

    const outAdd = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(outsider.token),
      payload: { email: "out3@example.com", role: "staff" },
    });
    assert.equal(outAdd.statusCode, 404);

    const members = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(owner.token),
    });
    assert.equal(members.statusCode, 200);
    assert.equal(members.json().items.length, 2);

    const outMembers = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(outsider.token),
    });
    assert.equal(outMembers.statusCode, 404);
  });

  it("R18 patch/delete members and last_owner", async () => {
    const owner = await registerUser(app, { email: "owner4@example.com" });
    const coOwner = await registerUser(app, { email: "co@example.com" });
    const org = await createOrg(app, owner.token, "org-last");

    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(owner.token),
      payload: { email: "co@example.com", role: "owner" },
    });

    const demoteSelfAlone = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/members/${owner.user.id}`,
      headers: authHeader(owner.token),
      payload: { role: "staff" },
    });
    // still two owners — demoting one owner to staff is fine
    assert.equal(demoteSelfAlone.statusCode, 200);

    const promoteBack = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/members/${owner.user.id}`,
      headers: authHeader(coOwner.token),
      payload: { role: "owner" },
    });
    assert.equal(promoteBack.statusCode, 200);

    // leave only one owner
    const demoteCo = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/members/${coOwner.user.id}`,
      headers: authHeader(owner.token),
      payload: { role: "staff" },
    });
    assert.equal(demoteCo.statusCode, 200);

    const lastDemote = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/members/${owner.user.id}`,
      headers: authHeader(owner.token),
      payload: { role: "staff" },
    });
    assert.equal(lastDemote.statusCode, 409);
    assert.equal(errorBody(lastDemote.json()).error.code, "last_owner");

    const lastDelete = await app.inject({
      method: "DELETE",
      url: `/api/orgs/${org.id}/members/${owner.user.id}`,
      headers: authHeader(owner.token),
    });
    assert.equal(lastDelete.statusCode, 409);
    assert.equal(errorBody(lastDelete.json()).error.code, "last_owner");

    const delStaff = await app.inject({
      method: "DELETE",
      url: `/api/orgs/${org.id}/members/${coOwner.user.id}`,
      headers: authHeader(owner.token),
    });
    assert.equal(delStaff.statusCode, 204);
  });

  it("R18 concurrent double-demote leaves exactly one owner", async () => {
    const a = await registerUser(app, { email: "a@example.com" });
    const b = await registerUser(app, { email: "b@example.com" });
    const org = await createOrg(app, a.token, "org-race");

    const add = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/members`,
      headers: authHeader(a.token),
      payload: { email: "b@example.com", role: "owner" },
    });
    assert.equal(add.statusCode, 201);

    const [r1, r2] = await Promise.all([
      app.inject({
        method: "PATCH",
        url: `/api/orgs/${org.id}/members/${b.user.id}`,
        headers: authHeader(a.token),
        payload: { role: "staff" },
      }),
      app.inject({
        method: "PATCH",
        url: `/api/orgs/${org.id}/members/${a.user.id}`,
        headers: authHeader(b.token),
        payload: { role: "staff" },
      }),
    ]);

    const codes = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    assert.equal(codes[0], 200);
    // Loser is either last_owner (409) if still owner under the lock, or
    // forbidden (403) if already demoted — precedence prefers 403 over 409.
    assert.ok(codes[1] === 409 || codes[1] === 403, `unexpected ${codes}`);
    if (codes[1] === 409) {
      const conflict = r1.statusCode === 409 ? r1 : r2;
      assert.equal(errorBody(conflict.json()).error.code, "last_owner");
    }

    const owners = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM memberships
       WHERE org_id = $1 AND role = 'owner'`,
      [org.id],
    );
    assert.equal(Number.parseInt(owners.rows[0].count, 10), 1);
  });
});
