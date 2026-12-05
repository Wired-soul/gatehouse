import Fastify, {
  type FastifyInstance,
  type FastifyError,
  type FastifyRequest,
} from "fastify";
import multipart from "@fastify/multipart";
import { loadConfig, type AppConfig } from "./config.js";
import type { Db } from "./db.js";
import { AppError, errorResponse } from "./errors.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerOrderRoutes } from "./routes/orders.js";
import { registerOrgRoutes } from "./routes/orgs.js";
import { registerRefundRoutes } from "./routes/refunds.js";
import { registerTeamRoutes } from "./routes/teams.js";
import { registerUploadRoutes } from "./routes/uploads.js";
import { registerWaitlistRoutes } from "./routes/waitlist.js";
import { registerWebhookRoutes } from "./routes/webhooks.js";
import { setCursorHmacSecret } from "./pagination.js";
import { createHash } from "node:crypto";

export type AppOptions = {
  logger?: boolean;
  config?: AppConfig;
  env?: NodeJS.Dict<string>;
  db: Db;
};

function isPayloadTooLarge(err: FastifyError): boolean {
  if (err.statusCode === 413) return true;
  const code = err.code;
  return (
    code === "FST_ERR_CTP_BODY_TOO_LARGE" ||
    code === "FST_REQ_FILE_TOO_LARGE" ||
    code === "REQ_FILE_TOO_LARGE"
  );
}

export async function createApp(
  opts: AppOptions,
): Promise<FastifyInstance> {
  const env: NodeJS.Dict<string> = {
    ...process.env,
    ...(opts.env ?? {}),
  };
  // R45: no hardcoded DATABASE_URL. loadConfig throws if missing.
  const config = opts.config ?? loadConfig(env);

  const app = Fastify({
    logger: opts.logger ?? true,
    bodyLimit: config.jsonBodyLimitBytes,
    trustProxy: false,
    requestTimeout: 30_000,
  });

  app.decorate("config", config);
  app.decorate("db", opts.db);
  setCursorHmacSecret(
    createHash("sha256").update(`cursor:${config.databaseUrl}`).digest("hex"),
  );

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Frame-Options", "DENY");
    if (req.headers.authorization) {
      reply.header("Cache-Control", "no-store");
    }
    return payload;
  });

  await app.register(multipart, {
    limits: {
      // High ceiling so auth/membership run before per-route size checks.
      fileSize: Math.max(
        config.coverUploadLimitBytes,
        config.csvUploadLimitBytes,
      ) + 1024,
      files: 1,
      fields: 20,
    },
  });

  await registerHealthRoutes(app);
  await registerAuthRoutes(app);
  await registerOrgRoutes(app);
  await registerTeamRoutes(app);
  await registerEventRoutes(app);
  await registerOrderRoutes(app);
  await registerRefundRoutes(app);
  await registerWaitlistRoutes(app);
  await registerWebhookRoutes(app);
  await registerUploadRoutes(app);

  app.setNotFoundHandler((_req, reply) => {
    return reply
      .status(404)
      .send(errorResponse("not_found", "Resource not found"));
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send(errorResponse(err.code, err.message));
    }

    const fe = err as FastifyError;
    if (isPayloadTooLarge(fe)) {
      return reply
        .status(413)
        .send(errorResponse("payload_too_large", "Payload too large"));
    }

    if (fe.validation) {
      return reply
        .status(400)
        .send(errorResponse("validation_error", "Invalid request"));
    }

    // Malformed JSON / bad content-type parsing → 4xx, never 500.
    if (
      fe.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
      fe.code === "FST_ERR_CTP_EMPTY_JSON_BODY" ||
      fe.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE" ||
      fe.statusCode === 400
    ) {
      return reply
        .status(400)
        .send(errorResponse("validation_error", "Invalid request"));
    }

    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      const code =
        fe.statusCode === 401
          ? "unauthenticated"
          : fe.statusCode === 403
            ? "forbidden"
            : fe.statusCode === 404
              ? "not_found"
              : fe.statusCode === 413
                ? "payload_too_large"
                : fe.statusCode === 429
                  ? "rate_limited"
                  : "validation_error";
      return reply
        .status(fe.statusCode)
        .send(errorResponse(code, fe.message || "Request failed"));
    }

    app.log.error({ err }, "unhandled error");
    // Spec has no 500 code; never misuse validation_error for server bugs.
    return reply.status(500).send({
      error: { code: "internal_error", message: "Internal error" },
    });
  });

  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    config: AppConfig;
    db: Db;
  }
}

export type { FastifyRequest };
