// Domain errors (BACKEND_DESIGN §8). Services throw these; the global
// ProblemExceptionFilter turns them into RFC 9457 Problem Details.
// `detail` must be safe to show to the client: never SQL, stack traces,
// storage keys, bucket names, hostnames or another user's data (API-007).

export interface FieldError {
  field: string;
  code: string;
  message: string;
}

export class DomainError extends Error {
  constructor(
    readonly code: string,
    readonly httpStatus: number,
    readonly title: string,
    readonly safeDetail?: string,
    readonly fieldErrors?: FieldError[],
  ) {
    super(safeDetail ?? title);
    this.name = new.target.name;
  }

  /** Extra response headers (for example WWW-Authenticate on 401). Applied by the exception filter. */
  responseHeaders?: Record<string, string>;
}

export class ValidationError extends DomainError {
  constructor(fieldErrors: FieldError[], detail = 'One or more fields are invalid.') {
    super('VALIDATION_FAILED', 400, 'Validation failed', detail, fieldErrors);
  }
}

export class NotVisibleError extends DomainError {
  constructor(code = 'NOT_FOUND') {
    super(code, 404, 'Not found', 'The resource does not exist or is not visible to you.');
  }
}

export class ForbiddenError extends DomainError {
  constructor(code = 'PERMISSION_DENIED', detail = 'You are not permitted to perform this action.') {
    super(code, 403, 'Forbidden', detail);
  }
}

export class ConflictError extends DomainError {
  constructor(code: string, detail: string) {
    super(code, 409, 'Conflict', detail);
  }
}

/** 422: a semantically invalid reference (not a member, ineligible user, inactive category). */
export class UnprocessableError extends DomainError {
  constructor(code: string, detail: string) {
    super(code, 422, 'Unprocessable', detail);
  }
}

export class PreconditionFailedError extends DomainError {
  constructor(detail = 'The resource was changed by someone else. Reload and try again.') {
    super('PRECONDITION_FAILED', 412, 'Precondition failed', detail);
  }
}

export class DependencyUnavailableError extends DomainError {
  constructor(code = 'DEPENDENCY_UNAVAILABLE', detail = 'A required service is temporarily unavailable. Try again later.') {
    super(code, 503, 'Service unavailable', detail);
  }
}

/** 401. `check` names the failed validation step for logs and audit; it is never sent to the client. */
export class AuthenticationError extends DomainError {
  constructor(code: 'AUTH_TOKEN_MISSING' | 'AUTH_TOKEN_INVALID' | 'AUTH_TOKEN_EXPIRED', readonly check: string) {
    super(code, 401, 'Unauthorized', code === 'AUTH_TOKEN_MISSING' ? 'Authentication is required.'
      : code === 'AUTH_TOKEN_EXPIRED' ? 'The access token has expired.' : 'The access token is not valid.');
    // RFC 6750 §3: no error code when credentials are simply absent.
    this.responseHeaders = { 'WWW-Authenticate': code === 'AUTH_TOKEN_MISSING' ? 'Bearer realm="abhilekh"' : 'Bearer realm="abhilekh", error="invalid_token"' };
  }
}
