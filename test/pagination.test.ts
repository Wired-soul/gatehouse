import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "../src/errors.js";
import { encodeCursor, parsePagination } from "../src/pagination.js";

describe("R6 pagination", () => {
  it("defaults limit to 50", () => {
    const p = parsePagination({});
    assert.equal(p.limit, 50);
    assert.equal(p.cursor, null);
  });

  it("clamps limit over 100 to 100", () => {
    assert.equal(parsePagination({ limit: "101" }).limit, 100);
    assert.equal(parsePagination({ limit: "999" }).limit, 100);
  });

  it("rejects limit under 1 with validation_error", () => {
    assert.throws(
      () => parsePagination({ limit: "0" }),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.code === "validation_error",
    );
    assert.throws(
      () => parsePagination({ limit: "-3" }),
      (err: unknown) => err instanceof AppError && err.code === "validation_error",
    );
  });

  it("rejects non-integer limit strings and floats", () => {
    assert.throws(
      () => parsePagination({ limit: "1.5" }),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.code === "validation_error",
    );
    assert.throws(
      () => parsePagination({ limit: "1abc" }),
      (err: unknown) =>
        err instanceof AppError && err.code === "validation_error",
    );
    assert.throws(
      () => parsePagination({ limit: 1.5 }),
      (err: unknown) =>
        err instanceof AppError && err.code === "validation_error",
    );
  });

  it("rejects a cursor the server did not issue", () => {
    assert.throws(
      () => parsePagination({ cursor: "not-issued" }),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.code === "validation_error",
    );
  });

  it("accepts a cursor the server issued", () => {
    const issued = encodeCursor({
      createdAt: "2026-01-01T00:00:00.000Z",
      id: "abc",
    });
    const p = parsePagination({ cursor: issued });
    assert.equal(p.cursor?.id, "abc");
  });

  it("rejects a forged unsigned cursor payload", () => {
    const body = Buffer.from(
      JSON.stringify({ createdAt: "2026-01-01T00:00:00.000Z", id: "forged" }),
      "utf8",
    ).toString("base64url");
    assert.throws(
      () => parsePagination({ cursor: `v1:${body}.fakesig` }),
      (err: unknown) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.code === "validation_error",
    );
  });
});
