// Readiness checks (API_DESIGN §2, BACKEND_DESIGN §14): PostgreSQL, object
// store, Keycloak JWKS, and ClamAV when scanning is required. Each check runs
// in parallel under a per-attempt timeout. The HTTP response is deliberately
// minimal; per-dependency detail goes to the log only.
//
// Resilience without hiding failures:
//   - TRANSIENT failures (timeout, refused/reset connection, HTTP 5xx, storage
//     UNAVAILABLE) are retried a bounded number of times (HEALTH_CHECK_RETRIES,
//     default 1) after a short backoff. Keycloak in dev mode can take more than
//     3 s to answer its first requests after a restart (measured 2026-12-05).
//   - GENUINE failures (HTTP 4xx such as a wrong realm, no signing keys, an
//     unexpected scanner reply, storage DENIED or INTEGRITY) fail immediately.
//   - Startup grace: after boot, a background warm-up probes all dependencies
//     until they are ready or HEALTH_STARTUP_GRACE_MS expires, logging one
//     summary line. During the grace window, readiness failures are logged at
//     info, not warn. /health/ready ALWAYS reports the true state (503 until
//     every dependency answers); the grace period changes log levels only.
import net from 'node:net';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { EvidenceStore } from 'abhilekh-storage';
import { APP_CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/app-config';
import { PrismaService } from '../database/prisma.service';
import { EVIDENCE_STORE } from '../storage/storage.module';

export type DependencyName = 'database' | 'objectStore' | 'oidcJwks' | 'malwareScanner';
export interface DependencyResult { name: DependencyName; ok: boolean; ms: number; attempts: number; error?: string }
export interface ReadinessReport { ok: boolean; dependencies: DependencyResult[] }

class CheckTimeout extends Error {
  constructor() { super('timeout'); this.name = 'CheckTimeout'; }
}

const TRANSIENT_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UNAVAILABLE', 'TIMEOUT',
  // TCP accepted, then closed with no bytes: the Docker port proxy accepts while
  // clamd is still loading signatures (measured on a cold start, ~65 s).
  'EMPTY_REPLY',
]);
const RETRY_BACKOFF_MS = 250;

/** The most specific code of an error or its cause (fetch wraps network errors in TypeError("fetch failed")). */
function codeOf(e: unknown): string | undefined {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const c = err?.code ?? err?.cause?.code;
  return typeof c === 'string' ? c : undefined;
}

/** Error description for logs: class name and code only. Never messages, which could carry URLs with credentials. */
function describe(e: unknown): string {
  return [(e as { name?: string } | null)?.name ?? 'Error', codeOf(e)].filter(Boolean).join(':');
}

export function isTransient(e: unknown): boolean {
  if (e instanceof CheckTimeout) return true;
  const name = (e as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return true; // fetch's own AbortSignal.timeout
  const code = codeOf(e);
  if (code && (TRANSIENT_CODES.has(code) || /^HTTP_5\d\d$/.test(code))) return true;
  // Errors with no code at all (for example a driver error during connection setup) are treated as transient once.
  return code === undefined && name !== 'CheckError';
}

/** A definite, non-retryable failure (wrong configuration, wrong answer). */
class CheckError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'CheckError'; }
}

@Injectable()
export class HealthService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Health');
  private readonly startedAt = Date.now();
  private warmup: { stopped: boolean; timer?: NodeJS.Timeout } = { stopped: false };

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
  ) {}

  private inStartupGrace(): boolean {
    return Date.now() - this.startedAt < this.config.health.startupGraceMs;
  }

  async readiness(): Promise<ReadinessReport> {
    const checks: Array<[DependencyName, () => Promise<void>]> = [
      ['database', () => this.prisma.ping()],
      ['objectStore', async () => { await this.store.checkReadiness(); }],
      ['oidcJwks', () => this.checkJwks()],
    ];
    if (this.config.scan.mode === 'required') checks.push(['malwareScanner', () => this.checkClamd()]);

    const dependencies = await Promise.all(checks.map(([name, fn]) => this.withRetry(name, fn)));
    const ok = dependencies.every((d) => d.ok);
    if (!ok) {
      if (this.inStartupGrace()) this.logger.log({ dependencies }, 'readiness: dependencies not ready yet (startup grace)');
      else this.logger.warn({ dependencies }, 'readiness check failed');
    }
    return { ok, dependencies };
  }

  /** Background warm-up after boot: never blocks startup or liveness; logs one summary line. */
  onApplicationBootstrap(): void {
    if (this.config.health.startupGraceMs <= 0) return;
    const run = async () => {
      if (this.warmup.stopped) return;
      const report = await this.readiness().catch(() => undefined);
      if (this.warmup.stopped) return;
      if (report?.ok) {
        this.logger.log({ afterMs: Date.now() - this.startedAt }, 'all dependencies ready');
      } else if (!this.inStartupGrace()) {
        this.logger.error({ dependencies: report?.dependencies.filter((d) => !d.ok) }, 'dependencies still unavailable after the startup grace period');
      } else {
        this.warmup.timer = setTimeout(run, 2000);
        this.warmup.timer.unref();
      }
    };
    this.warmup.timer = setTimeout(run, 0);
    this.warmup.timer.unref();
  }

  onApplicationShutdown(): void {
    this.warmup.stopped = true;
    clearTimeout(this.warmup.timer);
  }

  private async withRetry(name: DependencyName, fn: () => Promise<void>): Promise<DependencyResult> {
    const t0 = Date.now();
    const maxAttempts = 1 + this.config.health.checkRetries;
    let last: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.attempt(fn);
        return { name, ok: true, ms: Date.now() - t0, attempts: attempt };
      } catch (e) {
        last = e;
        if (!isTransient(e) || attempt === maxAttempts) {
          return { name, ok: false, ms: Date.now() - t0, attempts: attempt, error: describe(e) };
        }
        await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS));
      }
    }
    return { name, ok: false, ms: Date.now() - t0, attempts: maxAttempts, error: describe(last) };
  }

  private async attempt(fn: () => Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        fn(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CheckTimeout()), this.config.health.checkTimeoutMs); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The issuer's discovery document must point to a JWKS with at least one signing key. */
  private async checkJwks(): Promise<void> {
    const signal = AbortSignal.timeout(this.config.health.checkTimeoutMs);
    const discovery = await fetch(`${this.config.oidc.issuer}/.well-known/openid-configuration`, { signal });
    if (!discovery.ok) throw discovery.status >= 500 ? Object.assign(new Error('discovery'), { code: `HTTP_${discovery.status}` }) : new CheckError(`HTTP_${discovery.status}`);
    const { jwks_uri: jwksUri } = (await discovery.json()) as { jwks_uri?: string };
    if (!jwksUri) throw new CheckError('NO_JWKS_URI');
    const jwks = await fetch(jwksUri, { signal });
    if (!jwks.ok) throw jwks.status >= 500 ? Object.assign(new Error('jwks'), { code: `HTTP_${jwks.status}` }) : new CheckError(`HTTP_${jwks.status}`);
    const { keys } = (await jwks.json()) as { keys?: unknown[] };
    if (!Array.isArray(keys) || keys.length === 0) throw new CheckError('NO_KEYS');
  }

  /**
   * clamd answers PING with PONG. This connectivity probe stays here until the
   * malware-scan module (Phase 8) provides the scanner port; the scanning
   * client itself is not part of the foundation.
   */
  private checkClamd(): Promise<void> {
    const { host, port } = this.config.scan;
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      let reply = '';
      const fail = (e: Error) => { socket.destroy(); reject(e); };
      socket.setTimeout(this.config.health.checkTimeoutMs, () => fail(Object.assign(new Error('clamd'), { code: 'TIMEOUT' })));
      socket.on('connect', () => socket.write('zPING\0'));
      socket.on('data', (d) => { reply += d.toString('latin1'); });
      socket.on('error', (e) => fail(e));
      socket.on('end', () => {
        socket.destroy();
        const text = reply.replace(/\0/g, '').trim();
        if (text === 'PONG') resolve();
        else if (text === '') reject(Object.assign(new Error('clamd closed without replying'), { code: 'EMPTY_REPLY' }));
        else reject(new CheckError('UNEXPECTED_REPLY')); // something answered, and it is not clamd: genuine
      });
    });
  }
}
