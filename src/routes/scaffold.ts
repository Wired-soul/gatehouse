import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError } from "../errors.js";

function requireBearer(req: FastifyRequest): string {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    throw new AppError(401, "unauthenticated", "Authentication required");
  }
  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    throw new AppError(401, "unauthenticated", "Authentication required");
  }
  // Sessions land in the auth slice. Until then every bearer is rejected.
  throw new AppError(401, "unauthenticated", "Authentication required");
}

async function readUpload(
  req: FastifyRequest,
  maxBytes: number,
): Promise<void> {
  const file = await req.file({
    limits: { fileSize: maxBytes },
  });
  if (!file) {
    throw new AppError(400, "validation_error", "file is required");
  }

  let size = 0;
  for await (const chunk of file.file) {
    size += chunk.length;
    if (size > maxBytes) {
      file.file.destroy();
      throw new AppError(413, "payload_too_large", "Payload too large");
    }
  }

  if (file.file.truncated) {
    throw new AppError(413, "payload_too_large", "Payload too large");
  }
}

export async function registerScaffoldRoutes(
  app: FastifyInstance,
): Promise<void> {
  // Protected org surface for R5/R7 until auth+orgs land.
  app.get("/api/orgs/:orgId", async (req) => {
    requireBearer(req);
  });

  app.post("/api/orgs", async (req) => {
    // Body limit is enforced by Fastify before this runs.
    requireBearer(req);
  });

  app.put("/api/orgs/:orgId/events/:eventId/cover", async (req) => {
    await readUpload(req, app.config.coverUploadLimitBytes);
    requireBearer(req);
  });

  app.post(
    "/api/orgs/:orgId/events/:eventId/attendees/import",
    async (req) => {
      await readUpload(req, app.config.csvUploadLimitBytes);
      requireBearer(req);
    },
  );
}
