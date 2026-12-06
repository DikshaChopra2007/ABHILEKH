// Route metadata read by the global authentication guards (security/auth).
// Defined here, in platform/common, because platform modules (health) must
// mark their routes and the dependency rule forbids platform → security
// imports (BACKEND_DESIGN §3). The decorators carry metadata only.
import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'abhilekh:public';
export const ALLOW_ENDED_SESSION = 'abhilekh:allow-ended-session';

/**
 * No authentication. API_DESIGN §1.2: exactly two Public endpoints exist
 * (/health/live, /health/ready); a test enforces that list.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Authenticated, but also reachable with an ended session (idempotent logout only). */
export const AllowEndedSession = () => SetMetadata(ALLOW_ENDED_SESSION, true);
