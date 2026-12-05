import { AppError } from "./errors.js";
import type { MembershipRole } from "./types.js";

export function requireObject(
  body: unknown,
): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError(400, "validation_error", "Invalid request body");
  }
  return body as Record<string, unknown>;
}

/** Reject bodies that include keys outside the allowed set (R46). */
export function rejectUnknownFields(
  body: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(body)) {
    if (!allowedSet.has(key)) {
      throw new AppError(
        400,
        "validation_error",
        `Unexpected field: ${key}`,
      );
    }
  }
}

/**
 * Strict JSON integer: typeof number + Number.isInteger.
 * Rejects string "5", floats, and non-finite values.
 */
export function requireInt(
  body: Record<string, unknown>,
  field: string,
  opts: { min: number; max: number; required?: boolean },
): number | undefined {
  if (body[field] === undefined || body[field] === null) {
    if (opts.required === false) return undefined;
    throw new AppError(400, "validation_error", `${field} is required`);
  }
  const value = body[field];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new AppError(400, "validation_error", `${field} must be an integer`);
  }
  if (value < opts.min || value > opts.max) {
    throw new AppError(400, "validation_error", `${field} is invalid`);
  }
  return value;
}

export function requireString(
  body: Record<string, unknown>,
  field: string,
  opts: { min?: number; max?: number } = {},
): string {
  const value = body[field];
  if (typeof value !== "string") {
    throw new AppError(400, "validation_error", `${field} is required`);
  }
  const min = opts.min ?? 1;
  const max = opts.max ?? 10_000;
  if (value.length < min || value.length > max) {
    throw new AppError(400, "validation_error", `${field} length is invalid`);
  }
  return value;
}

export function normalizeEmail(email: string): string {
  // Lowercase only — leading/trailing whitespace stays and fails shape checks.
  return email.toLowerCase();
}

export function isEmailShape(email: string): boolean {
  // Practical check; not a full RFC parser.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 320;
}

export function requireEmail(body: Record<string, unknown>): string {
  const email = normalizeEmail(requireString(body, "email", { min: 3, max: 320 }));
  if (!isEmailShape(email)) {
    throw new AppError(400, "validation_error", "email is invalid");
  }
  return email;
}

export function requirePassword(body: Record<string, unknown>): string {
  return requireString(body, "password", { min: 10, max: 1024 });
}

export function requireSlug(body: Record<string, unknown>): string {
  const slug = requireString(body, "slug", { min: 3, max: 40 });
  if (!/^[a-z0-9-]+$/.test(slug)) {
    throw new AppError(
      400,
      "validation_error",
      "slug must be lowercase letters, digits, and hyphens",
    );
  }
  return slug;
}

export function requireRole(body: Record<string, unknown>): MembershipRole {
  const role = requireString(body, "role", { min: 1, max: 20 });
  if (role !== "owner" && role !== "staff") {
    throw new AppError(400, "validation_error", "role must be owner or staff");
  }
  return role;
}
