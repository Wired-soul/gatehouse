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

/**
 * SQL: timestamptz → UTC text with microseconds for keyset cursors.
 * Node Date / toISOString() only keep milliseconds; casting that back makes
 * `(created_at, id) > cursor` match the same row forever.
 */
export function cursorTsSql(columnSql: string): string {
  return `to_char(${columnSql} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export function encodeCursor(payload: CursorPayload): string {
  return CURSOR_PREFIX + Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): CursorPayload {
  if (!raw.startsWith(CURSOR_PREFIX)) {
    throw new AppError(400, "validation_error", "Invalid cursor");
  }
  try {
    const json = Buffer.from(raw.slice(CURSOR_PREFIX.length), "base64url").toString(
      "utf8",
    );
    const parsed = JSON.parse(json) as CursorPayload;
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
    const n = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
    if (!Number.isFinite(n) || n < 1) {
      throw new AppError(400, "validation_error", "limit must be at least 1");
    }
    limit = Math.min(Math.floor(n), 100);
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
