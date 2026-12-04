// Provider-neutral storage errors. Callers (the backend) branch on `code`,
// never on provider-specific error names or HTTP details.

export type StorageErrorCode =
  | 'NOT_FOUND'          // object or version does not exist
  | 'CONFLICT'           // target evidence key already exists (overwrite refused)
  | 'DENIED'             // the identity lacks permission (configuration error or attack)
  | 'TOO_LARGE'          // upload exceeded the size limit; nothing is kept
  | 'ABORTED'            // the source stream failed (e.g. client disconnected); nothing is kept
  | 'UNAVAILABLE'        // store unreachable, timing out or answering 5xx: fail closed, retry later
  | 'INTEGRITY'          // stored state differs from what was written or required
  | 'INVALID'            // caller passed an invalid key, id or argument
  | 'STORAGE_ERROR';     // anything else

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly operation: string;
  readonly httpStatus?: number;
  constructor(code: StorageErrorCode, operation: string, message: string, opts: { httpStatus?: number; cause?: unknown } = {}) {
    super(`${operation}: ${message}`, { cause: opts.cause });
    this.name = 'StorageError';
    this.code = code;
    this.operation = operation;
    this.httpStatus = opts.httpStatus;
  }
}

const NETWORK = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'TimeoutError', 'RequestTimeout']);

/** Maps an AWS SDK error to a StorageError. The message never contains credentials or object content. */
export function toStorageError(operation: string, e: unknown): StorageError {
  if (e instanceof StorageError) return e;
  const err = e as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
  const status = err?.$metadata?.httpStatusCode;
  const name = err?.name ?? 'Error';
  let code: StorageErrorCode = 'STORAGE_ERROR';
  if (status === 404 || name === 'NoSuchKey' || name === 'NotFound' || name === 'NoSuchVersion') code = 'NOT_FOUND';
  else if (status === 412 || name === 'PreconditionFailed') code = 'CONFLICT';
  else if (status === 403 || name === 'AccessDenied') code = 'DENIED';
  else if ((status !== undefined && status >= 500) || NETWORK.has(name) || NETWORK.has(err?.code ?? '')) code = 'UNAVAILABLE';
  return new StorageError(code, operation, `${name}${status ? ` (HTTP ${status})` : ''}`, { httpStatus: status, cause: e });
}
