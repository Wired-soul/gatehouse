/**
 * Test setup: ensure DATABASE_URL is present for host-side npm test.
 * Application code (src/) never hardcodes a DB URL (R45).
 */
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL =
    "postgresql://app:change-me@127.0.0.1:5432/app";
}
