import type { NextFunction, Request, Response } from 'express';

/**
 * Response hardening on every response, including errors (API_DESIGN §1.6).
 * The API serves JSON only, so the CSP forbids everything. The one exception
 * is the Swagger UI page (`docsPath`, served only when Swagger is enabled,
 * which is never by default in production): it needs its own scripts and styles.
 */
export function securityHeaders(opts: { docsPath?: string } = {}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (!opts.docsPath || !req.path.startsWith(opts.docsPath)) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    }
    next();
  };
}
