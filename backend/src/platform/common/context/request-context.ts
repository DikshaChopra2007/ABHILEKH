// Per-request context carried through async calls (BACKEND_DESIGN §2 `common`).
// Phase 4 holds the request ID; the actor, route and audit context are added
// by the security modules in later phases.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RequestContextData {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContextData>();

export const RequestContext = {
  current: (): RequestContextData | undefined => storage.getStore(),
  requestId: (): string | undefined => storage.getStore()?.requestId,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Express middleware, registered first: accepts X-Request-Id only if it is a
 * valid UUID (otherwise generates one), echoes it in the response, exposes it
 * as req.id (used by the pino logger) and runs the rest of the request inside
 * the request context.
 */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const requestId = typeof incoming === 'string' && UUID.test(incoming) ? incoming.toLowerCase() : randomUUID();
  (req as Request & { id: string }).id = requestId;
  res.setHeader('X-Request-Id', requestId);
  storage.run({ requestId }, next);
}
