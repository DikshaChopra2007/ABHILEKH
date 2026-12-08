// Operator CLI for user provisioning and lifecycle (Phase 5).
//
// Until the permission layer exists (Phase 6), user administration is NOT
// exposed over HTTP. Operators with access to the server's configuration run
// these commands instead; they are audited with actor SYSTEM. In Phase 6 the
// same service backs the /users API, and `provision` gains the SUPER_ADMIN
// role grant that turns it into the one-time bootstrap (BACKEND_DESIGN §4,
// INFRASTRUCTURE_DESIGN §12 step 4).
//
//   npm run users -- provision  --username <u> --email <e> --full-name "<name>" [--designation <d>] [--service-number <n>]
//   npm run users -- retry      --user-id <uuid>
//   npm run users -- deactivate --user-id <uuid> --reason "<text>"
//   npm run users -- activate   --user-id <uuid> --reason "<text>"
//   npm run users -- bootstrap-super-admin --username <u> --email <e> --full-name "<name>"
//   npm run users -- idp-out-of-sync
//   npm run users -- sync-idp   --user-id <uuid> | --all
//
// idp-out-of-sync / sync-idp (BL-P5-01, Phase 6): list the users whose latest
// `user.idp_sync_failed` has no later successful re-sync (derived from audit_events under the
// Q-15 clarification; prints ids, usernames and statuses only), and re-apply the Keycloak
// enabled state and email for one user or for every listed user. Exit code 1 if any sync failed.
//
// bootstrap-super-admin (Phase 6, D-7, D-7a/b/c; M0b §16) is the ONLY way to create the
// first Super Admin; there is no HTTP route for it. It runs once: if any ACTIVE or PENDING
// Super Admin exists it is refused (audited DENIED SUPER_ADMIN_EXISTS, exit code 2). It
// always creates a NEW platform-only user (D-7a). If the Keycloak step fails the user stays
// PENDING_PROVISIONING with its grant (exit code 1); `retry --user-id` finishes it (M0b §16).
//
// Credentials (Q-16, open): new Keycloak users must set a password at first
// sign-in (UPDATE_PASSWORD). How they first receive access (execute-actions
// email or an administrator-set temporary password in Keycloak) is Q-16.
// This tool never asks for, prints or stores a password.
import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DomainError } from '../platform/common/errors/domain-error';
import { ConfigValidationError, loadConfig, type AppConfig } from '../platform/config/app-config';
import { ConfigModule } from '../platform/config/config.module';
import { loadDevelopmentEnvFile } from '../platform/config/load-env';
import { DatabaseModule } from '../platform/database/database.module';
import { IdentityProviderModule } from '../platform/identity-provider/identity-provider.module';
import { AuditModule } from '../security/audit/audit.module';
import { UsersModule } from '../modules/users/users.module';
import { UserProvisioningService, type OperationActor } from '../modules/users/user-provisioning.service';

const SYSTEM: OperationActor = { type: 'SYSTEM', username: 'cli' };

function cliModule(config: AppConfig) {
  @Module({ imports: [ConfigModule.forRoot(config), DatabaseModule, IdentityProviderModule, AuditModule, UsersModule] })
  class CliModule {}
  return CliModule;
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      username: { type: 'string' }, email: { type: 'string' }, 'full-name': { type: 'string' },
      designation: { type: 'string' }, 'service-number': { type: 'string' },
      'user-id': { type: 'string' }, reason: { type: 'string' }, all: { type: 'boolean' },
    },
    strict: true,
  });

  loadDevelopmentEnvFile();
  const config = loadConfig({ ...process.env, LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn' });
  const ctx = await NestFactory.createApplicationContext(cliModule(config), { logger: ['error', 'warn'] });
  try {
    const users = ctx.get(UserProvisioningService);
    const need = (k: keyof typeof values) => {
      const v = values[k];
      if (typeof v !== 'string' || !v) throw new Error(`--${k} is required`);
      return v;
    };
    let out: unknown;
    switch (command) {
      case 'provision': {
        const r = await users.provision({ username: need('username'), email: need('email'), fullName: need('full-name'), designation: values.designation, serviceNumber: values['service-number'] }, SYSTEM);
        out = { id: r.user.id, username: r.user.username, status: r.user.status, pending: r.pending, idpError: r.idpError };
        break;
      }
      case 'retry': {
        const r = await users.retry(need('user-id'), SYSTEM);
        out = { id: r.user.id, username: r.user.username, status: r.user.status, pending: r.pending, idpError: r.idpError };
        break;
      }
      case 'bootstrap-super-admin': {
        try {
          const r = await users.bootstrapSuperAdmin({ username: need('username'), email: need('email'), fullName: need('full-name') }, { type: 'SYSTEM', username: 'cli' });
          console.log(JSON.stringify({ id: r.user.id, username: r.user.username, status: r.user.status, pending: r.pending, idpError: r.idpError }));
          if (r.pending) console.error(`Keycloak step pending; finish with: npm run users -- retry --user-id ${r.user.id}`);
          return r.pending ? 1 : 0;
        } catch (e) {
          if (e instanceof DomainError && e.code === 'SUPER_ADMIN_EXISTS') { console.error(`${e.code}: ${e.message}`); return 2; }
          throw e;
        }
      }
      case 'deactivate':
      case 'activate': {
        const r = await users[command](need('user-id'), need('reason'), SYSTEM);
        out = { id: r.user.id, username: r.user.username, status: r.user.status, idpSyncPending: r.idpSyncPending };
        break;
      }
      case 'idp-out-of-sync': {
        out = { users: await users.listOutOfSync() };
        break;
      }
      case 'sync-idp': {
        if (Boolean(values.all) === Boolean(values['user-id'])) throw new Error('give exactly one of --user-id or --all');
        const ids = values.all ? (await users.listOutOfSync()).map((u) => u.id) : [need('user-id')];
        const results: Array<{ id: string; synced: boolean; error?: string }> = [];
        for (const id of ids) {
          try {
            const u = await users.findUser(id);
            await users.resyncIdentity(u, SYSTEM);
            results.push({ id, synced: true });
          } catch (e) {
            results.push({ id, synced: false, error: e instanceof DomainError ? e.code : 'ERROR' });
          }
        }
        console.log(JSON.stringify({ results }));
        return results.every((r) => r.synced) ? 0 : 1;
      }
      default:
        console.error('usage: users <provision|retry|deactivate|activate|bootstrap-super-admin|idp-out-of-sync|sync-idp> [options] (see src/cli/users.ts)');
        return 2;
    }
    console.log(JSON.stringify(out));
    return 0;
  } finally {
    await ctx.close();
  }
}

main().then((code) => { process.exitCode = code; }, (e) => {
  if (e instanceof ConfigValidationError || e instanceof DomainError) console.error(`${e.name}: ${e.message}`);
  else console.error(e instanceof Error ? `${e.name}: ${e.message}` : 'error');
  process.exitCode = 1;
});
