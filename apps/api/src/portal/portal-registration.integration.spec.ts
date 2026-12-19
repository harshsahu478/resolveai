// Customer portal registration through the API (M2-4; PRD AUTH-4, CUS-1, D9, AUTH-1, INV-7;
// ARCHITECTURE §6.3, §11.2). The InMemoryAuthProvider stands in for Supabase Auth; sessions,
// cookies, CSRF, the guards and the database are the production code.
//
// Every test uses fresh random users and registers into fresh `m2-4-` organizations created
// through the API, so exact expectations stay exact on reruns, even though rows persist in
// resolveai_dev (resolveai_app has no DELETE). Fixtures A/B and U/V/W are only read.
//
// DATABASE_URL (as resolveai_app) comes from the environment or apps/api/.env. Locally the suite
// skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createDatabase, type Database } from '@resolveai/database';
import { ensureTenancyFixtures, ORG_A, ORG_A_SLUG, ORG_B_SLUG } from '@resolveai/database/testing';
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
const authConfig: AuthConfig = { webOrigin: WEB_ORIGIN, csrfSecret: Buffer.from('4d'.repeat(32), 'hex') };
const PASSWORD = 'correct horse battery staple';
const USER_W_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d3'; // fixture W: deactivated agent in A

const freshSlug = () => `m2-4-${randomUUID().slice(0, 8)}`;
const freshEmail = () => `m2-4-${randomUUID()}@example.test`;
const NOT_FOUND = { statusCode: 404, message: 'Not Found' };

interface Session {
  readonly userId: string;
  readonly cookie: string;
  readonly csrfToken: string;
}

interface Organization {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

describe.skipIf(!databaseUrl && !inCi)('portal registration API (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  const provider = new InMemoryAuthProvider();

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 6 });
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
  const auth = (path: string) => http().post(`/api/v1/auth/${path}`).set('Origin', WEB_ORIGIN);

  /** Signs in an account that already exists at the provider. */
  async function signIn(email: string): Promise<Session> {
    const response = await auth('sign-in').send({ email, password: PASSWORD }).expect(200);
    const cookies = (response.headers['set-cookie'] as unknown as string[]).map((line) => line.split(';')[0]);
    const cookie = cookies.filter((pair) => pair.startsWith(ACCESS_COOKIE) || pair.startsWith(REFRESH_COOKIE)).join('; ');
    return { userId: response.body.user.id, cookie, csrfToken: response.body.csrfToken };
  }

  /** An existing, verified account with no memberships. */
  async function freshUser(authUserId?: string): Promise<Session> {
    const email = freshEmail();
    provider.seedVerifiedAccount(email, PASSWORD, authUserId);
    return signIn(email);
  }

  const register = (session: Session, slug: string) =>
    http()
      .post(`/api/v1/portal/${slug}/registration`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', session.cookie)
      .set('X-CSRF-Token', session.csrfToken);

  const chooser = (session: Session) => http().get('/api/v1/organizations').set('Cookie', session.cookie).expect(200);

  /** A fresh organization created through the API, and its Admin's session. */
  async function freshOrganization(name = 'Portal Co'): Promise<{ organization: Organization; admin: Session }> {
    const admin = await freshUser();
    const response = await http()
      .post('/api/v1/organizations')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ name, slug: freshSlug() })
      .expect(201);
    return { organization: response.body.organization as Organization, admin };
  }

  describe('the full flow for a new email: sign-up → verify → sign-in → registration (AUTH-4, CUS-1)', () => {
    it('makes the user a Customer of that organization, on its portal and in the chooser', async () => {
      const { organization } = await freshOrganization();
      const email = freshEmail();

      await auth('sign-up').send({ email, password: PASSWORD }).expect(202);
      // Unverified accounts cannot sign in, so they can never reach registration (AUTH-1).
      await auth('sign-in').send({ email, password: PASSWORD }).expect(401);
      await auth('verify-email').send({ tokenHash: provider.latestVerificationToken(email), type: 'signup' }).expect(200);
      const customer = await signIn(email);
      // Verification and sign-in alone create no membership anywhere.
      await chooser(customer).expect(200, []);

      await register(customer, organization.slug).expect(201, { organization, role: 'customer' });

      await http()
        .get(`/api/v1/portal/${organization.slug}/context`)
        .set('Cookie', customer.cookie)
        .expect(200, { organization, role: 'customer' });
      await chooser(customer).expect(200, [{ organization, role: 'customer', kind: 'customer' }]);
      // A Customer is not staff (PRD §3.2).
      await http().get(`/api/v1/app/${organization.slug}/context`).set('Cookie', customer.cookie).expect(403);
    });
  });

  describe('an existing account signs in, then registers (CUS-1)', () => {
    it('answers 201 the first time and 200 with the same body when repeated', async () => {
      const { organization } = await freshOrganization();
      const customer = await freshUser();
      await register(customer, organization.slug).expect(201, { organization, role: 'customer' });
      await register(customer, organization.slug).expect(200, { organization, role: 'customer' });
      await chooser(customer).expect(200, [{ organization, role: 'customer', kind: 'customer' }]);
    });

    it('signing up again with an existing email creates no membership: never from the email alone', async () => {
      const { organization } = await freshOrganization();
      const email = freshEmail();
      provider.seedVerifiedAccount(email, PASSWORD);
      await auth('sign-up').send({ email, password: 'some other password 123' }).expect(202);
      const existing = await signIn(email);
      await chooser(existing).expect(200, []);
      await http().get(`/api/v1/portal/${organization.slug}/context`).set('Cookie', existing.cookie).expect(404);
    });

    it('two concurrent registrations of one user: one 201 and one 200', async () => {
      const { organization } = await freshOrganization();
      const customer = await freshUser();
      const statuses = (await Promise.all([register(customer, organization.slug), register(customer, organization.slug)])).map(
        (response) => response.status,
      );
      expect(statuses.toSorted((a, b) => a - b)).toEqual([200, 201]);
      await chooser(customer).expect(200, [{ organization, role: 'customer', kind: 'customer' }]);
    });
  });

  describe('cross-org: the membership is for the portal’s organization only (CUS-1, INV-7)', () => {
    it('another organization’s portal and staff routes stay 404', async () => {
      const { organization: x } = await freshOrganization('Org X');
      const { organization: y } = await freshOrganization('Org Y');
      const customer = await freshUser();
      await register(customer, x.slug).expect(201);

      for (const path of [`/portal/${y.slug}/context`, `/app/${y.slug}/context`, `/portal/${ORG_B_SLUG}/context`]) {
        const response = await http().get(`/api/v1${path}`).set('Cookie', customer.cookie).expect(404);
        expect(response.body).toEqual(NOT_FOUND);
        expect(response.text).not.toContain('Org Y');
      }
      const ids = ((await chooser(customer)).body as { organization: { id: string } }[]).map((entry) => entry.organization.id);
      expect(ids).toEqual([x.id]);
    });
  });

  describe('one session, two portals (M2-6, CUS-2, INV-7)', () => {
    it('a customer of two organizations reaches each portal with the same cookies, and nothing else', async () => {
      const { organization: first } = await freshOrganization('Org One');
      const { organization: second } = await freshOrganization('Org Two');
      const { organization: other } = await freshOrganization('Org Three');
      const customer = await freshUser();
      await register(customer, first.slug).expect(201);
      await register(customer, second.slug).expect(201);

      // The same cookies and CSRF token work on both portals, in any order; each answers for its own
      // organization only, and the session is not tied to either.
      const contextOf = (organization: Organization) =>
        http().get(`/api/v1/portal/${organization.slug}/context`).set('Cookie', customer.cookie);
      for (const [organization, absent] of [
        [first, second],
        [second, first],
        [first, second],
      ] as const) {
        const response = await contextOf(organization).expect(200);
        expect(response.body).toEqual({
          organization: { id: organization.id, name: organization.name, slug: organization.slug },
          role: 'customer',
        });
        expect(response.text).not.toContain(absent.id);
        expect(response.text).not.toContain(absent.name);
      }

      // Customer in both: never staff in either; an unrelated organization stays 404.
      for (const organization of [first, second]) {
        await http().get(`/api/v1/app/${organization.slug}/context`).set('Cookie', customer.cookie).expect(403);
      }
      for (const path of [`/portal/${other.slug}/context`, `/app/${other.slug}/context`]) {
        const response = await http().get(`/api/v1${path}`).set('Cookie', customer.cookie).expect(404);
        expect(response.body).toEqual(NOT_FOUND);
        expect(response.text).not.toContain('Org Three');
      }

      const ids = ((await chooser(customer)).body as { organization: { id: string } }[]).map((entry) => entry.organization.id);
      expect(ids.toSorted((a, b) => a.localeCompare(b))).toEqual([first.id, second.id].toSorted((a, b) => a.localeCompare(b)));
    });
  });

  describe('members who cannot register', () => {
    it('an active staff member is 409, and stays Admin', async () => {
      const { organization, admin } = await freshOrganization();
      const response = await register(admin, organization.slug).expect(409);
      expect(response.body).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message: 'You are already a staff member of this organization',
      });
      await chooser(admin).expect(200, [{ organization, role: 'admin', kind: 'staff' }]);
    });

    it('a deactivated member is 403, and the membership is not reactivated (W in A, TEN-10)', async () => {
      const w = await freshUser(USER_W_AUTH_ID);
      const response = await register(w, ORG_A_SLUG).expect(403);
      expect(response.body).toEqual({ statusCode: 403, error: 'Forbidden', message: 'You cannot join this organization' });
      await http().get(`/api/v1/portal/${ORG_A_SLUG}/context`).set('Cookie', w.cookie).expect(404);
      const ids = ((await chooser(w)).body as { organization: { id: string } }[]).map((entry) => entry.organization.id);
      expect(ids).not.toContain(ORG_A);
    });
  });

  describe('slugs that name no organization are 404', () => {
    it.each([
      ['an unknown slug', () => freshSlug()],
      ['a malformed slug', () => 'Not_A_Slug'],
      ['a too-short slug', () => 'ab'],
      ['a reserved slug', () => 'support'],
    ])('%s is 404 with the generic body, and creates nothing', async (_case, slug) => {
      const customer = await freshUser();
      const response = await register(customer, slug()).expect(404);
      expect(response.body).toEqual(NOT_FOUND);
      await chooser(customer).expect(200, []);
    });
  });

  describe('authentication and CSRF', () => {
    it('without a session is 401', async () => {
      const { organization } = await freshOrganization();
      await http().post(`/api/v1/portal/${organization.slug}/registration`).set('Origin', WEB_ORIGIN).expect(401);
    });

    it.each([
      ['no CSRF token', (session: Session) => ({ cookie: session.cookie, origin: WEB_ORIGIN })],
      ['a wrong CSRF token', (session: Session) => ({ cookie: session.cookie, origin: WEB_ORIGIN, token: 'wrong' })],
      ['no Origin', (session: Session) => ({ cookie: session.cookie, token: session.csrfToken })],
      [
        'a foreign Origin',
        (session: Session) => ({ cookie: session.cookie, origin: 'http://evil.localhost:5173', token: session.csrfToken }),
      ],
    ])('with %s is 403 and creates nothing', async (_case, pick) => {
      const { organization } = await freshOrganization();
      const customer = await freshUser();
      const { cookie, origin, token } = pick(customer) as { cookie: string; origin?: string; token?: string };
      const call = http().post(`/api/v1/portal/${organization.slug}/registration`).set('Cookie', cookie);
      if (origin) call.set('Origin', origin);
      if (token) call.set('X-CSRF-Token', token);
      await call.expect(403);
      await chooser(customer).expect(200, []);
    });
  });
});
