import { randomBytes } from "node:crypto";

/** Opaque, unguessable resource id (not sequential). */
export function newId(): string {
  return randomBytes(16).toString("hex");
}
