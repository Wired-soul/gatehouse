import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newId } from "../src/ids.js";

describe("R7 opaque IDs", () => {
  it("generates unguessable opaque string IDs", () => {
    const a = newId();
    const b = newId();
    assert.equal(typeof a, "string");
    assert.ok(a.length >= 20);
    assert.notEqual(a, b);
    assert.equal(/^\d+$/.test(a), false);
  });
});
