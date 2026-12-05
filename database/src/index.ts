// Public API of the database package, consumed by the backend (compiled to
// dist/ by `npm run build`). Migrations and schema stay in this package.
export { createPrismaClient, createAppPrismaClient } from './db.ts';
export { databaseUrl } from './urls.ts';
export type { DbRole } from './urls.ts';
export { PrismaClient, Prisma } from './generated/prisma/client.ts';
