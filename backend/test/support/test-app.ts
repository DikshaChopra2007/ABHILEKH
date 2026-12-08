// Starts the real application (same bootstrap as main.ts) on an ephemeral
// loopback port, against the ISOLATED PHASE 6 TEST STACK only (test PostgreSQL
// on 5433, test Keycloak realm abhilekh-test, in-process S3 and clamd stubs).
// Logs are silenced. Run through: node tools/test-stack/test-stack.mjs run backend-e2e
import 'reflect-metadata';
import type { DynamicModule, INestApplication } from '@nestjs/common';
import { createApp } from '../../src/bootstrap';
import { loadConfig, type AppConfig } from '../../src/platform/config/app-config';
import { loadDevelopmentEnvFile } from '../../src/platform/config/load-env';

import { assertTestValues, ensureTestEnvironment, stubOverrides } from './test-environment';

export { ensureTestEnvironment };

loadDevelopmentEnvFile();

/** Per-test overrides pass the same deny-list (dev ports refused); stubs replace the object store and ClamAV. */
export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  assertTestValues(overrides, { overrides: true });
  return loadConfig({ ...process.env, LOG_LEVEL: 'silent', APP_PORT: '0', ...stubOverrides(), ...overrides });
}

export interface RunningApp { app: INestApplication; url: (path: string) => string; close: () => Promise<void> }

export async function startApp(config: AppConfig, extraImports: DynamicModule['imports'] = []): Promise<RunningApp> {
  await ensureTestEnvironment(); // already resolved whenever testConfig() could be called; kept as a guard
  const app = await createApp(config, extraImports);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as { port: number };
  return { app, url: (p: string) => `http://127.0.0.1:${port}${p}`, close: () => app.close() };
}

/** Polls readiness: Keycloak in dev mode can be slow on its first requests. */
export async function waitReady(url: string, timeoutMs = 30000): Promise<Response> {
  const t0 = Date.now();
  for (;;) {
    const r = await fetch(url);
    if (r.status === 200 || Date.now() - t0 > timeoutMs) return r;
    await new Promise((res) => setTimeout(res, 1000));
  }
}
