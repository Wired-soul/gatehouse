import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "./errors.js";

export type CursorPayload = {
  createdAt: string;
  id: string;
};

export type Pagination = {
  limit: number;
  cursor: CursorPayload | null;
};

const CURSOR_PREFIX = "v1:";

/** Set at app boot from config so forged cursors fail signature checks. */
let cursorHmacSecret = "placeholder";

export function setCursorHmacSecret(secret: string): void {
  cursorHmacSecret = secret;
}

/**
 * SQL: timestamptz → UTC text with microseconds for keyset cursors.
 * Node Date / toISOString() only keep milliseconds; casting that back makes
 * `(created_at, id) > cursor` match the same row forever.
 */
export function cursorTsSql(columnSql: string): string {
  return `to_char(${columnSql} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

function signCursorBody(body: string): string {
  return createHmac("sha256", cursorHmacSecret)
    .update(body)
    .digest("base64url");
}

export function encodeCursor(payload: CursorPayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  return `${CURSOR_PREFIX}${body}.${signCursorBody(body)}`;
}

export function decodeCursor(raw: string): CursorPayload {
  if (!raw.startsWith(CURSOR_PREFIX)) {
    throw new AppError(400, "validation_error", "Invalid cursor");
  }
  try {
    const rest = raw.slice(CURSOR_PREFIX.length);
    const dot = rest.lastIndexOf(".");
    if (dot < 1) throw new Error("sig");
    const body = rest.slice(0, dot);
    const sig = rest.slice(dot + 1);
    const expect = signCursorBody(body);
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new Error("sig");
    }
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as CursorPayload;
    if (
      typeof parsed.createdAt !== "string" ||
      typeof parsed.id !== "string" ||
      !parsed.createdAt ||
      !parsed.id
    ) {
      throw new Error("shape");
    }
    return parsed;
  } catch {
    throw new AppError(400, "validation_error", "Invalid cursor");
  }
}

export function parsePagination(
  query: Record<string, unknown>,
): Pagination {
  let limit = 50;
  if (query.limit !== undefined && query.limit !== null && query.limit !== "") {
    const raw = Array.isArray(query.limit) ? query.limit[0] : query.limit;
    let n: number;
    if (typeof raw === "number") {
      if (!Number.isInteger(raw)) {
        throw new AppError(400, "validation_error", "limit is invalid");
      }
      n = raw;
    } else {
      const s = String(raw);
      // Strict decimal digits only — rejects 1.5, 1abc, +1, etc.
      if (!/^\d+$/.test(s)) {
        throw new AppError(400, "validation_error", "limit is invalid");
      }
      n = Number.parseInt(s, 10);
    }
    if (!Number.isFinite(n) || n < 1) {
      throw new AppError(400, "validation_error", "limit must be at least 1");
    }
    limit = Math.min(n, 100);
  }

  let cursor: CursorPayload | null = null;
  if (
    query.cursor !== undefined &&
    query.cursor !== null &&
    query.cursor !== ""
  ) {
    const raw = Array.isArray(query.cursor) ? query.cursor[0] : query.cursor;
    cursor = decodeCursor(String(raw));
  }

  return { limit, cursor };
}
