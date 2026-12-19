// The organization-from-URL guard against a real database (ARCHITECTURE §5.2, §7.3, §13.3 S1;
// PRD §3.1, TEN-2, TEN-8). The API half of S1: another organization's routes answer 404.
//
// Uses the shared fixtures from @resolveai/database/testing:
//   U: admin in A, customer in B.  V: agent in B only.  W: deactivated agent in A only.
// A FakeIdentityResolver replaces the production CookieIdentityResolver through overrideProvider,
// so these tests can pick the caller directly. Nothing else can enable it. The same guard behind
// real cookie sessions is covered in auth/auth.integration.spec.ts.
//
// DATABASE_URL (as resolveai_app) comes from the environment or apps/api/.env. Locally the suite
// skips without it; in CI (CI=true) a missing URL fails instead.
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createDatabase, type Database } from '@resolveai/database';
import {
  ensureTenancyFixtures,
  ORG_A,
  ORG_A_NAME,
  ORG_A_SLUG,
  ORG_B,
  ORG_B_NAME,
  ORG_B_SLUG,
  USER_U,
  USER_V,
  USER_W,
} from '@resolveai/database/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from '../app-setup.js';
import { AUTH_CONFIG } from '../auth/auth-config.js';
import { AUTH_PROVIDER, UnconfiguredAuthProvider } from '../auth/auth-provider.js';
import { AppModule } from '../app.module.js';
import { IDENTITY_RESOLVER, type Identity, type IdentityResolver } from '../common/identity.js';
import { loadEnvFileIfPresent } from '../config.js';
import { DATABASE } from '../database/database.constants.js';

loadEnvFileIfPresent(resolve(import.meta.dirname, '../../.env'));
const databaseUrl = process.env.DATABASE_URL;
const inCi = process.env.CI === 'true';

class FakeIdentityResolver implements IdentityResolver {
  userId: string | null = null;

  async resolve(): Promise<Identity | null> {
    return this.userId ? { userId: this.userId, sessionId: `session-of-${this.userId}` } : null;
  }
}

const NOT_FOUND = { statusCode: 404, message: 'Not Found' };
const FORBIDDEN = { statusCode: 403, message: 'Forbidden' };

describe.skipIf(!databaseUrl && !inCi)('organization routes (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  const identity = new FakeIdentityResolver();

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 2 });
    await ensureTenancyFixtures(database);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(IDENTITY_RESOLVER)
      .useValue(identity)
      // Never the real adapter, even if the shell exports SUPABASE_* for the real-stack tests.
      .overrideProvider(AUTH_PROVIDER)
      .useValue(new UnconfiguredAuthProvider())
      .overrideProvider(AUTH_CONFIG)
      .useValue({ webOrigin: 'http://localhost:5173', csrfSecret: Buffer.alloc(32, 1) })
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    // Closing the app runs DatabaseModule's shutdown hook, which closes the pool.
    if (app) await app.close();
    else await database?.close();
  });

  function get(userId: string | null, path: string) {
    identity.userId = userId;
    return request(app!.getHttpServer()).get(`/api/v1${path}`);
  }

  describe('not signed in', () => {
    it.each([`/app/${ORG_A_SLUG}/context`, `/portal/${ORG_B_SLUG}/context`, '/app/no-such-org/context'])(
      '%s answers 401',
      async (path) => {
        await get(null, path).expect(401, { statusCode: 401, message: 'Unauthorized' });
      },
    );
  });

  describe('members get their own organization (TEN-8)', () => {
    it("U (admin in A) gets A's staff context", async () => {
      const response = await get(USER_U, `/app/${ORG_A_SLUG}/context`).expect(200);
      expect(response.body).toEqual({
        organization: { id: ORG_A, name: ORG_A_NAME, slug: ORG_A_SLUG },
        role: 'admin',
      });
      expect(response.text).not.toContain(ORG_B);
      expect(response.text).not.toContain(ORG_B_NAME);
    });

    it("U (customer in B) gets B's portal context, and nothing from A", async () => {
      const response = await get(USER_U, `/portal/${ORG_B_SLUG}/context`).expect(200);
      expect(response.body).toEqual({
        organization: { id: ORG_B, name: ORG_B_NAME, slug: ORG_B_SLUG },
        role: 'customer',
      });
      expect(response.text).not.toContain(ORG_A);
      expect(response.text).not.toContain(ORG_A_NAME);
    });

    it("V (agent in B) gets B's staff context", async () => {
      const response = await get(USER_V, `/app/${ORG_B_SLUG}/context`).expect(200);
      expect(response.body.role).toBe('agent');
    });
  });

  describe('S1: another organization is 404, indistinguishable from a missing one', () => {
    it.each([
      ['V, not a member of A, on its staff routes', USER_V, `/app/${ORG_A_SLUG}/context`],
      ['V, not a member of A, on its portal', USER_V, `/portal/${ORG_A_SLUG}/context`],
      ['W, whose membership in A is deactivated, on its staff routes', USER_W, `/app/${ORG_A_SLUG}/context`],
      ['W, whose membership in A is deactivated, on its portal', USER_W, `/portal/${ORG_A_SLUG}/context`],
      ['U, on an organization that does not exist', USER_U, '/app/no-such-org-zz/context'],
      ['U, with a malformed slug (uppercase)', USER_U, '/app/Isolation-Test-A/context'],
      ['U, with a malformed slug (too short)', USER_U, '/portal/ab/context'],
    ])('%s', async (_case, userId, path) => {
      const response = await get(userId, path).expect(404);
      expect(response.body).toEqual(NOT_FOUND);
      for (const leak of [ORG_A, ORG_B, ORG_A_NAME, ORG_B_NAME]) expect(response.text).not.toContain(leak);
    });
  });

  describe('the wrong kind of membership is 403 (PRD §3.2: customer is not a staff role)', () => {
    it("U, a customer in B, on B's staff routes", async () => {
      await get(USER_U, `/app/${ORG_B_SLUG}/context`).expect(403, FORBIDDEN);
    });

    it("U, an admin in A, on A's customer portal", async () => {
      await get(USER_U, `/portal/${ORG_A_SLUG}/context`).expect(403, FORBIDDEN);
    });
  });

  it('the organization comes from the URL only: a header or query naming another org changes nothing', async () => {
    identity.userId = USER_V;
    const response = await request(app!.getHttpServer())
      .get(`/api/v1/app/${ORG_A_SLUG}/context?orgSlug=${ORG_B_SLUG}`)
      .set('x-organization-id', ORG_B)
      .expect(404);
    expect(response.body).toEqual(NOT_FOUND);
  });
});
