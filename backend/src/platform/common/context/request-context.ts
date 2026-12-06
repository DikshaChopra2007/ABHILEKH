// Per-request context carried through async calls (BACKEND_DESIGN §2 `common`).
// It holds the request ID and the client context used by audit records; the
// security layer (Phase 5) adds the authenticated principal and the route.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** The authenticated principal, as far as the audit trail needs it (no roles, no tokens). */
export interface ContextPrincipal {
  userId?: string;
  subject: string;
  username?: string;
  sessionId?: string;
}

export interface RequestContextData {
  requestId: string;
  ip?: string;
  userAgent?: string;
  method?: string;
  /** Route template (e.g. /api/v1/me), never the raw URL with its query string. */
  route?: string;
  principal?: ContextPrincipal;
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
  const ua = req.headers['user-agent'];
  storage.run({ requestId, ip: req.ip, userAgent: typeof ua === 'string' ? ua.slice(0, 512) : undefined, method: req.method }, next);
}
