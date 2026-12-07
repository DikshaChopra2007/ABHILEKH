// Startup role check (PHASE_6_FINAL_DESIGN_PROPOSAL §13.2 M3): the `roles`
// reference table must equal the ROLES constant of this build, code for code
// and scope for scope. On a mismatch the application refuses to start: a
// renamed or added role could otherwise change what a grant means.
//
// If the database is unreachable at startup the check is deferred (readiness
// already reports the outage) and runs again before the first actor is
// resolved; until it passes, every authenticated request fails closed (503).
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { DependencyUnavailableError } from '../../platform/common/errors/domain-error';
import { PrismaService } from '../../platform/database/prisma.service';
import { ROLES } from './roles';

export class RoleCatalogueMismatchError extends Error {
  constructor(readonly differences: string[]) {
    super(`roles table does not match this build: ${differences.join('; ')}`);
    this.name = 'RoleCatalogueMismatchError';
  }
}

/** Pure comparison, unit-tested. */
export function compareRoleCatalogue(rows: ReadonlyArray<{ code: string; scope: string }>): string[] {
  const diff: string[] = [];
  const db = new Map(rows.map((r) => [r.code, r.scope]));
  for (const [code, scope] of Object.entries(ROLES)) {
    if (!db.has(code)) diff.push(`missing ${code}`);
    else if (db.get(code) !== scope) diff.push(`${code} scope ${db.get(code)} ≠ ${scope}`);
  }
  for (const code of db.keys()) if (!(code in ROLES)) diff.push(`unknown ${code}`);
  return diff;
}

@Injectable()
export class RoleCatalogueCheck implements OnApplicationBootstrap {
  private readonly logger = new Logger('Authorization');
  private verified = false;
  private mismatch?: RoleCatalogueMismatchError;

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.verify();
    } catch (err) {
      if (err instanceof RoleCatalogueMismatchError) throw err; // refuse to start
      this.logger.warn('role catalogue check deferred: database unavailable at startup');
    }
  }

  /** Called before an actor is resolved. Cheap once verified. */
  async ensureVerified(): Promise<void> {
    if (this.verified) return;
    if (this.mismatch) throw new DependencyUnavailableError();
    try {
      await this.verify();
    } catch (err) {
      if (err instanceof RoleCatalogueMismatchError) this.logger.fatal({ differences: err.differences }, 'role catalogue mismatch');
      throw new DependencyUnavailableError();
    }
  }

  private async verify(): Promise<void> {
    const rows = await this.prisma.client.role.findMany({ select: { code: true, scope: true } });
    const diff = compareRoleCatalogue(rows);
    if (diff.length) {
      this.mismatch = new RoleCatalogueMismatchError(diff);
      throw this.mismatch;
    }
    this.verified = true;
  }
}
