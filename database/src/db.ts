// Runtime database access for the backend: Prisma 7 with the PostgreSQL
// driver adapter, connected as the RESTRICTED role abhilekh_app. Never use the
// owner role at runtime.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';
import { databaseUrl } from './urls.ts';

/** Prisma client for an explicit connection string (the backend passes its validated DATABASE_URL). */
export function createPrismaClient(connectionString: string, opts: { max?: number } = {}): PrismaClient {
  const adapter = new PrismaPg({ connectionString, max: opts.max ?? 10 });
  return new PrismaClient({ adapter });
}

/** Prisma client as abhilekh_app, built from the .env values (APP_DATABASE_URL overrides). */
export function createAppPrismaClient(database?: string): PrismaClient {
  return createPrismaClient(process.env.APP_DATABASE_URL ?? databaseUrl('app', database));
}
