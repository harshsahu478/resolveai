// The users repository against a real database (M2-2). Writes here commit (the functions take the
// Database, not a transaction), so only fixed IDs are used: reruns create nothing new. One row,
// for NEW_AUTH_USER_ID, is created on the first run and kept, like the tenancy fixtures.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../client.js';
import { ensureTenancyFixtures, USER_U } from '../testing/fixtures.js';
import { inCi, readAppDatabaseUrl } from '../testing/integration.js';
import { ensureUserForAuthIdentity, findUserByAuthIdentity } from './users.js';

const databaseUrl = readAppDatabaseUrl();
const USER_U_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d1'; // fixture user U's auth identity
const NEW_AUTH_USER_ID = 'd0000000-0000-4000-8000-0000000000f1'; // created by this suite

describe.skipIf(!databaseUrl && !inCi)('users repository (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 4 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  it('finds an existing user by auth identity', async () => {
    expect(await findUserByAuthIdentity(database, USER_U_AUTH_ID)).toEqual({ id: USER_U });
  });

  it('finds nothing for an unknown auth identity (and creates nothing)', async () => {
    const unknown = randomUUID();
    expect(await findUserByAuthIdentity(database, unknown)).toBeUndefined();
    expect(await findUserByAuthIdentity(database, unknown)).toBeUndefined();
  });

  it('ensure returns the existing user without creating another', async () => {
    expect(await ensureUserForAuthIdentity(database, USER_U_AUTH_ID)).toEqual({ id: USER_U });
  });

  it('ensure creates a user once, and concurrent calls all get the same row', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => ensureUserForAuthIdentity(database, NEW_AUTH_USER_ID)),
    );
    const ids = new Set(results.map((user) => user.id));
    expect(ids.size).toBe(1);
    expect(await findUserByAuthIdentity(database, NEW_AUTH_USER_ID)).toEqual(results[0]);
  });

  it('rejects a malformed auth identity before querying', async () => {
    await expect(findUserByAuthIdentity(database, 'not-a-uuid')).rejects.toThrow('authUserId is not a valid UUID');
    await expect(ensureUserForAuthIdentity(database, "x' or 1=1 --")).rejects.toThrow(TypeError);
  });
});
