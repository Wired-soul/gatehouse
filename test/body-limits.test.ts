import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import {
  authHeader,
  buildApp,
  errorBody,
  registerUser,
} from "./helpers.js";

const JSON_LIMIT = 1_048_576;
const COVER_LIMIT = 5_242_880;
const CSV_LIMIT = 1_048_576;

function multipartBody(
  boundary: string,
  fieldName: string,
  filename: string,
  contentType: string,
  data: Buffer,
): Buffer {
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return Buffer.concat([head, data, tail]);
}

describe("R3/R body limits → 413 payload_too_large", () => {
  let app: FastifyInstance;
  let token: string;
  let orgId: string;

  before(async () => {
    ({ app } = await buildApp());
    const owner = await registerUser(app, { email: "limits@example.com" });
    token = owner.token;
    const org = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: authHeader(token),
      payload: { name: "Limits", slug: "limits-org" },
    });
    assert.equal(org.statusCode, 201);
    orgId = org.json().org.id;
  });

  after(async () => {
    await app.close();
  });

  it("JSON body over 1 MB returns 413 payload_too_large", async () => {
    const big = "x".repeat(JSON_LIMIT + 1);
    const res = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: {
        "content-type": "application/json",
        ...authHeader(token),
      },
      payload: JSON.stringify({ name: big, slug: "acme" }),
    });
    assert.equal(res.statusCode, 413);
    const body = errorBody(res.json());
    assert.equal(body.error.code, "payload_too_large");
    assert.equal(typeof body.error.message, "string");
  });

  it("cover multipart over 5_242_880 bytes returns 413 after auth", async () => {
    const boundary = "gatehouseboundary";
    const data = Buffer.alloc(COVER_LIMIT + 1, 1);
    const payload = multipartBody(boundary, "file", "big.png", "image/png", data);
    const res = await app.inject({
      method: "PUT",
      url: `/api/orgs/${orgId}/events/e1/cover`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...authHeader(token),
      },
      payload,
    });
    assert.equal(res.statusCode, 413);
    assert.equal(errorBody(res.json()).error.code, "payload_too_large");
  });

  it("CSV multipart over 1_048_576 bytes returns 413 after auth", async () => {
    const boundary = "gatehouseboundary";
    const data = Buffer.alloc(CSV_LIMIT + 1, 0x61);
    const payload = multipartBody(
      boundary,
      "file",
      "big.csv",
      "text/csv",
      data,
    );
    const res = await app.inject({
      method: "POST",
      url: `/api/orgs/${orgId}/events/e1/attendees/import`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...authHeader(token),
      },
      payload,
    });
    assert.equal(res.statusCode, 413);
    assert.equal(errorBody(res.json()).error.code, "payload_too_large");
  });

  it("cover without auth returns 401 before reading", async () => {
    const boundary = "gatehouseboundary";
    const data = Buffer.alloc(100, 1);
    const payload = multipartBody(boundary, "file", "x.png", "image/png", data);
    const res = await app.inject({
      method: "PUT",
      url: `/api/orgs/${orgId}/events/e1/cover`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload,
    });
    assert.equal(res.statusCode, 401);
    assert.equal(errorBody(res.json()).error.code, "unauthenticated");
  });
});
