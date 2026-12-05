import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "../src/errors.js";
import { resolveWebhookUrl } from "../src/webhooks/url-rules.js";

describe("R42 webhook URL rules", () => {
  it("rejects loopback, private, multicast, reserved, docs, and link-local", async () => {
    for (const url of [
      "http://127.0.0.1/hook",
      "http://10.0.0.1/hook",
      "http://192.168.1.1/hook",
      "http://169.254.169.254/latest",
      "http://224.0.0.1/hook",
      "http://240.0.0.1/hook",
      "http://198.18.0.1/hook",
      "http://192.0.2.1/hook",
      "http://[fe80::1]/hook",
      "http://[fe9a::1]/hook",
      "http://[ff02::1]/hook",
    ]) {
      await assert.rejects(
        () => resolveWebhookUrl(url, []),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 400 &&
          err.code === "validation_error",
      );
    }
  });

  it("allows allowlisted hosts even if they resolve private (skipped if DNS fails)", async () => {
    // Literal IP allowlist: hostname must match WEBHOOK_ALLOWED_HOSTS exactly.
    const resolved = await resolveWebhookUrl("http://127.0.0.1/hook", [
      "127.0.0.1",
    ]);
    assert.equal(resolved.address, "127.0.0.1");
  });

  it("rejects non-http schemes", async () => {
    await assert.rejects(
      () => resolveWebhookUrl("ftp://example.com/x", []),
      (err: unknown) => err instanceof AppError && err.statusCode === 400,
    );
  });
});
