import type { Db } from "./db.js";

const MIGRATION = `
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email CITEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS memberships_user_id_idx ON memberships(user_id);

CREATE TABLE IF NOT EXISTS login_failures (
  id BIGSERIAL PRIMARY KEY,
  email CITEXT NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS login_failures_email_attempted_idx
  ON login_failures(email, attempted_at);

-- Atomic per-email failure counter for login rate limiting (R12).
CREATE TABLE IF NOT EXISTS login_rate_limits (
  email CITEXT PRIMARY KEY,
  failure_count INTEGER NOT NULL CHECK (failure_count >= 0),
  window_started_at TIMESTAMPTZ NOT NULL
);

-- Domain tables for later slices (events → webhooks). Covers live on events.

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL,
  starts_at_local TEXT NOT NULL,
  ends_at_local TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'cancelled')),
  cover_bytes BYTEA,
  cover_content_type TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT events_cover_type_check CHECK (
    (cover_bytes IS NULL AND cover_content_type IS NULL)
    OR (cover_bytes IS NOT NULL AND cover_content_type IN ('image/png', 'image/jpeg'))
  )
);

-- R44: org event list (all statuses) and public published list/detail.
CREATE INDEX IF NOT EXISTS events_org_created_idx
  ON events(org_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS events_published_created_idx
  ON events(created_at ASC, id ASC)
  WHERE status = 'published';
CREATE INDEX IF NOT EXISTS events_org_status_idx
  ON events(org_id, status);

CREATE TABLE IF NOT EXISTS ticket_types (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0 AND price_cents <= 100000000),
  quantity INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 1000000),
  max_per_order INTEGER NOT NULL DEFAULT 10 CHECK (max_per_order >= 1 AND max_per_order <= 1000),
  sales_start TIMESTAMPTZ,
  sales_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ticket_types_event_created_idx
  ON ticket_types(event_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (
    status IN (
      'pending',
      'paid',
      'cancelled',
      'expired',
      'partially_refunded',
      'refunded'
    )
  ),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  expires_at TIMESTAMPTZ,
  card_last4 TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- R44: order detail by id (PK); me/orders; org order list via event.
CREATE INDEX IF NOT EXISTS orders_user_created_idx
  ON orders(user_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS orders_event_created_idx
  ON orders(event_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS orders_pending_expires_idx
  ON orders(expires_at)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ticket_type_id TEXT NOT NULL REFERENCES ticket_types(id),
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (order_id, ticket_type_id)
);

CREATE INDEX IF NOT EXISTS order_items_ticket_type_idx
  ON order_items(ticket_type_id);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  order_id TEXT REFERENCES orders(id) ON DELETE SET NULL,
  ticket_type_id TEXT NOT NULL REFERENCES ticket_types(id),
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  holder_email CITEXT NOT NULL,
  holder_name TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('valid', 'void', 'checked_in')),
  checked_in_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- R44: attendee list; me/tickets; check-in by code; remaining by type.
CREATE INDEX IF NOT EXISTS tickets_event_created_idx
  ON tickets(event_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS tickets_event_status_idx
  ON tickets(event_id, status);
CREATE INDEX IF NOT EXISTS tickets_holder_email_created_idx
  ON tickets(holder_email, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS tickets_order_id_idx
  ON tickets(order_id);
CREATE INDEX IF NOT EXISTS tickets_type_status_idx
  ON tickets(ticket_type_id, status);
CREATE INDEX IF NOT EXISTS tickets_event_holder_search_idx
  ON tickets(event_id, holder_email, holder_name);

CREATE TABLE IF NOT EXISTS waitlist_entries (
  ticket_type_id TEXT NOT NULL REFERENCES ticket_types(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_type_id, user_id)
);

CREATE INDEX IF NOT EXISTS waitlist_type_created_idx
  ON waitlist_entries(ticket_type_id, created_at ASC, user_id ASC);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id),
  type TEXT NOT NULL CHECK (type IN ('payment', 'refund')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- R44: org ledger page + summary scans.
CREATE INDEX IF NOT EXISTS ledger_org_created_idx
  ON ledger_entries(org_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS ledger_org_type_idx
  ON ledger_entries(org_id, type);
CREATE INDEX IF NOT EXISTS ledger_order_id_idx
  ON ledger_entries(order_id);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key),
  CONSTRAINT idempotency_keys_key_len CHECK (char_length(key) >= 1 AND char_length(key) <= 255)
);

CREATE INDEX IF NOT EXISTS idempotency_keys_created_idx
  ON idempotency_keys(created_at);

-- Addendum A: nested teams (root depth = 1, max depth = 5).
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  parent_team_id TEXT REFERENCES teams(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  depth INTEGER NOT NULL CHECK (depth >= 1 AND depth <= 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT teams_parent_same_org CHECK (parent_team_id IS DISTINCT FROM id)
);

CREATE INDEX IF NOT EXISTS teams_org_created_idx
  ON teams(org_id, created_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS teams_parent_idx ON teams(parent_team_id);

CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('lead', 'member')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS team_members_user_idx ON team_members(user_id);

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS team_id TEXT REFERENCES teams(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS events_team_id_idx ON events(team_id);

CREATE TABLE IF NOT EXISTS webhooks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  event_types TEXT[] NOT NULL,
  secret TEXT NOT NULL,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE webhooks
  ADD COLUMN IF NOT EXISTS owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS webhooks_org_created_idx
  ON webhooks(org_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  delivery_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 5),
  next_attempt_at TIMESTAMPTZ,
  last_status_code INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (webhook_id, delivery_key)
);

-- Outbox worker poll + delivery history list.
CREATE INDEX IF NOT EXISTS webhook_deliveries_outbox_idx
  ON webhook_deliveries(status, next_attempt_at ASC)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS webhook_deliveries_webhook_created_idx
  ON webhook_deliveries(webhook_id, created_at ASC, id ASC);

-- One row per HTTP attempt (deliveries list).
CREATE TABLE IF NOT EXISTS webhook_delivery_attempts (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL REFERENCES webhook_deliveries(id) ON DELETE CASCADE,
  webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  status_code INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_attempts_webhook_created_idx
  ON webhook_delivery_attempts(webhook_id, created_at ASC, id ASC);
`;

export async function migrate(db: Db): Promise<void> {
  const client = await db.connect();
  try {
    // Serialize schema setup across parallel test workers / app boots.
    await client.query("SELECT pg_advisory_lock(727271)");
    await client.query(MIGRATION);
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(727271)");
    } catch {
      /* ignore */
    }
    client.release();
  }
}
