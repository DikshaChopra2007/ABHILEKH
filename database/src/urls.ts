// Builds PostgreSQL connection strings from the Compose .env values, so the
// passwords exist in exactly one place. Never log the returned strings.
const ROLES = {
  owner: { user: 'abhilekh_owner', passwordVar: 'ABHILEKH_OWNER_PASSWORD' },
  app: { user: 'abhilekh_app', passwordVar: 'ABHILEKH_APP_PASSWORD' },
} as const;

export type DbRole = keyof typeof ROLES;

/** Database name: ABHILEKH_DB_NAME (e.g. abhilekh_test for tests), default "abhilekh". */
export function databaseUrl(role: DbRole, database = process.env.ABHILEKH_DB_NAME ?? 'abhilekh'): string {
  const { user, passwordVar } = ROLES[role];
  const password = process.env[passwordVar];
  if (!password) throw new Error(`${passwordVar} is not set (see .env.example)`);
  const host = process.env.POSTGRES_HOST ?? '127.0.0.1';
  const port = process.env.POSTGRES_PORT ?? '5432';
  return `postgresql://${user}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
}
