import { describe, expect, it } from 'vitest';
import { createDatabase } from './client.js';

// Port 1 on localhost has no PostgreSQL server, so connections are refused immediately.
const UNREACHABLE_URL = 'postgres://probe:not-a-real-password@127.0.0.1:1/probe';

describe('createDatabase', () => {
  it('does not connect until the first query', async () => {
    const database = createDatabase(UNREACHABLE_URL);
    await expect(database.close()).resolves.toBeUndefined();
  });

  it('rejects ping when the server is unreachable', async () => {
    const database = createDatabase(UNREACHABLE_URL, { maxConnections: 1, connectionTimeoutMs: 2_000 });
    try {
      await expect(database.ping()).rejects.toThrow();
    } finally {
      await database.close();
    }
  });
});
