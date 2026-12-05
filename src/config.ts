export type AppConfig = {
  port: number;
  databaseUrl: string;
  orderHoldSeconds: number;
  webhookRetryBaseSeconds: number;
  webhookAllowedHosts: string[];
  jsonBodyLimitBytes: number;
  coverUploadLimitBytes: number;
  csvUploadLimitBytes: number;
};

function intEnv(
  env: NodeJS.Dict<string>,
  name: string,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return n;
}

export function loadConfig(
  env: NodeJS.Dict<string> = process.env,
): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  const hostsRaw = env.WEBHOOK_ALLOWED_HOSTS ?? "";
  const webhookAllowedHosts = hostsRaw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  return {
    port: intEnv(env, "PORT", 8080),
    databaseUrl,
    orderHoldSeconds: intEnv(env, "ORDER_HOLD_SECONDS", 600),
    webhookRetryBaseSeconds: intEnv(env, "WEBHOOK_RETRY_BASE_SECONDS", 2),
    webhookAllowedHosts,
    jsonBodyLimitBytes: 1_048_576,
    coverUploadLimitBytes: 5_242_880,
    csvUploadLimitBytes: 1_048_576,
  };
}
