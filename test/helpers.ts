import type { FastifyInstance } from "fastify";
import { createApp } from "../src/app.js";

export async function buildApp(): Promise<FastifyInstance> {
  return createApp({ logger: false });
}

export function errorBody(payload: unknown): {
  error: { code: string; message: string };
} {
  return payload as { error: { code: string; message: string } };
}
