import fs from 'node:fs';
import path from 'node:path';

/** The repository root: the nearest ancestor that contains docker-compose.yml. */
function findRepoRoot(start: string): string | undefined {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'docker-compose.yml'))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

/**
 * Development convenience: load the repository's git-ignored .env (the same
 * file Docker Compose, database/ and storage/ use). Variables already set in
 * the environment win. In production nothing is loaded from disk: values come
 * from the deployment's secret store (INFRASTRUCTURE_DESIGN §8).
 */
export function loadDevelopmentEnvFile(env: NodeJS.ProcessEnv = process.env): void {
  if (env.APP_ENV === 'production') return;
  const root = findRepoRoot(__dirname);
  const file = env.ABHILEKH_ENV_FILE ?? (root ? path.join(root, '.env') : undefined);
  if (!file) return;
  try {
    process.loadEnvFile(file);
  } catch {
    // No .env file: rely on the process environment.
  }
}
