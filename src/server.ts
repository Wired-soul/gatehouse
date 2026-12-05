import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool, waitForDb } from "./db.js";
import { migrate } from "./migrate.js";
import { startExpirySweeper } from "./orders/expire.js";
import { startWebhookWorker } from "./webhooks/worker.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await waitForDb(pool);
  await migrate(pool);

  const app = await createApp({ config, db: pool, logger: true });
  const sweeper = startExpirySweeper(app);
  const webhookWorker = startWebhookWorker(app);

  const close = async () => {
    clearInterval(sweeper);
    clearInterval(webhookWorker);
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
