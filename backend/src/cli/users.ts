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
      'user-id': { type: 'string' }, reason: { type: 'string' },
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
      case 'deactivate':
      case 'activate': {
        const r = await users[command](need('user-id'), need('reason'), SYSTEM);
        out = { id: r.user.id, username: r.user.username, status: r.user.status, idpSyncPending: r.idpSyncPending };
        break;
      }
      default:
        console.error('usage: users <provision|retry|deactivate|activate> [options] (see src/cli/users.ts)');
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
