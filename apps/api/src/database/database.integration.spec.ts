// Runs against a real PostgreSQL when DATABASE_URL is available (from the environment or apps/api/.env).
// Without it, for example in CI, the suite is reported as skipped rather than failing.
import { createDatabase } from '@resolveai/database';
import { resolve } from 'node:path';
import { loadEnvFileIfPresent } from '../config.js';

loadEnvFileIfPresent(resolve(import.meta.dirname, '../../.env'));
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)('database connection (integration, needs DATABASE_URL)', () => {
  it('connects, answers select 1 and closes cleanly', async () => {
    const database = createDatabase(databaseUrl!, { maxConnections: 1 });
    try {
      await expect(database.ping()).resolves.toBeUndefined();
    } finally {
      await database.close();
    }
  });
});
