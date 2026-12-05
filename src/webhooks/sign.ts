import { createHmac, randomBytes } from "node:crypto";

export function newWebhookSecret(): string {
  return randomBytes(32).toString("hex");
}

export function signWebhookPayload(
  secret: string,
  timestampSeconds: number,
  rawBody: string,
): string {
  const mac = createHmac("sha256", secret)
    .update(`${timestampSeconds}.${rawBody}`)
    .digest("hex");
  return `sha256=${mac}`;
}
