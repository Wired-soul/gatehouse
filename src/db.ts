import pg from "pg";

export type Db = pg.Pool;

export function createPool(databaseUrl: string): Db {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    // Sized for ~50 concurrent clients without exhausting Postgres.
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on("connect", (client) => {
    void client.query("SET statement_timeout = '15s'");
    void client.query("SET TIME ZONE 'UTC'");
  });
  return pool;
}

export async function waitForDb(pool: Db, attempts = 60): Promise<void> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await pool.query("select 1");
      return;
    } catch (err) {
      last = err;
      const delay = Math.min(500 * 2 ** Math.min(i, 4), 5_000);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw last instanceof Error ? last : new Error("database not ready");
}
