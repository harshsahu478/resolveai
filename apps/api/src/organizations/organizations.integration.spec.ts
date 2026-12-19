// Organization creation and the chooser through the API (M2-3; PRD J1, TEN-8, AUTH-1;
// ARCHITECTURE §6.3, §11.2). The InMemoryAuthProvider stands in for Supabase Auth; sessions,
// cookies, CSRF, the guards and the database are the production code.
//
// Every test signs in a fresh random user, so "exactly these memberships" stays exact on reruns,
// even though created organizations persist in resolveai_dev (resolveai_app has no DELETE).
// Fixtures U/V/W/X/Y are never changed.
//
// DATABASE_URL (as resolveai_app) comes from the environment or apps/api/.env. Locally the suite
// skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createDatabase, type Database } from '@resolveai/database';
import {
  ensureTenancyFixtures,
  ORG_A,
  ORG_A_SLUG,
  ORG_B,
  ORG_B_SLUG,
  USER_X_AUTH_ID,
  USER_Y_AUTH_ID,
} from '@resolveai/database/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from '../app-setup.js';
import { AppModule } from '../app.module.js';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth-config.js';
import { AUTH_PROVIDER } from '../auth/auth-provider.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '../auth/session-cookies.js';
import { InMemoryAuthProvider } from '../auth/testing/in-memory-auth-provider.js';
import { loadEnvFileIfPresent } from '../config.js';
import { DATABASE } from '../database/database.constants.js';

loadEnvFileIfPresent(resolve(import.meta.dirname, '../../.env'));
const databaseUrl = process.env.DATABASE_URL;
const inCi = process.env.CI === 'true';

const WEB_ORIGIN = 'http://localhost:5173';
const authConfig: AuthConfig = { webOrigin: WEB_ORIGIN, csrfSecret: Buffer.from('3c'.repeat(32), 'hex') };
const PASSWORD = 'correct horse battery staple';
const USER_U_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d1'; // fixture U: admin in A, customer in B

const freshSlug = () => `m2-3-${randomUUID().slice(0, 8)}`;

interface Session {
  readonly userId: string;
  readonly cookie: string;
  readonly csrfToken: string;
}

describe.skipIf(!databaseUrl && !inCi)('organizations API (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  const provider = new InMemoryAuthProvider();

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 4 });
    await ensureTenancyFixtures(database);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AUTH_PROVIDER)
      .useValue(provider)
      .overrideProvider(AUTH_CONFIG)
      .useValue(authConfig)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    else await database?.close();
  });

  const http = () => request(app!.getHttpServer());

  async function signIn(email: string, authUserId?: string): Promise<Session> {
    provider.seedVerifiedAccount(email, PASSWORD, authUserId);
    const response = await http()
      .post('/api/v1/auth/sign-in')
      .set('Origin', WEB_ORIGIN)
      .send({ email, password: PASSWORD })
      .expect(200);
    const cookies = (response.headers['set-cookie'] as unknown as string[]).map((line) => line.split(';')[0]);
    const cookie = cookies.filter((pair) => pair.startsWith(ACCESS_COOKIE) || pair.startsWith(REFRESH_COOKIE)).join('; ');
    return { userId: response.body.user.id, cookie, csrfToken: response.body.csrfToken };
  }

  /** A new user who has never been seen before: random email, so random auth and user IDs. */
  const freshUser = () => signIn(`m2-3-${randomUUID()}@example.test`);

  const create = (session: Session, body: unknown) =>
    http()
      .post('/api/v1/organizations')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', session.cookie)
      .set('X-CSRF-Token', session.csrfToken)
      .send(body as object);

  const chooser = (session: Session) => http().get('/api/v1/organizations').set('Cookie', session.cookie);

  describe('creating an organization (J1, TEN-8)', () => {
    it('answers 201, and the creator is its Admin on /app and in the chooser', async () => {
      const creator = await freshUser();
      const slug = freshSlug();
      const response = await create(creator, { name: '  Acme Support ', slug }).expect(201);
      expect(response.body).toEqual({
        organization: { id: expect.any(String), name: 'Acme Support', slug },
        role: 'admin',
      });
      const organization = response.body.organization;

      await http()
        .get(`/api/v1/app/${slug}/context`)
        .set('Cookie', creator.cookie)
        .expect(200, { organization, role: 'admin' });
      await chooser(creator).expect(200, [{ organization, role: 'admin', kind: 'staff' }]);
    });

    it('a taken slug is 409, and the second creator gains nothing', async () => {
      const first = await freshUser();
      const second = await freshUser();
      const slug = freshSlug();
      await create(first, { name: 'First', slug }).expect(201);
      const conflict = await create(second, { name: 'Second', slug }).expect(409);
      expect(conflict.body).toEqual({ statusCode: 409, error: 'Conflict', message: 'That slug is already taken' });
      await chooser(second).expect(200, []);
    });

    it("an existing fixture organization's slug is also 409", async () => {
      await create(await freshUser(), { name: 'Copycat', slug: ORG_A_SLUG }).expect(409);
    });

    it('two concurrent requests for one slug: one 201, one 409', async () => {
      const [a, b] = [await freshUser(), await freshUser()];
      const slug = freshSlug();
      const statuses = (await Promise.all([create(a, { name: 'A', slug }), create(b, { name: 'B', slug })])).map(
        (response) => response.status,
      );
      expect(statuses.sort()).toEqual([201, 409]);
    });

    it.each([
      ['a reserved slug', { name: 'Acme', slug: 'support' }],
      ['a malformed slug', { name: 'Acme', slug: 'Acme Inc' }],
      ['a blank name', { name: '   ', slug: 'm2-3-blank-name' }],
      ['an unknown key', { name: 'Acme', slug: 'm2-3-unknown-key', ownerId: 'someone-else' }],
      ['a missing name', { slug: 'm2-3-missing-name' }],
    ])('%s is 422 and creates nothing', async (_case, body) => {
      const creator = await freshUser();
      await create(creator, body).expect(422);
      await chooser(creator).expect(200, []);
    });
  });

  describe('cross-org: another user never sees the new organization (404)', () => {
    it('on its staff routes, its portal, and in their own chooser', async () => {
      const creator = await freshUser();
      const outsider = await freshUser();
      const slug = freshSlug();
      await create(creator, { name: 'Private Org', slug }).expect(201);

      const staff = await http().get(`/api/v1/app/${slug}/context`).set('Cookie', outsider.cookie).expect(404);
      const portal = await http().get(`/api/v1/portal/${slug}/context`).set('Cookie', outsider.cookie).expect(404);
      for (const response of [staff, portal]) {
        expect(response.body).toEqual({ statusCode: 404, message: 'Not Found' });
        expect(response.text).not.toContain('Private Org');
      }
      await chooser(outsider).expect(200, []);
    });

    it("the creator never sees the fixture organizations they don't belong to", async () => {
      const creator = await freshUser();
      await create(creator, { name: 'Own Org', slug: freshSlug() }).expect(201);
      const entries = (await chooser(creator).expect(200)).body as { organization: { id: string } }[];
      const ids = entries.map((entry) => entry.organization.id);
      expect(ids).toHaveLength(1);
      expect(ids).not.toContain(ORG_A);
      expect(ids).not.toContain(ORG_B);
      await http().get(`/api/v1/app/${ORG_A_SLUG}/context`).set('Cookie', creator.cookie).expect(404);
    });
  });

  describe('the chooser (TEN-8)', () => {
    it('lists exactly the caller’s active memberships, staff and customer, sorted by name', async () => {
      // Fixture U is only read here: admin in A, customer in B.
      const u = await signIn('m2-3-fixture-u@example.test', USER_U_AUTH_ID);
      await chooser(u).expect(200, [
        { organization: { id: ORG_A, name: 'Isolation test A', slug: ORG_A_SLUG }, role: 'admin', kind: 'staff' },
        { organization: { id: ORG_B, name: 'Isolation test B', slug: ORG_B_SLUG }, role: 'customer', kind: 'customer' },
      ]);
    });

    it('a customer of two organizations (X, CUS-2) sees both, as customer, sorted by name', async () => {
      const x = await signIn('m2-6-fixture-x@example.test', USER_X_AUTH_ID);
      await chooser(x).expect(200, [
        { organization: { id: ORG_A, name: 'Isolation test A', slug: ORG_A_SLUG }, role: 'customer', kind: 'customer' },
        { organization: { id: ORG_B, name: 'Isolation test B', slug: ORG_B_SLUG }, role: 'customer', kind: 'customer' },
      ]);
    });

    it('a deactivated membership is not listed (Y: active in A, deactivated in B, TEN-10)', async () => {
      const y = await signIn('m2-6-fixture-y@example.test', USER_Y_AUTH_ID);
      const response = await chooser(y).expect(200, [
        { organization: { id: ORG_A, name: 'Isolation test A', slug: ORG_A_SLUG }, role: 'customer', kind: 'customer' },
      ]);
      expect(response.text).not.toContain(ORG_B);
    });

    it('a user with no memberships gets an empty list', async () => {
      await chooser(await freshUser()).expect(200, []);
    });

    it('lists every organization the caller created, sorted by name', async () => {
      const creator = await freshUser();
      const zed = (await create(creator, { name: 'Zed', slug: freshSlug() }).expect(201)).body.organization;
      const abc = (await create(creator, { name: 'Abc', slug: freshSlug() }).expect(201)).body.organization;
      await chooser(creator).expect(200, [
        { organization: abc, role: 'admin', kind: 'staff' },
        { organization: zed, role: 'admin', kind: 'staff' },
      ]);
    });
  });

  describe('authentication and CSRF', () => {
    it('creating without a session is 401', async () => {
      await http()
        .post('/api/v1/organizations')
        .set('Origin', WEB_ORIGIN)
        .send({ name: 'Anon', slug: freshSlug() })
        .expect(401);
    });

    it('the chooser without a session is 401', async () => {
      await http().get('/api/v1/organizations').expect(401);
    });

    it.each([
      ['no CSRF token', (session: Session) => ({ cookie: session.cookie, origin: WEB_ORIGIN })],
      ['a wrong CSRF token', (session: Session) => ({ cookie: session.cookie, origin: WEB_ORIGIN, token: 'wrong' })],
      ['no Origin', (session: Session) => ({ cookie: session.cookie, token: session.csrfToken })],
      [
        'a foreign Origin',
        (session: Session) => ({ cookie: session.cookie, origin: 'http://evil.localhost:5173', token: session.csrfToken }),
      ],
    ])('creating with %s is 403 and creates nothing', async (_case, pick) => {
      const creator = await freshUser();
      const { cookie, origin, token } = pick(creator) as { cookie: string; origin?: string; token?: string };
      const call = http().post('/api/v1/organizations').set('Cookie', cookie);
      if (origin) call.set('Origin', origin);
      if (token) call.set('X-CSRF-Token', token);
      await call.send({ name: 'Forged', slug: freshSlug() }).expect(403);
      await chooser(creator).expect(200, []);
    });
  });
});
