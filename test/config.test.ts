import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";

describe("R8 env defaults", () => {
  it("loads ORDER_HOLD_SECONDS default 600", () => {
    const cfg = loadConfig({
      PORT: "8080",
      DATABASE_URL: "postgresql://app:x@db:5432/app",
    });
    assert.equal(cfg.orderHoldSeconds, 600);
    assert.equal(cfg.webhookRetryBaseSeconds, 2);
    assert.deepEqual(cfg.webhookAllowedHosts, []);
    assert.equal(cfg.port, 8080);
  });

  it("parses overrides and WEBHOOK_ALLOWED_HOSTS", () => {
    const cfg = loadConfig({
      PORT: "8080",
      DATABASE_URL: "postgresql://app:x@db:5432/app",
      ORDER_HOLD_SECONDS: "30",
      WEBHOOK_RETRY_BASE_SECONDS: "4",
      WEBHOOK_ALLOWED_HOSTS: "Receiver.Example,other.test",
    });
    assert.equal(cfg.orderHoldSeconds, 30);
    assert.equal(cfg.webhookRetryBaseSeconds, 4);
    assert.deepEqual(cfg.webhookAllowedHosts, ["receiver.example", "other.test"]);
  });
});
