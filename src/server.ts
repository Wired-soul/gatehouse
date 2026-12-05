import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool, waitForDb } from "./db.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await waitForDb(pool);

  const app = await createApp({ config, logger: true });
  app.decorate("db", pool);

  const close = async () => {
    await app.close();
    await pool.end();
  };
  process.on("SIGINT", () => {
    void close().then(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void close().then(() => process.exit(0));
  });

  await app.listen({ port: config.port, host: "0.0.0.0" });
  app.log.info({ port: config.port }, "gatehouse listening");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
