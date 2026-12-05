// RFC 9457 Problem Details body (API_DESIGN §1.5).
//
// `type` is a stable URN (urn:abhilekh:problem:<code>) rather than a URL on a
// placeholder host: RFC 9457 allows any URI, and a URN can never be mistaken
// for a dereferenceable link.
import type { FieldError } from './domain-error';

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  requestId?: string;
  errors?: FieldError[];
}

export const problemType = (code: string) => `urn:abhilekh:problem:${code.toLowerCase().replace(/_/g, '-')}`;

/** Generic, safe titles for framework-level HTTP errors (no framework message is ever echoed). */
export const HTTP_PROBLEMS: Record<number, { code: string; title: string; detail: string }> = {
  400: { code: 'MALFORMED_REQUEST', title: 'Bad request', detail: 'The request could not be understood.' },
  401: { code: 'AUTH_TOKEN_MISSING', title: 'Unauthorized', detail: 'Authentication is required.' },
  403: { code: 'PERMISSION_DENIED', title: 'Forbidden', detail: 'You are not permitted to perform this action.' },
  404: { code: 'NOT_FOUND', title: 'Not found', detail: 'The resource does not exist or is not visible to you.' },
  405: { code: 'METHOD_NOT_ALLOWED', title: 'Method not allowed', detail: 'This method is not supported for this resource.' },
  406: { code: 'NOT_ACCEPTABLE', title: 'Not acceptable', detail: 'The requested representation is not available.' },
  408: { code: 'REQUEST_TIMEOUT', title: 'Request timeout', detail: 'The request took too long.' },
  413: { code: 'PAYLOAD_TOO_LARGE', title: 'Payload too large', detail: 'The request body is too large.' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', title: 'Unsupported media type', detail: 'The request content type is not supported.' },
  429: { code: 'RATE_LIMITED', title: 'Too many requests', detail: 'Too many requests. Try again later.' },
  500: { code: 'INTERNAL_ERROR', title: 'Internal server error', detail: 'An unexpected error occurred.' },
  503: { code: 'DEPENDENCY_UNAVAILABLE', title: 'Service unavailable', detail: 'A required service is temporarily unavailable. Try again later.' },
};
