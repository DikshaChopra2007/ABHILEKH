// Structured JSON logging with pino (BACKEND_DESIGN §13).
// Every request line carries the request ID. Credentials are redacted, and
// request and response bodies are never logged. Application logs are
// operational only: the audit trail is audit_events.
import { Module, type DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AppConfig } from '../config/app-config';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.secret',
  '*.token',
  '*.accessKey',
  '*.secretKey',
  '*.accessKeyId',
  '*.secretAccessKey',
];

@Module({})
export class LoggingModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: LoggingModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.log.level,
            // The request-context middleware has already validated or generated the ID.
            genReqId: (req: IncomingMessage) => (req as IncomingMessage & { id?: string }).id ?? randomUUID(),
            redact: { paths: REDACT_PATHS, censor: '[redacted]' },
            serializers: {
              req: (req: { id: string; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
              res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
            },
            customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
            // Health probes are frequent and uninteresting when they succeed.
            autoLogging: { ignore: (req) => req.url?.startsWith('/api/v1/health/') === true },
          },
        }),
      ],
    };
  }
}
