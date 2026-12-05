// Process entry point: load and validate configuration, then serve.
// Invalid configuration stops the process before anything listens, printing
// only the names of the offending keys.
import 'reflect-metadata';
import { loadDevelopmentEnvFile } from './platform/config/load-env';
import { ConfigValidationError, loadConfig } from './platform/config/app-config';
import { createApp } from './bootstrap';

async function main(): Promise<void> {
  loadDevelopmentEnvFile();
  let config;
  try {
    config = loadConfig(process.env);
  } catch (e) {
    if (e instanceof ConfigValidationError) {
      console.error(e.message);
      process.exit(1);
    }
    throw e;
  }
  const app = await createApp(config);
  await app.listen(config.http.port, config.http.host);
}

main().catch((e) => {
  console.error('Fatal startup error:', e instanceof Error ? e.name : 'Error');
  console.error(e);
  process.exit(1);
});
