import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Db } from "../src/db.js";
import { getTestDb } from "./helpers.js";

const REQUIRED_TABLES = [
  "events",
  "ticket_types",
  "orders",
  "order_items",
  "tickets",
  "waitlist_entries",
  "ledger_entries",
  "idempotency_keys",
  "webhooks",
  "webhook_deliveries",
  "teams",
  "team_members",
] as const;

const R44_INDEXES = [
  "events_org_created_idx",
  "events_published_created_idx",
  "orders_user_created_idx",
  "orders_event_created_idx",
  "tickets_event_created_idx",
  "tickets_holder_email_created_idx",
  "ledger_org_created_idx",
  "webhook_deliveries_outbox_idx",
] as const;

describe("remaining domain schema migration", () => {
  let db: Db;

  before(async () => {
    db = await getTestDb();
  });

  after(async () => {
    // shared pool kept for other files when concurrency > 1; nothing to close
  });

  it("creates remaining tables with expected constraints", async () => {
    const tables = await db.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
      [REQUIRED_TABLES],
    );
    assert.equal(tables.rows.length, REQUIRED_TABLES.length);

    const ticketCode = await db.query(
      `SELECT 1 FROM pg_constraint
       WHERE conname = 'tickets_code_key' OR conname LIKE 'tickets_code%'`,
    );
    assert.ok((ticketCode.rowCount ?? 0) >= 1);

    const deliveryUniq = await db.query(
      `SELECT 1 FROM pg_constraint
       WHERE conrelid = 'webhook_deliveries'::regclass
         AND contype = 'u'`,
    );
    assert.ok((deliveryUniq.rowCount ?? 0) >= 1);

    const coverCol = await db.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_name = 'events' AND column_name = 'cover_bytes'`,
    );
    assert.equal(coverCol.rowCount, 1);

    const teamIdCol = await db.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_name = 'events' AND column_name = 'team_id'`,
    );
    assert.equal(teamIdCol.rowCount, 1);

    const webhookOwner = await db.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_name = 'webhooks' AND column_name = 'owner_user_id'`,
    );
    assert.equal(webhookOwner.rowCount, 1);

    const teamRole = await db.query(
      `SELECT 1 FROM pg_constraint
       WHERE conrelid = 'team_members'::regclass AND contype = 'c'`,
    );
    assert.ok((teamRole.rowCount ?? 0) >= 1);
  });

  it("has indexes for R44 hot read routes", async () => {
    const idx = await db.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
      [R44_INDEXES],
    );
    assert.equal(idx.rows.length, R44_INDEXES.length);
  });
});
