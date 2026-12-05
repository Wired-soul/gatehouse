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
import { registerHealthRoutes } from "./routes/health.js";
import { registerOrgRoutes } from "./routes/orgs.js";
import { registerUploadRoutes } from "./routes/uploads.js";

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
    DATABASE_URL: "postgresql://app:change-me@127.0.0.1:5432/app",
    ...process.env,
    ...(opts.env ?? {}),
  };
  const config = opts.config ?? loadConfig(env);

  const app = Fastify({
    logger: opts.logger ?? true,
    bodyLimit: config.jsonBodyLimitBytes,
    trustProxy: false,
    requestTimeout: 30_000,
  });

  app.decorate("config", config);
  app.decorate("db", opts.db);

  await app.register(multipart, {
    limits: {
      fileSize: config.coverUploadLimitBytes,
      files: 1,
      fields: 20,
    },
  });

  await registerHealthRoutes(app);
  await registerAuthRoutes(app);
  await registerOrgRoutes(app);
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
    return reply
      .status(500)
      .send(errorResponse("validation_error", "Internal error"));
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
