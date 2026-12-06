// The single global exception filter (BACKEND_DESIGN §8): every error leaves
// the API as RFC 9457 application/problem+json.
//
//   DomainError        → its code, status and safe detail (+ field errors)
//   HttpException      → generic, safe text for the status (framework messages are never echoed)
//   body-parser errors → 400 MALFORMED_REQUEST / 413 PAYLOAD_TOO_LARGE
//   anything else      → 500 INTERNAL_ERROR with only the requestId;
//                        the stack trace goes to the server log (API-007)
import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { RequestContext } from '../context/request-context';
import { DomainError } from '../errors/domain-error';
import { HTTP_PROBLEMS, PROBLEM_CONTENT_TYPE, problemType, type ProblemDetails } from '../errors/problem';

function fromStatus(status: number): Omit<ProblemDetails, 'requestId'> {
  const known = HTTP_PROBLEMS[status];
  if (known) return { type: problemType(known.code), title: known.title, status, code: known.code, detail: known.detail };
  const code = status >= 500 ? 'INTERNAL_ERROR' : `HTTP_${status}`;
  return { type: problemType(code), title: status >= 500 ? 'Internal server error' : 'Request failed', status, code };
}

/** Errors thrown by Express middleware such as body-parser carry a numeric status. */
function middlewareStatus(e: unknown): number | undefined {
  const s = (e as { status?: unknown; statusCode?: unknown } | null)?.status ?? (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof s === 'number' && s >= 400 && s < 600 ? s : undefined;
}

@Catch()
export class ProblemExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();
    const requestId = RequestContext.requestId() ?? req?.id;

    let body: ProblemDetails;
    if (exception instanceof DomainError) {
      body = {
        type: problemType(exception.code), title: exception.title, status: exception.httpStatus, code: exception.code,
        detail: exception.safeDetail, ...(exception.fieldErrors ? { errors: exception.fieldErrors } : {}),
      };
    } else if (exception instanceof HttpException) {
      body = fromStatus(exception.getStatus());
    } else if (middlewareStatus(exception) !== undefined) {
      body = fromStatus(middlewareStatus(exception)!);
    } else {
      body = fromStatus(500);
    }
    body.requestId = requestId;

    if (body.status >= 500) {
      this.logger.error({ err: exception, requestId, code: body.code }, 'request failed');
    }
    if (res.headersSent) {
      // A streamed response already started: the only safe option is to abort it.
      res.destroy();
      return;
    }
    if (exception instanceof DomainError && exception.responseHeaders) {
      for (const [name, value] of Object.entries(exception.responseHeaders)) res.setHeader(name, value);
    }
    res.status(body.status).type(PROBLEM_CONTENT_TYPE).json(body);
  }
}
