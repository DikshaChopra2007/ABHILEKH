// Application assembly, shared by main.ts and the tests so both run exactly
// the same HTTP pipeline:
//
//   request-context (request ID) → security headers → CORS → body parsing
//   → routes under /api/v1 (URI versioning) → global ValidationPipe
//   → global ProblemExceptionFilter (RFC 9457)
import 'reflect-metadata';
import { VersioningType, type DynamicModule, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import type { AppConfig } from './platform/config/app-config';
import { requestContextMiddleware } from './platform/common/context/request-context';
import { ProblemExceptionFilter } from './platform/common/filters/problem-exception.filter';
import { securityHeaders } from './platform/common/http/security-headers.middleware';
import { createValidationPipe } from './platform/common/validation/validation-pipe';

export const API_PREFIX = 'api';
export const DOCS_PATH = `/${API_PREFIX}/docs`;
/** JSON bodies are small metadata; uploads use a streaming multipart parser (Phase 8). */
export const JSON_BODY_LIMIT = '100kb';

export async function createApp(config: AppConfig, extraImports: DynamicModule['imports'] = []): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config, extraImports), {
    bufferLogs: true,
    bodyParser: false, // registered below, after the request-context middleware, with explicit limits
  });
  app.useLogger(app.get(Logger));
  app.flushLogs();

  const express = app.getHttpAdapter().getInstance();
  express.disable('x-powered-by');
  express.set('trust proxy', config.http.trustProxyHops);

  app.use(requestContextMiddleware);
  app.use(securityHeaders({ docsPath: config.swagger.enabled ? DOCS_PATH : undefined }));
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT, strict: true });

  // CORS only for explicitly configured origins (the BFF). None by default.
  if (config.http.corsOrigins.length) {
    app.enableCors({ origin: config.http.corsOrigins, credentials: false, exposedHeaders: ['X-Request-Id', 'ETag'], maxAge: 600 });
  }

  app.setGlobalPrefix(API_PREFIX);
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new ProblemExceptionFilter());
  app.enableShutdownHooks();

  if (config.swagger.enabled) {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder()
      .setTitle('ABHILEKH API')
      .setDescription('ABHILEKH V1 — investigation and evidence management API (API_DESIGN.md)')
      .setVersion('1')
      .addBearerAuth()
      .build());
    SwaggerModule.setup(DOCS_PATH.slice(1), app, document, { jsonDocumentUrl: `${DOCS_PATH.slice(1)}/openapi.json` });
  }
  return app;
}
