import type { FastifyInstance } from "fastify";
import { userFromBearer } from "../auth/session.js";
import { remainingForTicketType } from "../events/remaining.js";
import { AppError } from "../errors.js";

async function loadPublishedType(
  app: FastifyInstance,
  eventId: string,
  ttId: string,
  opts: { enforceSalesWindow: boolean },
) {
  const event = await app.db.query<{
    id: string;
    status: string;
    starts_at: Date | string;
  }>(`SELECT id, status, starts_at FROM events WHERE id = $1`, [eventId]);
  const ev = event.rows[0];
  if (!ev || ev.status !== "published") {
    throw new AppError(404, "not_found", "Resource not found");
  }
  const tt = await app.db.query<{
    id: string;
    event_id: string;
    quantity: number;
    price_cents: number;
    sales_start: Date | string | null;
    sales_end: Date | string | null;
  }>(`SELECT * FROM ticket_types WHERE id = $1 AND event_id = $2`, [
    ttId,
    eventId,
  ]);
  if (!tt.rows[0]) {
    throw new AppError(404, "not_found", "Resource not found");
  }
  // Sales window / event-started gates apply to join only (not leave or /me).
  if (opts.enforceSalesWindow) {
    if (new Date(ev.starts_at).getTime() <= Date.now()) {
      throw new AppError(409, "sales_closed", "Sales are closed");
    }
    const now = Date.now();
    const start = tt.rows[0].sales_start
      ? new Date(tt.rows[0].sales_start).getTime()
      : null;
    const end = tt.rows[0].sales_end
      ? new Date(tt.rows[0].sales_end).getTime()
      : null;
    if ((start !== null && now < start) || (end !== null && now >= end)) {
      throw new AppError(409, "sales_closed", "Sales are closed");
    }
  }
  return { event: ev, ticketType: tt.rows[0] };
}

export async function positionForUser(
  app: FastifyInstance,
  ttId: string,
  userId: string,
): Promise<number | null> {
  const result = await app.db.query<{ pos: string }>(
    `SELECT pos::text AS pos FROM (
       SELECT user_id,
              ROW_NUMBER() OVER (ORDER BY created_at ASC, user_id ASC) AS pos
       FROM waitlist_entries WHERE ticket_type_id = $1
     ) w WHERE user_id = $2`,
    [ttId, userId],
  );
  if (!result.rows[0]) return null;
  return Number.parseInt(result.rows[0].pos, 10);
}

export async function registerWaitlistRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post(
    "/api/events/:eventId/ticket-types/:ttId/waitlist",
    async (req, reply) => {
      const user = await userFromBearer(app.db, req.headers.authorization);
      const { eventId, ttId } = req.params as {
        eventId: string;
        ttId: string;
      };
      const { ticketType } = await loadPublishedType(app, eventId, ttId, {
        enforceSalesWindow: true,
      });
      const remaining = await remainingForTicketType(
        app.db,
        ticketType.id,
        ticketType.quantity,
      );
      if (remaining > 0) {
        throw new AppError(409, "not_sold_out", "Ticket type is not sold out");
      }
      try {
        await app.db.query(
          `INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1,$2)`,
          [ttId, user.id],
        );
      } catch (err) {
        if (
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          (err as { code: string }).code === "23505"
        ) {
          throw new AppError(
            409,
            "already_on_waitlist",
            "Already on the waitlist",
          );
        }
        throw err;
      }
      const position = await positionForUser(app, ttId, user.id);
      return reply.status(201).send({ position });
    },
  );

  app.delete(
    "/api/events/:eventId/ticket-types/:ttId/waitlist",
    async (req, reply) => {
      const user = await userFromBearer(app.db, req.headers.authorization);
      const { eventId, ttId } = req.params as {
        eventId: string;
        ttId: string;
      };
      await loadPublishedType(app, eventId, ttId, {
        enforceSalesWindow: false,
      });
      const result = await app.db.query(
        `DELETE FROM waitlist_entries WHERE ticket_type_id = $1 AND user_id = $2`,
        [ttId, user.id],
      );
      if ((result.rowCount ?? 0) === 0) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      return reply.status(204).send();
    },
  );

  app.get(
    "/api/events/:eventId/ticket-types/:ttId/waitlist/me",
    async (req, reply) => {
      const user = await userFromBearer(app.db, req.headers.authorization);
      const { eventId, ttId } = req.params as {
        eventId: string;
        ttId: string;
      };
      await loadPublishedType(app, eventId, ttId, {
        enforceSalesWindow: false,
      });
      const position = await positionForUser(app, ttId, user.id);
      if (position === null) {
        throw new AppError(404, "not_found", "Resource not found");
      }
      return reply.status(200).send({ position });
    },
  );
}
