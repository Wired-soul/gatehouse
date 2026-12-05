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

async function createOrg(app: FastifyInstance, token: string, slug: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/orgs",
    headers: authHeader(token),
    payload: { name: "Org", slug },
  });
  assert.equal(res.statusCode, 201);
  return res.json().org as { id: string; slug: string };
}

async function addStaff(
  app: FastifyInstance,
  ownerToken: string,
  orgId: string,
  email: string,
) {
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/members`,
    headers: authHeader(ownerToken),
    payload: { email, role: "staff" },
  });
  assert.equal(res.statusCode, 201);
}

async function createTeam(
  app: FastifyInstance,
  token: string,
  orgId: string,
  name: string,
  parent_team_id?: string | null,
) {
  const payload: Record<string, unknown> = { name };
  if (parent_team_id !== undefined) payload.parent_team_id = parent_team_id;
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${orgId}/teams`,
    headers: authHeader(token),
    payload,
  });
  return res;
}

const eventBody = {
  title: "E",
  description: "",
  timezone: "UTC",
  starts_at_local: "2030-06-01T10:00",
  ends_at_local: "2030-06-01T12:00",
};

describe("R49–R55 teams", () => {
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

  it("R51–R52 depth, cycle, not_empty", async () => {
    const owner = await registerUser(app, { email: "o@example.com" });
    const org = await createOrg(app, owner.token, "depth-org");

    const root = await createTeam(app, owner.token, org.id, "L1");
    assert.equal(root.statusCode, 201);
    let parent = root.json().team.id as string;
    for (let i = 2; i <= 5; i++) {
      const child = await createTeam(app, owner.token, org.id, `L${i}`, parent);
      assert.equal(child.statusCode, 201, `level ${i}`);
      parent = child.json().team.id;
    }
    const tooDeep = await createTeam(app, owner.token, org.id, "L6", parent);
    assert.equal(tooDeep.statusCode, 400);
    assert.equal(errorBody(tooDeep.json()).error.code, "team_too_deep");

    const cycle = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/teams/${root.json().team.id}`,
      headers: authHeader(owner.token),
      payload: { parent_team_id: parent },
    });
    assert.equal(cycle.statusCode, 400);
    assert.equal(errorBody(cycle.json()).error.code, "team_cycle");

    const delRoot = await app.inject({
      method: "DELETE",
      url: `/api/orgs/${org.id}/teams/${root.json().team.id}`,
      headers: authHeader(owner.token),
    });
    assert.equal(delRoot.statusCode, 409);
    assert.equal(errorBody(delRoot.json()).error.code, "team_not_empty");
  });

  it("R53 first/last team owner-only; already_member; org remove clears", async () => {
    const owner = await registerUser(app, { email: "own@example.com" });
    const staff = await registerUser(app, { email: "stf@example.com" });
    const other = await registerUser(app, { email: "oth@example.com" });
    const org = await createOrg(app, owner.token, "mem-org");
    await addStaff(app, owner.token, org.id, staff.user.email);
    await addStaff(app, owner.token, org.id, other.user.email);

    const team = await createTeam(app, owner.token, org.id, "Music");
    const teamId = team.json().team.id as string;

    const leadFirst = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${teamId}/members`,
      headers: authHeader(staff.token),
      payload: { user_id: staff.user.id, role: "lead" },
    });
    assert.equal(leadFirst.statusCode, 403);

    const addLead = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${teamId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: staff.user.id, role: "lead" },
    });
    assert.equal(addLead.statusCode, 201);

    const dup = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${teamId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: staff.user.id, role: "member" },
    });
    assert.equal(dup.statusCode, 409);
    assert.equal(errorBody(dup.json()).error.code, "already_member");

    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${teamId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: other.user.id, role: "member" },
    });

    const leadAddOutside = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${teamId}/members`,
      headers: authHeader(staff.token),
      payload: {
        user_id: (await registerUser(app, { email: "new@example.com" })).user
          .id,
        role: "member",
      },
    });
    // new user not even org member → 404
    assert.equal(leadAddOutside.statusCode, 404);

    const selfLast = await app.inject({
      method: "DELETE",
      url: `/api/orgs/${org.id}/teams/${teamId}/members/${staff.user.id}`,
      headers: authHeader(staff.token),
    });
    assert.equal(selfLast.statusCode, 403);

    await app.inject({
      method: "DELETE",
      url: `/api/orgs/${org.id}/members/${other.user.id}`,
      headers: authHeader(owner.token),
    });
    const members = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/teams/${teamId}/members`,
      headers: authHeader(owner.token),
    });
    assert.equal(members.statusCode, 200);
    assert.equal(
      members.json().items.some(
        (i: { user: { id: string } }) => i.user.id === other.user.id,
      ),
      false,
    );
  });

  it("R54 Music cannot see Toronto or Toronto Sports; 404 vs 403", async () => {
    const owner = await registerUser(app, { email: "own2@example.com" });
    const musicStaff = await registerUser(app, { email: "music@example.com" });
    const org = await createOrg(app, owner.token, "toronto-org");
    await addStaff(app, owner.token, org.id, musicStaff.user.email);

    const toronto = await createTeam(app, owner.token, org.id, "Toronto");
    const torontoId = toronto.json().team.id as string;
    const music = await createTeam(
      app,
      owner.token,
      org.id,
      "Music",
      torontoId,
    );
    const musicId = music.json().team.id as string;
    const sports = await createTeam(
      app,
      owner.token,
      org.id,
      "Sports",
      torontoId,
    );
    const sportsId = sports.json().team.id as string;

    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${musicId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: musicStaff.user.id, role: "lead" },
    });

    const noTeam = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: { ...eventBody, title: "NoTeam" },
    });
    const torontoEv = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: { ...eventBody, title: "TorontoEv", team_id: torontoId },
    });
    const musicEv = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: { ...eventBody, title: "MusicEv", team_id: musicId },
    });
    const sportsEv = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(owner.token),
      payload: { ...eventBody, title: "SportsEv", team_id: sportsId },
    });

    const list = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(musicStaff.token),
    });
    assert.equal(list.statusCode, 200);
    const titles = list.json().items.map((e: { title: string }) => e.title);
    assert.ok(titles.includes("NoTeam"));
    assert.ok(titles.includes("MusicEv"));
    assert.ok(!titles.includes("TorontoEv"));
    assert.ok(!titles.includes("SportsEv"));

    const hidden = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/events/${torontoEv.json().event.id}`,
      headers: authHeader(musicStaff.token),
    });
    assert.equal(hidden.statusCode, 404);

    const visible = await app.inject({
      method: "GET",
      url: `/api/orgs/${org.id}/events/${musicEv.json().event.id}`,
      headers: authHeader(musicStaff.token),
    });
    assert.equal(visible.statusCode, 200);

    // Visible but cannot cancel (owner-only) → 403
    const cancel = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events/${musicEv.json().event.id}/cancel`,
      headers: authHeader(musicStaff.token),
    });
    assert.equal(cancel.statusCode, 403);

    // Lead cannot move to null
    const toNull = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/events/${musicEv.json().event.id}`,
      headers: authHeader(musicStaff.token),
      payload: { team_id: null },
    });
    assert.equal(toNull.statusCode, 403);

    void noTeam;
  });

  it("R55 lead can move event between teams they lead; staff cannot set uncovered team", async () => {
    const owner = await registerUser(app, { email: "own55@example.com" });
    const lead = await registerUser(app, { email: "lead55@example.com" });
    const org = await createOrg(app, owner.token, "move-org");
    await addStaff(app, owner.token, org.id, lead.user.email);
    const a = await createTeam(app, owner.token, org.id, "A");
    const b = await createTeam(app, owner.token, org.id, "B");
    const aId = a.json().team.id as string;
    const bId = b.json().team.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${aId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: lead.user.id, role: "lead" },
    });
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${bId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: lead.user.id, role: "lead" },
    });
    const created = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(lead.token),
      payload: { ...eventBody, title: "Movable", team_id: aId },
    });
    assert.equal(created.statusCode, 201);
    const eventId = created.json().event.id as string;

    const moved = await app.inject({
      method: "PATCH",
      url: `/api/orgs/${org.id}/events/${eventId}`,
      headers: authHeader(lead.token),
      payload: { team_id: bId },
    });
    assert.equal(moved.statusCode, 200);
    assert.equal(moved.json().event.team_id, bId);

    const c = await createTeam(app, owner.token, org.id, "C");
    const uncovered = await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/events`,
      headers: authHeader(lead.token),
      payload: { ...eventBody, title: "Nope", team_id: c.json().team.id },
    });
    assert.equal(uncovered.statusCode, 403);
  });

  it("R51 staff cannot create root; lead can create child", async () => {
    const owner = await registerUser(app, { email: "own3@example.com" });
    const staff = await registerUser(app, { email: "stf3@example.com" });
    const org = await createOrg(app, owner.token, "create-org");
    await addStaff(app, owner.token, org.id, staff.user.email);
    const root = await createTeam(app, owner.token, org.id, "Root");
    const rootId = root.json().team.id as string;
    await app.inject({
      method: "POST",
      url: `/api/orgs/${org.id}/teams/${rootId}/members`,
      headers: authHeader(owner.token),
      payload: { user_id: staff.user.id, role: "lead" },
    });

    const staffRoot = await createTeam(app, staff.token, org.id, "Nope");
    assert.equal(staffRoot.statusCode, 403);

    const child = await createTeam(app, staff.token, org.id, "Child", rootId);
    assert.equal(child.statusCode, 201);
  });
});
