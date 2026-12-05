import type { FastifyInstance, FastifyRequest } from "fastify";
import { userFromBearer } from "../auth/session.js";
import { AppError } from "../errors.js";
import { requireMembership } from "../orgs/access.js";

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

/** Size-gate stubs until events/covers land; still enforce tenant authz shape. */
export async function registerUploadRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.put("/api/orgs/:orgId/events/:eventId/cover", async (req) => {
    await readUpload(req, app.config.coverUploadLimitBytes);
    const user = await userFromBearer(app.db, req.headers.authorization);
    const { orgId } = req.params as { orgId: string };
    await requireMembership(app.db, orgId, user.id);
    throw new AppError(404, "not_found", "Resource not found");
  });

  app.post(
    "/api/orgs/:orgId/events/:eventId/attendees/import",
    async (req) => {
      await readUpload(req, app.config.csvUploadLimitBytes);
      const user = await userFromBearer(app.db, req.headers.authorization);
      const { orgId } = req.params as { orgId: string };
      await requireMembership(app.db, orgId, user.id);
      throw new AppError(404, "not_found", "Resource not found");
    },
  );
}
