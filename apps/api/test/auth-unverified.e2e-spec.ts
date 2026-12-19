// AUTH-1 over HTTP (M2-7; PRD AUTH-1, ARCHITECTURE §6.3): an account whose token does not prove a
// verified email can't create an organization or gain a membership.
//
// The real SupabaseAuthProvider verifies a real ES256 token signed in this test, against a local
// key set; its startup check gets a stubbed /settings answer and no other call to Supabase is
// allowed. The cookie resolver, CSRF guard, tenant guard and controllers are the production code.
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
  // `null` sends no Origin header at all.
  const createOrganization = (cookie: string, origin: string | null = WEB_ORIGIN) => {
    const call = http().post('/api/v1/organizations').set('Cookie', cookie);
    if (origin) call.set('Origin', origin);
    return call.send({ name: 'Nope Co', slug: 'nope-co-zz' });
  };
  const register = (cookie: string, origin: string | null = WEB_ORIGIN) => {
    const call = http().post(`/api/v1/portal/${ORG_SLUG}/registration`).set('Cookie', cookie);
    if (origin) call.set('Origin', origin);
    return call;
  };

  // The customer ticket routes (M3-3). Same shape as the helpers above.
  const ticketPost = (path: string, body: object, cookie: string, origin: string | null = WEB_ORIGIN) => {
    const call = http().post(path).set('Cookie', cookie);
    if (origin) call.set('Origin', origin);
    return call.send(body);
  };
  const createTicket = (cookie: string, origin: string | null = WEB_ORIGIN) =>
    ticketPost(`/api/v1/portal/${ORG_SLUG}/tickets`, { subject: 'Nope', body: 'Nope' }, cookie, origin);
  const replyToTicket = (cookie: string, origin: string | null = WEB_ORIGIN) =>
    ticketPost(`/api/v1/portal/${ORG_SLUG}/tickets/${TICKET_ID}/messages`, { body: 'Nope' }, cookie, origin);

  // The staff ticket commands (M3-5a): four POST routes, one with a body.
  const staffCommand = (name: 'claim' | 'assign' | 'unassign' | 'resolve', cookie: string, origin: string | null = WEB_ORIGIN) =>
    ticketPost(
      `/api/v1/app/${ORG_SLUG}/tickets/${TICKET_ID}/${name}`,
      name === 'assign' ? { assigneeId: '6f1c2a9e-5555-4000-8000-000000000006' } : {},
      cookie,
      origin,
    );
  const STAFF_COMMANDS = ['claim', 'assign', 'unassign', 'resolve'] as const;

  // The staff public reply and internal note routes (M3-5b): POST with a body.
  const staffMessage = (name: 'replies' | 'notes', cookie: string, origin: string | null = WEB_ORIGIN) =>
    ticketPost(`/api/v1/app/${ORG_SLUG}/tickets/${TICKET_ID}/${name}`, { body: 'Nope' }, cookie, origin);
  const STAFF_MESSAGES = ['replies', 'notes'] as const;

  describe.each([
    ['is_anonymous is true, even with user_metadata claiming a verified email', { is_anonymous: true, user_metadata: { email_verified: true } }],
    ['is_anonymous is missing', { is_anonymous: undefined }],
  ])('a signed token where %s', (_name, overrides) => {
    it('cannot create an organization: 401, and the database is never reached', async () => {
      await createOrganization(await withCookie(overrides)).expect(401);
      expect(databaseUses).toBe(0);
    });

    it('cannot register as a customer of an organization: 401, and the database is never reached', async () => {
      await register(await withCookie(overrides)).expect(401);
      expect(databaseUses).toBe(0);
    });

    it.each([
      ['GET /organizations (the chooser)', '/api/v1/organizations'],
      ['GET /auth/session', '/api/v1/auth/session'],
      ['GET a staff route', `/api/v1/app/${ORG_SLUG}/context`],
      ['GET a portal route', `/api/v1/portal/${ORG_SLUG}/context`],
      ['GET the ticket list', `/api/v1/portal/${ORG_SLUG}/tickets`],
      ['GET a ticket', `/api/v1/portal/${ORG_SLUG}/tickets/${TICKET_ID}`],
      ['GET the staff ticket list', `/api/v1/app/${ORG_SLUG}/tickets?queue=all`],
      ['GET a staff ticket', `/api/v1/app/${ORG_SLUG}/tickets/${TICKET_ID}`],
      ['GET the assignees list', `/api/v1/app/${ORG_SLUG}/assignees`],
    ])('%s is 401', async (_route, path) => {
      await http().get(path).set('Cookie', await withCookie(overrides)).expect(401);
      expect(databaseUses).toBe(0);
    });

    it('cannot create a ticket or reply to one: 401, and the database is never reached', async () => {
      await createTicket(await withCookie(overrides)).expect(401);
      await replyToTicket(await withCookie(overrides)).expect(401);
      expect(databaseUses).toBe(0);
    });

    it.each(STAFF_COMMANDS)('cannot %s a ticket as staff: 401, and the database is never reached', async (name) => {
      await staffCommand(name, await withCookie(overrides)).expect(401);
      expect(databaseUses).toBe(0);
    });

    it.each(STAFF_COMMANDS)('a wrong or missing Origin on the staff %s route is still 403, decided before the token is looked at', async (name) => {
      const cookie = await withCookie(overrides);
      for (const origin of ['http://evil.localhost:5173', null]) {
        await staffCommand(name, cookie, origin).expect(403);
      }
      expect(databaseUses).toBe(0);
    });

    it.each(STAFF_MESSAGES)('cannot post to the staff %s route: 401, and the database is never reached', async (name) => {
      await staffMessage(name, await withCookie(overrides)).expect(401);
      expect(databaseUses).toBe(0);
    });

    it.each(STAFF_MESSAGES)('a wrong or missing Origin on the staff %s route is still 403, decided before the token is looked at', async (name) => {
      const cookie = await withCookie(overrides);
      for (const origin of ['http://evil.localhost:5173', null]) {
        await staffMessage(name, cookie, origin).expect(403);
      }
      expect(databaseUses).toBe(0);
    });

    it('a wrong or missing Origin on a ticket route is still 403, decided before the token is looked at', async () => {
      const cookie = await withCookie(overrides);
      for (const origin of ['http://evil.localhost:5173', null]) {
        await createTicket(cookie, origin).expect(403);
        await replyToTicket(cookie, origin).expect(403);
      }
      expect(databaseUses).toBe(0);
    });

    it('a wrong or missing Origin is still 403, decided before the token is looked at', async () => {
      const cookie = await withCookie(overrides);
      await createOrganization(cookie, 'http://evil.localhost:5173').expect(403);
      await createOrganization(cookie, null).expect(403);
      await register(cookie, null).expect(403);
      await register(cookie, 'http://evil.localhost:5173').expect(403);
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
    it('GET /auth/session looks the user up, finds none, and is 401', async () => {
      await http().get('/api/v1/auth/session').set('Cookie', await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it('POST /organizations looks the user up before anything else, finds none, and is 401', async () => {
      await createOrganization(await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it('POST portal registration looks the user up, finds none, and is 401', async () => {
      await register(await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it('POST /tickets and a reply look the user up, find none, and are 401', async () => {
      await createTicket(await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
      databaseUses = 0;
      await replyToTicket(await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it('GET the staff ticket list and detail look the user up, find none, and are 401', async () => {
      await http().get(`/api/v1/app/${ORG_SLUG}/tickets?queue=all`).set('Cookie', await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
      databaseUses = 0;
      await http().get(`/api/v1/app/${ORG_SLUG}/tickets/${TICKET_ID}`).set('Cookie', await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it('GET the assignees list looks the user up, finds none, and is 401', async () => {
      await http().get(`/api/v1/app/${ORG_SLUG}/assignees`).set('Cookie', await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it.each(STAFF_MESSAGES)('the staff %s route looks the user up, finds none, and is 401', async (name) => {
      await staffMessage(name, await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it.each(STAFF_COMMANDS)('the staff %s route looks the user up, finds none, and is 401', async (name) => {
      await staffCommand(name, await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });

    it('GET the ticket list looks the user up, finds none, and is 401', async () => {
      await http().get(`/api/v1/portal/${ORG_SLUG}/tickets`).set('Cookie', await withCookie({})).expect(401);
      expect(databaseUses).toBeGreaterThanOrEqual(1);
    });
  });
});
