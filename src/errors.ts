export type ErrorCode =
  | "validation_error"
  | "invalid_local_time"
  | "invalid_card"
  | "max_per_order_exceeded"
  | "unsupported_media_type"
  | "unauthenticated"
  | "payment_declined"
  | "forbidden"
  | "not_found"
  | "email_taken"
  | "slug_taken"
  | "already_member"
  | "last_owner"
  | "no_ticket_types"
  | "event_cancelled"
  | "quantity_below_sold"
  | "sold_out"
  | "sales_closed"
  | "idempotency_conflict"
  | "invalid_order_state"
  | "already_refunded"
  | "ticket_checked_in"
  | "not_sold_out"
  | "already_on_waitlist"
  | "already_checked_in"
  | "ticket_void"
  | "payload_too_large"
  | "rate_limited"
  | "team_too_deep"
  | "team_cycle"
  | "team_not_empty";

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;

  constructor(statusCode: number, code: ErrorCode, message: string) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function errorResponse(code: ErrorCode, message: string) {
  return { error: { code, message } };
}
