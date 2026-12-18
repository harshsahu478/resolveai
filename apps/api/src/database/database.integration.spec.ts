// Runs against a real PostgreSQL when DATABASE_URL is available (from the environment or apps/api/.env).
// Locally, without it, the suite is reported as skipped. In CI (CI=true) a missing DATABASE_URL
// means the PostgreSQL service is misconfigured, so the test fails instead of skipping silently.
import { createDatabase } from '@resolveai/database';
import { resolve } from 'node:path';
import { loadEnvFileIfPresent } from '../config.js';

loadEnvFileIfPresent(resolve(import.meta.dirname, '../../.env'));
const databaseUrl = process.env.DATABASE_URL;
// GitHub Actions sets CI=true.
const inCi = process.env.CI === 'true';

describe.skipIf(!databaseUrl && !inCi)('database connection (integration, needs DATABASE_URL)', () => {
  it('connects, answers select 1 and closes cleanly', async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    const database = createDatabase(databaseUrl!, { maxConnections: 1 });
    try {
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
    }
  });
});
