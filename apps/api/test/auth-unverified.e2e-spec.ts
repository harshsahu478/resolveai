// AUTH-1 over HTTP (M2-7; PRD AUTH-1, ARCHITECTURE §6.3): an account whose token does not prove a
// verified email can't create an organization or gain a membership.
//
// The real SupabaseAuthProvider verifies a real ES256 token signed in this test, against a local
// key set; its startup check gets a stubbed /settings answer and no other call to Supabase is
// allowed. The cookie resolver, CSRF guard, tenant guard and controllers are the production code.
// Every route that needs a signed-in user comes from ROUTE_MANIFEST (M3-6), so a new route is
// covered here the moment it has a manifest row; route-coverage.spec.ts fails until it has one.
// The database is a stand-in that never connects and counts how often a query starts: an
// unverified token must never reach it (0), so no user or membership can be created; a verified
// token must (at least 1), which shows the 401s below come from the verification check.
//
// No token or cookie value is ever asserted on or printed.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Database } from '@resolveai/database';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from './../src/app-setup.js';
import { AppModule } from './../src/app.module.js';
import { AUTH_CONFIG } from './../src/auth/auth-config.js';
import { AUTH_PROVIDER } from './../src/auth/auth-provider.js';
import { SupabaseAuthProvider } from './../src/auth/supabase/supabase-auth-provider.js';
import { DATABASE } from './../src/database/database.constants.js';
import { IDENTITY_ROUTES, type RouteEntry, routeId } from './../src/testing/route-manifest.js';

const WEB_ORIGIN = 'http://localhost:5173';
const SUPABASE_URL = 'http://127.0.0.1:54321';
const ISSUER = `${SUPABASE_URL}/auth/v1`;
const SETTINGS_URL = `${ISSUER}/settings`;
const AUTH_USER_ID = '6f1c2a9e-3333-4000-8000-000000000003';
const SESSION_ID = '6f1c2a9e-4444-4000-8000-000000000004';
const ORG_SLUG = 'some-org-zz';
const TICKET_ID = '6f1c2a9e-5555-4000-8000-000000000005';

describe('an account whose token is not verified (AUTH-1, e2e)', () => {
  let app: INestApplication<App>;
  let signingKey: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
  let databaseUses = 0;
  const supabaseCalls: string[] = [];

  // A query chain that finds no user: enough for findUserByAuthIdentity.
  const noRows = { from: () => noRows, where: () => noRows, limit: async () => [] as never[] };
  const database: Database = {
    db: {
      select: () => {
        databaseUses += 1;
        return noRows;
      },
    } as unknown as Database['db'],
    ping: async () => {},
    close: async () => {},
  };

  /** The startup check's /settings answer; any other URL is recorded and fails the traffic check. */
  const stubFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    supabaseCalls.push(url);
    return url === SETTINGS_URL
      ? new Response(JSON.stringify({ mailer_autoconfirm: false }), { status: 200 })
      : new Response(null, { status: 500 });
  };

  beforeAll(async () => {
    const pair = await generateKeyPair('ES256');
    signingKey = pair.privateKey;
    const keySet = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'e2e-kid', alg: 'ES256', use: 'sig' }] });
    const adapter = new SupabaseAuthProvider(
      { url: SUPABASE_URL, publishableKey: 'sb_publishable_e2e-placeholder-0123456789' },
      { fetch: stubFetch, keySet },
    );
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AUTH_PROVIDER)
      .useValue(adapter)
      .overrideProvider(AUTH_CONFIG)
      .useValue({ webOrigin: WEB_ORIGIN, csrfSecret: Buffer.alloc(32, 5) })
      .compile();
    app = moduleFixture.createNestApplication({ logger: false });
    configureApp(app);
    await app.init(); // runs the adapter's startup check against the stub
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    databaseUses = 0;
    supabaseCalls.length = 0;
  });

  afterEach(() => {
    // Nothing a request does may reach Supabase: tokens are verified locally.
    expect(supabaseCalls).toEqual([]);
  });

  /** A genuine, correctly signed access token with the given claim overrides. */
  function signedToken(overrides: Record<string, unknown>): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      sub: AUTH_USER_ID,
      session_id: SESSION_ID,
      email: 'person@example.test',
      role: 'authenticated',
      is_anonymous: false,
      ...overrides,
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'e2e-kid', typ: 'JWT' })
      .setIssuedAt(now)
      .setIssuer(ISSUER)
      .setAudience('authenticated')
      .setExpirationTime(now + 3600)
      .sign(signingKey);
  }

  const withCookie = async (overrides: Record<string, unknown>) => `__Host-ra_access=${await signedToken(overrides)}`;
  const http = () => request(app.getHttpServer());

  /** Sends a manifest route: placeholders filled with fixed IDs, the manifest's body, `null` origin sends none. */
  const call = (entry: RouteEntry, cookie: string, origin: string | null = WEB_ORIGIN) => {
    const url = entry.path.replace(':orgSlug', ORG_SLUG).replace(':ticketId', TICKET_ID);
    if (entry.method === 'GET') return http().get(url).query(entry.query ?? {}).set('Cookie', cookie);
    const req = http().post(url).set('Cookie', cookie);
    if (origin) req.set('Origin', origin);
    return entry.body ? req.send(entry.body) : req;
  };

  const identityRoutes = IDENTITY_ROUTES.map((entry) => [routeId(entry), entry] as const);
  const stateChanging = identityRoutes.filter(([, entry]) => entry.method === 'POST');

  describe.each([
    ['is_anonymous is true, even with user_metadata claiming a verified email', { is_anonymous: true, user_metadata: { email_verified: true } }],
    ['is_anonymous is missing', { is_anonymous: undefined }],
  ])('a signed token where %s', (_name, overrides) => {
    it.each(identityRoutes)('%s is 401, and the database is never reached', async (_id, entry) => {
      await call(entry, await withCookie(overrides)).expect(401);
      expect(databaseUses).toBe(0);
    });

    it.each(stateChanging)('%s: a wrong or missing Origin is still 403, decided before the token is looked at', async (_id, entry) => {
      const cookie = await withCookie(overrides);
      for (const origin of ['http://evil.localhost:5173', null]) {
        await call(entry, cookie, origin).expect(403);
      }
      expect(databaseUses).toBe(0);
    });

    it('sign-out treats it as no session: 204 with the cookies cleared', async () => {
      const response = await http()
        .post('/api/v1/auth/sign-out')
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', await withCookie(overrides))
        .expect(204);
      const cleared = (response.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
      expect(cleared.filter((line) => /^__Host-ra_(access|refresh)=;/.test(line))).toHaveLength(2);
      expect(databaseUses).toBe(0);
    });
  });

  describe('control: a verified token does reach the database (so the 401s above come from the verification)', () => {
    it.each(identityRoutes)('%s looks the user up, finds none, and is 401', async (_id, entry) => {
      await call(entry, await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });
  });
});
