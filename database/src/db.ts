// Runtime database access for the backend (reference for Phase 2): Prisma 7
// with the PostgreSQL driver adapter, connected as the RESTRICTED role
// abhilekh_app. Never use the owner role at runtime.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';
import { databaseUrl } from './urls.ts';

export function createAppPrismaClient(database?: string): PrismaClient {
  const connectionString = process.env.APP_DATABASE_URL ?? databaseUrl('app', database);
  const adapter = new PrismaPg({ connectionString, max: 10 });
  return new PrismaClient({ adapter });
}
