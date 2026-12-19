// The auth endpoints against a real database (M2-2; ARCHITECTURE §6.3; PRD AUTH-1, NFR-SEC-3).
// The InMemoryAuthProvider stands in for Supabase Auth (overrideProvider only); everything else,
// including the cookie resolver, the CSRF guard and the users table, is the production code.
//
// Rows: the fake derives each auth user ID from the email, so the fixed emails below map to the
// same `users` rows on every run (created once, kept: resolveai_app has no DELETE).
//
// DATABASE_URL (as resolveai_app) comes from the environment or apps/api/.env. Locally the suite
// skips without it; in CI (CI=true) a missing URL fails instead.
import { createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { inspect } from 'node:util';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createDatabase, type Database, findUserByAuthIdentity } from '@resolveai/database';
import { ensureTenancyFixtures, ORG_A, ORG_A_SLUG } from '@resolveai/database/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from '../app-setup.js';
import { AppModule } from '../app.module.js';
import { loadEnvFileIfPresent } from '../config.js';
import { DATABASE } from '../database/database.constants.js';
import { AUTH_CONFIG, type AuthConfig } from './auth-config.js';
import { AUTH_PROVIDER } from './auth-provider.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './session-cookies.js';
import { fakeAuthUserId, InMemoryAuthProvider } from './testing/in-memory-auth-provider.js';

loadEnvFileIfPresent(resolve(import.meta.dirname, '../../.env'));
const databaseUrl = process.env.DATABASE_URL;
const inCi = process.env.CI === 'true';

const WEB_ORIGIN = 'http://localhost:5173';
const CSRF_SECRET = Buffer.from('5a'.repeat(32), 'hex');
const authConfig: AuthConfig = { webOrigin: WEB_ORIGIN, csrfSecret: CSRF_SECRET };

const PASSWORD = 'correct horse battery staple';
const FLOW_EMAIL = 'm2-2-flow@example.test';
const OTHER_EMAIL = 'm2-2-other@example.test';
const USER_U_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d1'; // fixture U: admin in A
const USER_V_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d2'; // fixture V: agent in B only

/** Every log line the app writes, from Nest's logger and from console. */
class CapturingLogger implements LoggerService {
  readonly lines: string[] = [];
  private push(message: unknown, rest: unknown[]) {
    this.lines.push([message, ...rest].map((part) => (typeof part === 'string' ? part : inspect(part))).join(' '));
  }
  log(message: unknown, ...rest: unknown[]) { this.push(message, rest); }
  error(message: unknown, ...rest: unknown[]) { this.push(message, rest); }
  warn(message: unknown, ...rest: unknown[]) { this.push(message, rest); }
  debug(message: unknown, ...rest: unknown[]) { this.push(message, rest); }
  verbose(message: unknown, ...rest: unknown[]) { this.push(message, rest); }
  fatal(message: unknown, ...rest: unknown[]) { this.push(message, rest); }
}

interface SetCookie {
  readonly value: string;
  readonly attributes: string;
}

function setCookies(response: request.Response): Map<string, SetCookie> {
  const raw = response.headers['set-cookie'] as unknown as string[] | undefined;
  const cookies = new Map<string, SetCookie>();
  for (const line of raw ?? []) {
    const [pair, ...attributes] = line.split(';');
    const separator = pair!.indexOf('=');
    cookies.set(pair!.slice(0, separator), { value: pair!.slice(separator + 1), attributes: attributes.join(';') });
  }
  return cookies;
}

const csrfFor = (sessionId: string) => createHmac('sha256', CSRF_SECRET).update(`csrf:v1:${sessionId}`).digest('base64url');

describe.skipIf(!databaseUrl && !inCi)('auth endpoints (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  // A controllable clock: starts at the real time and moves only when a test advances it.
  let clockOffsetMs = 0;
  const provider = new InMemoryAuthProvider({ now: () => new Date(Date.now() + clockOffsetMs) });
  const logger = new CapturingLogger();
  // Every secret value seen in a test, checked against the logs at the end.
  const secrets = new Set<string>([PASSWORD]);

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 2 });
    await ensureTenancyFixtures(database);
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
        logger.log(`console.${method}`, ...parts);
      });
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AUTH_PROVIDER)
      .useValue(provider)
      .overrideProvider(AUTH_CONFIG)
      .useValue(authConfig)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (app) await app.close();
    else await database?.close();
  });

  const http = () => request(app!.getHttpServer());
  const post = (path: string) => http().post(`/api/v1/auth/${path}`).set('Origin', WEB_ORIGIN);

  /** Signs up (if new), verifies and signs in through the API; returns the session's cookies and CSRF token. */
  async function signInThroughApi(email: string, password = PASSWORD) {
    const response = await post('sign-in').send({ email, password }).expect(200);
    const cookies = setCookies(response);
    const access = cookies.get(ACCESS_COOKIE)!.value;
    const refresh = cookies.get(REFRESH_COOKIE)!.value;
    secrets.add(access).add(refresh).add(response.body.csrfToken);
    return {
      body: response.body as { user: { id: string }; csrfToken: string },
      access,
      refresh,
      cookie: `${ACCESS_COOKIE}=${access}; ${REFRESH_COOKIE}=${refresh}`,
    };
  }

  async function verifiedAccount(email: string) {
    await post('sign-up').send({ email, password: PASSWORD }).expect(202);
    const tokenHash = provider.latestVerificationToken(email);
    if (tokenHash) {
      secrets.add(tokenHash);
      await post('verify-email').send({ tokenHash, type: 'signup' });
    }
  }

  describe('the full flow: sign-up → verify → sign-in → session → refresh → sign-out', () => {
    it('works end to end, with tokens only in HttpOnly __Host- cookies', async () => {
      // Sign-up: 202, no cookies.
      const signUp = await post('sign-up').send({ email: FLOW_EMAIL, password: PASSWORD }).expect(202);
      expect(signUp.body).toEqual({ status: 'verification_sent' });
      expect(signUp.headers['set-cookie']).toBeUndefined();

      // Verify: 200 {status: 'verified'}, still no cookies (no session from a verification link),
      // and the ResolveAI user now exists.
      const tokenHash = provider.latestVerificationToken(FLOW_EMAIL)!;
      secrets.add(tokenHash);
      const verify = await post('verify-email').send({ tokenHash, type: 'signup' }).expect(200);
      expect(verify.body).toEqual({ status: 'verified' });
      expect(verify.headers['set-cookie']).toBeUndefined();
      const user = await findUserByAuthIdentity(database!, fakeAuthUserId(FLOW_EMAIL));
      expect(user).toBeDefined();

      // Sign-in: both cookies, with the required attributes; the body carries no token.
      const signIn = await post('sign-in').send({ email: FLOW_EMAIL, password: PASSWORD }).expect(200);
      const cookies = setCookies(signIn);
      for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
        const attributes = cookies.get(name)!.attributes;
        expect(attributes).toMatch(/HttpOnly/);
        expect(attributes).toMatch(/Secure/);
        expect(attributes).toMatch(/SameSite=Lax/);
        expect(attributes).toMatch(/Path=\//);
        expect(attributes).not.toMatch(/Domain=/i);
      }
      const access = cookies.get(ACCESS_COOKIE)!.value;
      const refresh = cookies.get(REFRESH_COOKIE)!.value;
      secrets.add(access).add(refresh);
      const sessionId = (await provider.verifyAccessToken(access))!.sessionId;
      expect(signIn.body).toEqual({ user: { id: user!.id }, csrfToken: csrfFor(sessionId) });
      expect(signIn.text).not.toContain(access);
      expect(signIn.text).not.toContain(refresh);
      secrets.add(signIn.body.csrfToken);

      // Session: the same user and CSRF token.
      const cookie = `${ACCESS_COOKIE}=${access}; ${REFRESH_COOKIE}=${refresh}`;
      await http().get('/api/v1/auth/session').set('Cookie', cookie).expect(200, signIn.body);

      // Refresh: new tokens, same session, so the same CSRF token.
      const refreshed = await post('refresh').set('Cookie', cookie).expect(200, { csrfToken: csrfFor(sessionId) });
      const newCookies = setCookies(refreshed);
      const newAccess = newCookies.get(ACCESS_COOKIE)!.value;
      const newRefresh = newCookies.get(REFRESH_COOKIE)!.value;
      secrets.add(newAccess).add(newRefresh);
      expect(newAccess).not.toBe(access);
      expect(newRefresh).not.toBe(refresh);

      // Sign-out with the CSRF token: 204, both cookies cleared.
      const newCookie = `${ACCESS_COOKIE}=${newAccess}; ${REFRESH_COOKIE}=${newRefresh}`;
      const signOut = await post('sign-out').set('Cookie', newCookie).set('X-CSRF-Token', csrfFor(sessionId)).expect(204);
      const cleared = setCookies(signOut);
      for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
        expect(cleared.get(name)?.value).toBe('');
        expect(cleared.get(name)?.attributes).toMatch(/Expires=Thu, 01 Jan 1970/);
      }

      // The session is over: its refresh token no longer works, and the cookies are cleared again.
      const afterSignOut = await post('refresh').set('Cookie', newCookie).expect(401);
      expect(setCookies(afterSignOut).get(REFRESH_COOKIE)?.value).toBe('');
    });
  });

  describe('verification (AUTH-1)', () => {
    it('a verification link works once; a reused or unknown one is the same 422', async () => {
      const email = 'm2-2-verify-twice@example.test';
      await post('sign-up').send({ email, password: PASSWORD }).expect(202);
      const tokenHash = provider.latestVerificationToken(email)!;
      secrets.add(tokenHash);
      await post('verify-email').send({ tokenHash, type: 'signup' }).expect(200);
      const reused = await post('verify-email').send({ tokenHash, type: 'signup' }).expect(422);
      const unknown = await post('verify-email').send({ tokenHash: 'no-such-token', type: 'signup' }).expect(422);
      expect(reused.body).toEqual({
        statusCode: 422,
        error: 'Unprocessable Entity',
        message: 'The verification link is invalid or has expired',
      });
      expect(unknown.body).toEqual(reused.body);
    });

    it('an unverified account cannot sign in and gets no users row', async () => {
      const email = 'm2-2-unverified@example.test';
      await post('sign-up').send({ email, password: PASSWORD }).expect(202);
      await post('sign-in').send({ email, password: PASSWORD }).expect(401);
      expect(await findUserByAuthIdentity(database!, fakeAuthUserId(email))).toBeUndefined();
    });
  });

  describe('no account enumeration (cheap parts of AUTH-6)', () => {
    it('sign-up for an existing email answers exactly like a new one, and sends no second email', async () => {
      await verifiedAccount(OTHER_EMAIL);
      const before = provider.verificationEmailCount(OTHER_EMAIL);
      const again = await post('sign-up').send({ email: OTHER_EMAIL, password: 'another password' }).expect(202);
      expect(again.body).toEqual({ status: 'verification_sent' });
      expect(provider.verificationEmailCount(OTHER_EMAIL)).toBe(before);
    });

    it('wrong password, unknown email and unverified account give the same 401', async () => {
      await verifiedAccount(OTHER_EMAIL);
      await post('sign-up').send({ email: 'm2-2-unverified@example.test', password: PASSWORD }).expect(202);
      const bodies = await Promise.all([
        post('sign-in').send({ email: OTHER_EMAIL, password: 'wrong password' }).expect(401),
        post('sign-in').send({ email: 'm2-2-nobody@example.test', password: PASSWORD }).expect(401),
        post('sign-in').send({ email: 'm2-2-unverified@example.test', password: PASSWORD }).expect(401),
      ]);
      for (const response of bodies) {
        expect(response.body).toEqual({ statusCode: 401, error: 'Unauthorized', message: 'Invalid email or password' });
        expect(response.headers['set-cookie']).toBeUndefined();
      }
    });
  });

  describe('GET session', () => {
    it.each([
      ['no cookie', undefined],
      ['a garbage token', `${ACCESS_COOKIE}=garbage`],
      ['a refresh token in the access cookie', `${ACCESS_COOKIE}=fake-rt.x`],
      ['a cookie without the __Host- prefix', 'ra_access=whatever'],
    ])('is 401 with %s', async (_case, cookie) => {
      const call = http().get('/api/v1/auth/session');
      if (cookie) call.set('Cookie', cookie);
      await call.expect(401, { statusCode: 401, message: 'Unauthorized' });
    });
  });

  describe('CSRF (NFR-SEC-3): Origin check and synchronizer token', () => {
    it.each([
      ['no Origin', undefined],
      ['a sibling subdomain', 'http://evil.localhost:5173'],
      ['another port', 'http://localhost:5174'],
      ['https instead of http', 'https://localhost:5173'],
      ['the opaque "null" origin', 'null'],
    ])('sign-in with %s is 403', async (_case, origin) => {
      await verifiedAccount(OTHER_EMAIL);
      const call = http().post('/api/v1/auth/sign-in');
      if (origin) call.set('Origin', origin);
      const response = await call.send({ email: OTHER_EMAIL, password: PASSWORD }).expect(403);
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    describe('sign-out with a session requires Origin and the CSRF token', () => {
      it.each([
        ['no CSRF token', (_own: string, _other: string) => undefined, WEB_ORIGIN],
        ['a wrong CSRF token', () => 'wrong-token', WEB_ORIGIN],
        ["another session's CSRF token", (_own: string, other: string) => other, WEB_ORIGIN],
        ['the right token but no Origin', (own: string) => own, undefined],
        ['the right token but a foreign Origin', (own: string) => own, 'http://evil.localhost:5173'],
      ])('is 403 with %s, and the session keeps working', async (_case, pickToken, origin) => {
        await verifiedAccount(OTHER_EMAIL);
        const own = await signInThroughApi(OTHER_EMAIL);
        const other = await signInThroughApi(OTHER_EMAIL);
        const call = http().post('/api/v1/auth/sign-out').set('Cookie', own.cookie);
        if (origin) call.set('Origin', origin);
        const token = pickToken(own.body.csrfToken, other.body.csrfToken);
        if (token) call.set('X-CSRF-Token', token);
        const response = await call.expect(403);
        expect(response.headers['set-cookie']).toBeUndefined();
        await http().get('/api/v1/auth/session').set('Cookie', own.cookie).expect(200);
      });
    });

    it('sign-out with no session is 204 and clears the cookies', async () => {
      const response = await post('sign-out').expect(204);
      expect(setCookies(response).get(ACCESS_COOKIE)?.value).toBe('');
    });

    it('sign-out with an invalid session cookie is treated as no session: 204', async () => {
      await post('sign-out').set('Cookie', `${ACCESS_COOKIE}=garbage`).expect(204);
    });

    describe('sign-out with an expired access token (the refresh token must stop working too)', () => {
      const expectCleared = (response: request.Response) => {
        for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
          expect(setCookies(response).get(name)?.value).toBe('');
        }
      };
      afterEach(() => {
        clockOffsetMs = 0;
      });

      it('redeems the refresh token and ends that session: 204, cookies cleared, no token works afterwards', async () => {
        await verifiedAccount(OTHER_EMAIL);
        const session = await signInThroughApi(OTHER_EMAIL);
        clockOffsetMs = 2 * 60 * 60 * 1000; // past the access token's lifetime
        await http().get('/api/v1/auth/session').set('Cookie', session.cookie).expect(401);

        // No CSRF token is needed: without a valid access token there is no session to bind one to.
        expectCleared(await post('sign-out').set('Cookie', session.cookie).expect(204));

        // The refresh token is spent, and so is the session the redeem created.
        expectCleared(await post('refresh').set('Cookie', session.cookie).expect(401));
        const other = await signInThroughApi(OTHER_EMAIL);
        await http().get('/api/v1/auth/session').set('Cookie', other.cookie).expect(200); // other sessions are unaffected
      });

      it('also works with only the refresh cookie present', async () => {
        await verifiedAccount(OTHER_EMAIL);
        const session = await signInThroughApi(OTHER_EMAIL);
        const cookie = `${REFRESH_COOKIE}=${session.refresh}`;
        expectCleared(await post('sign-out').set('Cookie', cookie).expect(204));
        await post('refresh').set('Cookie', cookie).expect(401);
      });

      it('with both tokens failing it is still 204 and the cookies are cleared', async () => {
        const cookie = `${ACCESS_COOKIE}=expired-or-garbage; ${REFRESH_COOKIE}=unknown-refresh-token`;
        expectCleared(await post('sign-out').set('Cookie', cookie).expect(204));
      });

      it('an already-used refresh token is 204 too', async () => {
        await verifiedAccount(OTHER_EMAIL);
        const session = await signInThroughApi(OTHER_EMAIL);
        await post('refresh').set('Cookie', session.cookie).expect(200); // spends this refresh token
        expectCleared(await post('sign-out').set('Cookie', `${REFRESH_COOKIE}=${session.refresh}`).expect(204));
      });

      it('still needs the Origin: 403 without it, and nothing is ended', async () => {
        await verifiedAccount(OTHER_EMAIL);
        const session = await signInThroughApi(OTHER_EMAIL);
        await http().post('/api/v1/auth/sign-out').set('Cookie', `${REFRESH_COOKIE}=${session.refresh}`).expect(403);
        await post('refresh').set('Cookie', session.cookie).expect(200);
      });
    });

    it('sign-out with no session still needs the Origin: 403 without it', async () => {
      await http().post('/api/v1/auth/sign-out').expect(403);
    });
  });

  describe('no CORS', () => {
    const corsHeaders = (response: request.Response) =>
      Object.keys(response.headers).filter((name) => name.startsWith('access-control-allow-'));

    it('GET session from a foreign origin carries no Access-Control-Allow-* headers', async () => {
      await verifiedAccount(OTHER_EMAIL);
      const { cookie } = await signInThroughApi(OTHER_EMAIL);
      const response = await http().get('/api/v1/auth/session').set('Origin', 'https://evil.example').set('Cookie', cookie);
      expect(response.status).toBe(200);
      expect(corsHeaders(response)).toEqual([]);
    });

    it('a CORS preflight gets no Access-Control-Allow-* headers', async () => {
      const response = await http()
        .options('/api/v1/auth/session')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'x-csrf-token');
      expect(corsHeaders(response)).toEqual([]);
    });

    it.each(['sign-up', 'sign-in', 'verify-email', 'refresh', 'sign-out'])('POST %s carries none either', async (path) => {
      const response = await post(path).send({});
      expect(corsHeaders(response)).toEqual([]);
    });
  });

  describe('validation errors never echo secrets', () => {
    it.each([
      ['too short', 'Tiny-7!'],
      ['over 72 bytes', `Long-secret-${'q'.repeat(70)}`],
    ])('a 422 for a password that is %s does not contain it', async (_case, password) => {
      secrets.add(password);
      const response = await post('sign-up').send({ email: 'm2-2-echo@example.test', password }).expect(422);
      expect(response.body.message).toEqual([expect.stringMatching(/^password: /)]);
      expect(response.text).not.toContain(password);
    });

    it('a 422 for an unknown key names the key, not its value', async () => {
      const response = await post('sign-in')
        .send({ email: OTHER_EMAIL, password: PASSWORD, apiKey: 'value-that-must-not-echo' })
        .expect(422);
      expect(response.text).not.toContain('value-that-must-not-echo');
      expect(response.text).not.toContain(PASSWORD);
    });
  });

  describe('a cookie session reaches the organization routes (M2-1 guard, real resolver)', () => {
    it('U (admin in A) gets A; V (not in A) gets 404', async () => {
      provider.seedVerifiedAccount('m2-2-fixture-u@example.test', PASSWORD, USER_U_AUTH_ID);
      provider.seedVerifiedAccount('m2-2-fixture-v@example.test', PASSWORD, USER_V_AUTH_ID);
      const u = await signInThroughApi('m2-2-fixture-u@example.test');
      const v = await signInThroughApi('m2-2-fixture-v@example.test');

      const allowed = await http().get(`/api/v1/app/${ORG_A_SLUG}/context`).set('Cookie', u.cookie).expect(200);
      expect(allowed.body.organization.id).toBe(ORG_A);
      expect(allowed.body.role).toBe('admin');
      await http().get(`/api/v1/app/${ORG_A_SLUG}/context`).set('Cookie', v.cookie).expect(404);
    });
  });

  // Last on purpose: checks every log line written by all the tests above.
  it('no log line contains a password, token, verification token, CSRF token or cookie value', () => {
    expect(secrets.size).toBeGreaterThan(5);
    const leaks = logger.lines.filter((line) => [...secrets].some((secret) => line.includes(secret)));
    expect(leaks).toEqual([]);
    expect(logger.lines.filter((line) => line.includes(ACCESS_COOKIE) || line.includes(REFRESH_COOKIE))).toEqual([]);
  });
});
