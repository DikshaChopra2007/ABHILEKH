// Identity-provider port (BACKEND_DESIGN §2 `identity-provider`). The rest of
// the backend depends on this interface, never on Keycloak's REST API.
//
// ABHILEKH never handles passwords or OTP secrets: credentials are set by the
// person in Keycloak (required actions), never through this port (Q-16).

export const IDENTITY_PROVIDER = Symbol('IDENTITY_PROVIDER');

export interface NewIdpUser {
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  /** users.id, stored as the admin-only attribute abhilekh_user_id (idempotent retry). */
  appUserId: string;
  /** Keycloak required actions, e.g. UPDATE_PASSWORD (Q-16). */
  requiredActions: string[];
}

export interface IdpUser {
  id: string;
  username: string;
  enabled: boolean;
  appUserId?: string;
}

export type IdpErrorCode = 'NOT_CONFIGURED' | 'UNAVAILABLE' | 'CONFLICT' | 'REJECTED' | 'NOT_FOUND';

/** Safe to log: a code and an HTTP status, never the provider's response body. */
export class IdentityProviderError extends Error {
  constructor(readonly code: IdpErrorCode, readonly status?: number) {
    super(`identity provider: ${code}${status ? ` (HTTP ${status})` : ''}`);
    this.name = 'IdentityProviderError';
  }
}

export interface IdentityProviderPort {
  /** False when no admin client secret is configured: provisioning is unavailable. */
  readonly configured: boolean;
  /** Creates an enabled user; returns its id (= the future token `sub`). CONFLICT if username or email exist. */
  createUser(user: NewIdpUser): Promise<string>;
  /** Finds the user created for an application user id (exact attribute match), or null. */
  findByAppUserId(appUserId: string): Promise<IdpUser | null>;
  setEnabled(idpUserId: string, enabled: boolean): Promise<void>;
  /** Ends every session of the user. */
  logoutUser(idpUserId: string): Promise<void>;
  /** Ends one session (the token `sid`). An unknown or already-ended session is not an error. */
  endSession(sessionId: string): Promise<void>;
}
