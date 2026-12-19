// Unit tests for the Supabase adapter (M2-5). No network and no Supabase stack: `fetch` is stubbed
// and tokens are signed here with a generated ES256 key, so these run in CI. The real-stack
// contract run is in supabase-auth-provider.integration.spec.ts (local only).
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { AuthUnavailableError } from '../auth-provider.js';
import { AuthProviderError, SupabaseAuthProvider, SupabaseStartupError } from './supabase-auth-provider.js';

const BASE_URL = 'http://127.0.0.1:54321';
const ISSUER = `${BASE_URL}/auth/v1`;
const PUBLISHABLE_KEY = 'sb_publishable_unit-test-key-0123456789';
const AUTH_USER_ID = '6f1c2a9e-1111-4000-8000-000000000001';
const SESSION_ID = '6f1c2a9e-2222-4000-8000-000000000002';
const EMAIL = 'person@example.test';

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
type Reply = { status: number; body?: unknown } | Error;
type Handler = (url: string, init: RequestInit) => Reply | Promise<Reply>;

const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

function reply(handler: Handler) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const outcome = await handler(urlOf(input), init ?? {});
    if (outcome instanceof Error) throw outcome;
    const body = outcome.status === 204 || outcome.body === undefined ? null : JSON.stringify(outcome.body);
    return new Response(body, { status: outcome.status });
  });
}

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('SupabaseAuthProvider', () => {
  let signingKey: SigningKey;
  let otherKey: SigningKey;
  let keySet: JWTVerifyGetKey;

  beforeAll(async () => {
    const pair = await generateKeyPair('ES256');
    signingKey = pair.privateKey;
    otherKey = (await generateKeyPair('ES256')).privateKey;
    keySet = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test-kid', alg: 'ES256', use: 'sig' }] });
  });

  interface SignOptions {
    key?: SigningKey | Uint8Array;
    alg?: string;
    kid?: string;
    issuer?: string;
    audience?: string;
    iat?: number;
    exp?: number;
  }

  /** A token as the stack would issue it; `undefined` values in `claims` drop that claim. */
  function sign(claims: Record<string, unknown> = {}, options: SignOptions = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      sub: AUTH_USER_ID,
      session_id: SESSION_ID,
      email: EMAIL,
      role: 'authenticated',
      is_anonymous: false,
      aal: 'aal1',
      user_metadata: {},
      ...claims,
    })
      .setProtectedHeader({ alg: options.alg ?? 'ES256', kid: options.kid ?? 'test-kid', typ: 'JWT' })
      .setIssuedAt(options.iat ?? now)
      .setIssuer(options.issuer ?? ISSUER)
      .setAudience(options.audience ?? 'authenticated')
      .setExpirationTime(options.exp ?? now + 3600)
      .sign(options.key ?? signingKey);
  }

  function makeProvider(handler: Handler = () => ({ status: 204 }), keys?: JWTVerifyGetKey) {
    const fetchStub = reply(handler);
    const sleep = vi.fn(async (_milliseconds: number) => {});
    const provider = new SupabaseAuthProvider(
      { url: BASE_URL, publishableKey: PUBLISHABLE_KEY },
      { fetch: fetchStub, sleep, keySet: keys ?? keySet },
    );
    const calls = () =>
      fetchStub.mock.calls.map(([url, init]) => ({
        url: urlOf(url),
        method: init?.method,
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      }));
    return { provider, fetchStub, sleep, calls };
  }

  describe('verifyAccessToken (ARCHITECTURE §6.3)', () => {
    it('a valid ES256 token gives the claims, with emailVerified from is_anonymous = false', async () => {
      const { provider } = makeProvider();
      expect(await provider.verifyAccessToken(await sign())).toEqual({
        authUserId: AUTH_USER_ID,
        sessionId: SESSION_ID,
        email: EMAIL,
        emailVerified: true,
      });
    });

    it.each([
      ['is_anonymous = true', { is_anonymous: true }],
      ['is_anonymous missing', { is_anonymous: undefined }],
    ])('%s is not a verified account', async (_case, claims) => {
      const { provider } = makeProvider();
      expect(await provider.verifyAccessToken(await sign(claims))).toMatchObject({ emailVerified: false });
    });

    it('user_metadata claiming verification changes nothing: an anonymous account stays unverified', async () => {
      const { provider } = makeProvider();
      const token = await sign({ is_anonymous: true, user_metadata: { email_verified: true }, email_verified: true });
      expect(await provider.verifyAccessToken(token)).toMatchObject({ emailVerified: false });
    });

    it('user_metadata denying verification changes nothing either: a confirmed account stays verified', async () => {
      const { provider } = makeProvider();
      const token = await sign({ is_anonymous: false, user_metadata: { email_verified: false } });
      expect(await provider.verifyAccessToken(token)).toMatchObject({ emailVerified: true });
    });

    const unsignedToken = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
      sub: AUTH_USER_ID,
      session_id: SESSION_ID,
      email: EMAIL,
      role: 'authenticated',
      is_anonymous: false,
      iss: ISSUER,
      aud: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.`;

    it.each<[string, () => Promise<string>]>([
      ['an empty string', async () => ''],
      ['garbage', async () => 'not.a.jwt'],
      ['an unsigned alg=none token', async () => unsignedToken],
      [
        'an HS256 token',
        () => sign({}, { alg: 'HS256', key: new TextEncoder().encode('0123456789abcdef0123456789abcdef') }),
      ],
      ['a token signed by another key', () => sign({}, { key: otherKey })],
      ['a token with an unknown kid', () => sign({}, { kid: 'some-other-kid' })],
      [
        'a token with a tampered signature',
        async () => {
          const token = await sign();
          return `${token.slice(0, -4)}${token.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;
        },
      ],
      ['a token with another issuer', () => sign({}, { issuer: 'http://localhost:54321/auth/v1' })],
      ['a token with another audience', () => sign({}, { audience: 'anon' })],
      [
        'an expired token',
        () => sign({}, { iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 3600 }),
      ],
      ['a token without session_id', () => sign({ session_id: undefined })],
      ['a token with a malformed sub', () => sign({ sub: 'not-a-uuid' })],
      ['a token without sub', () => sign({ sub: undefined })],
      ['a token with another role', () => sign({ role: 'anon' })],
      ['a token without an email', () => sign({ email: undefined })],
    ])('is null for %s', async (_case, makeToken) => {
      const { provider } = makeProvider();
      expect(await provider.verifyAccessToken(await makeToken())).toBeNull();
    });

    it('an outage while fetching the keys is "unavailable" (503), not a bad token', async () => {
      const failingKeys: JWTVerifyGetKey = async () => {
        throw new TypeError('fetch failed');
      };
      const { provider } = makeProvider(undefined, failingKeys);
      await expect(provider.verifyAccessToken(await sign())).rejects.toBeInstanceOf(AuthUnavailableError);
    });
  });

  describe('startup check (AUTH-1: email confirmation must be on)', () => {
    const settings = (body: unknown) => (url: string) => (url.endsWith('/settings') ? { status: 200, body } : { status: 404 });

    it('passes when mailer_autoconfirm is false, calling /settings with the publishable key only', async () => {
      const { provider, calls } = makeProvider(settings({ mailer_autoconfirm: false, disable_signup: false }));
      await expect(provider.onModuleInit()).resolves.toBeUndefined();
      expect(calls()).toEqual([
        { url: `${ISSUER}/settings`, method: 'GET', headers: { apikey: PUBLISHABLE_KEY }, body: undefined },
      ]);
    });

    it.each([
      ['mailer_autoconfirm is true', { mailer_autoconfirm: true }],
      ['mailer_autoconfirm is missing', { disable_signup: false }],
      ['mailer_autoconfirm is not a boolean', { mailer_autoconfirm: 'false' }],
    ])('refuses to start when %s, at once and without retrying', async (_case, body) => {
      const { provider, fetchStub, sleep } = makeProvider(settings(body));
      const error = await provider.onModuleInit().catch((rejected: unknown) => rejected);
      expect(error).toBeInstanceOf(SupabaseStartupError);
      expect((error as Error).message).toContain('mailer_autoconfirm');
      expect(fetchStub).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('retries three times, 2 s apart, then refuses (fail closed) without leaking the key', async () => {
      const { provider, fetchStub, sleep } = makeProvider(() => new TypeError('fetch failed'));
      const error = await provider.onModuleInit().catch((rejected: unknown) => rejected);
      expect(error).toBeInstanceOf(SupabaseStartupError);
      expect((error as Error).message).toContain(BASE_URL);
      expect((error as Error).message).not.toContain(PUBLISHABLE_KEY);
      expect(fetchStub).toHaveBeenCalledTimes(4);
      expect(sleep.mock.calls).toEqual([[2000], [2000], [2000]]);
    });

    it('starts when the stack comes up during the retries (5xx, then an error, then ready)', async () => {
      let attempt = 0;
      const { provider, fetchStub, sleep } = makeProvider(() => {
        attempt += 1;
        if (attempt === 1) return { status: 502 };
        if (attempt === 2) return new TypeError('fetch failed');
        return { status: 200, body: { mailer_autoconfirm: false } };
      });
      await expect(provider.onModuleInit()).resolves.toBeUndefined();
      expect(fetchStub).toHaveBeenCalledTimes(3);
      expect(sleep).toHaveBeenCalledTimes(2);
    });

    it('Nest runs the check when the application starts, so the API does not start on a wrong answer', async () => {
      const { provider } = makeProvider(settings({ mailer_autoconfirm: true }));
      const moduleRef = await Test.createTestingModule({
        providers: [{ provide: 'AUTH_PROVIDER_UNDER_TEST', useFactory: () => provider }],
      }).compile();
      await expect(moduleRef.init()).rejects.toThrow('mailer_autoconfirm');
    });
  });

  describe('signUp', () => {
    it('sends the email and password with the publishable key only', async () => {
      const { provider, calls } = makeProvider(() => ({ status: 200, body: { id: AUTH_USER_ID } }));
      await expect(provider.signUp(EMAIL, 'a good password')).resolves.toBeUndefined();
      expect(calls()).toEqual([
        {
          url: `${ISSUER}/signup`,
          method: 'POST',
          headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
          body: { email: EMAIL, password: 'a good password' },
        },
      ]);
    });

    it.each([
      ['an existing confirmed email (422 user_already_exists)', { status: 422, body: { error_code: 'user_already_exists' } }],
      ['an existing email (422 email_exists)', { status: 422, body: { error_code: 'email_exists' } }],
      ['a repeated sign-up within max_frequency (429)', { status: 429, body: { error_code: 'over_email_send_rate_limit' } }],
    ])('%s looks like success to the caller', async (_case, outcome) => {
      const { provider } = makeProvider(() => outcome);
      await expect(provider.signUp(EMAIL, 'a good password')).resolves.toBeUndefined();
    });

    it('a server error is "unavailable" (503)', async () => {
      const { provider } = makeProvider(() => ({ status: 500 }));
      await expect(provider.signUp(EMAIL, 'a good password')).rejects.toBeInstanceOf(AuthUnavailableError);
    });

    it('any other answer is an unexpected error that names the operation and status, never the body', async () => {
      const { provider } = makeProvider(() => ({ status: 422, body: { error_code: 'weak_password', msg: `${EMAIL} nope` } }));
      const error = await provider.signUp(EMAIL, 'weak').catch((rejected: unknown) => rejected);
      expect(error).toBeInstanceOf(AuthProviderError);
      expect((error as Error).message).toBe('Supabase Auth sign-up failed (HTTP 422)');
    });

    it('a network failure or timeout is "unavailable" (503)', async () => {
      const { provider } = makeProvider(() => new DOMException('timed out', 'TimeoutError'));
      await expect(provider.signUp(EMAIL, 'a good password')).rejects.toBeInstanceOf(AuthUnavailableError);
    });
  });

  describe('verifyEmail', () => {
    const verifyAnswer = () => ({
      status: 200,
      body: {
        access_token: 'verify-access-token-secret',
        refresh_token: 'verify-refresh-token-secret',
        user: { id: AUTH_USER_ID, email: EMAIL },
      },
    });

    it('returns only the auth user ID, ends the session /verify created, and never returns its tokens', async () => {
      const { provider, calls } = makeProvider((url) => (url.endsWith('/verify') ? verifyAnswer() : { status: 204 }));
      const result = await provider.verifyEmail('hash-1', 'signup');
      expect(result).toEqual({ authUserId: AUTH_USER_ID });
      expect(JSON.stringify(result)).not.toContain('secret');

      const [verify, logout] = calls();
      expect(verify).toMatchObject({ url: `${ISSUER}/verify`, method: 'POST', body: { type: 'signup', token_hash: 'hash-1' } });
      expect(logout).toMatchObject({ url: `${ISSUER}/logout?scope=local`, method: 'POST' });
      expect(logout?.headers.Authorization).toBe('Bearer verify-access-token-secret');
    });

    it.each([
      ['the logout is rejected (403)', () => ({ status: 403 }), 'AuthProviderError'],
      ['the logout cannot be reached', () => new TypeError('fetch failed'), 'AuthUnavailableError'],
    ])('when %s, the user is still verified and only the error class is logged', async (_case, logoutReply, errorClass) => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      try {
        const { provider } = makeProvider((url) => (url.endsWith('/verify') ? verifyAnswer() : logoutReply()));
        await expect(provider.verifyEmail('hash-1', 'signup')).resolves.toEqual({ authUserId: AUTH_USER_ID });
        const logged = JSON.stringify(warn.mock.calls);
        expect(logged).toContain(errorClass);
        for (const secret of ['verify-access-token-secret', 'verify-refresh-token-secret', 'hash-1', EMAIL, PUBLISHABLE_KEY]) {
          expect(logged).not.toContain(secret);
        }
      } finally {
        warn.mockRestore();
      }
    });

    it.each([
      ['400', { status: 400, body: { error_code: 'validation_failed' } }],
      ['403 otp_expired (used or expired link)', { status: 403, body: { error_code: 'otp_expired' } }],
      ['422', { status: 422 }],
    ])('%s is an invalid token', async (_case, outcome) => {
      const { provider } = makeProvider(() => outcome);
      expect(await provider.verifyEmail('hash-1', 'signup')).toBe('invalid_token');
    });

    it.each([429, 500, 503])('%i is "unavailable" (503)', async (status) => {
      const { provider } = makeProvider(() => ({ status }));
      await expect(provider.verifyEmail('hash-1', 'signup')).rejects.toBeInstanceOf(AuthUnavailableError);
    });

    it('an answer without a valid user ID is an unexpected error', async () => {
      const { provider } = makeProvider(() => ({ status: 200, body: { user: { id: 'nope' } } }));
      await expect(provider.verifyEmail('hash-1', 'signup')).rejects.toBeInstanceOf(AuthProviderError);
    });
  });

  describe('signIn and refresh', () => {
    async function tokenAnswer() {
      return {
        status: 200,
        body: {
          access_token: await sign(),
          refresh_token: 'refresh-token-1',
          token_type: 'bearer',
          expires_in: 3600,
          weak_password: null, // an extra key the adapter must ignore
          user: { id: AUTH_USER_ID, email: EMAIL },
        },
      };
    }

    it('signIn builds the session from the verified token, ignoring unknown keys', async () => {
      const answer = await tokenAnswer();
      const { provider, calls } = makeProvider(() => answer);
      const session = await provider.signIn(EMAIL, 'a good password');
      expect(session).toEqual({
        accessToken: answer.body.access_token,
        refreshToken: 'refresh-token-1',
        accessTokenExpiresAt: expect.any(Date),
        sessionId: SESSION_ID,
        authUserId: AUTH_USER_ID,
      });
      expect(calls()[0]).toMatchObject({
        url: `${ISSUER}/token?grant_type=password`,
        body: { email: EMAIL, password: 'a good password' },
      });
    });

    it.each(['invalid_credentials', 'email_not_confirmed'])('signIn: 400 %s is invalid_credentials', async (code) => {
      const { provider } = makeProvider(() => ({ status: 400, body: { error_code: code } }));
      expect(await provider.signIn(EMAIL, 'whatever')).toBe('invalid_credentials');
    });

    it('signIn: another 400 is unexpected, and a 5xx is "unavailable"', async () => {
      const unexpected = makeProvider(() => ({ status: 400, body: { error_code: 'something_else' } }));
      await expect(unexpected.provider.signIn(EMAIL, 'whatever')).rejects.toBeInstanceOf(AuthProviderError);
      const down = makeProvider(() => ({ status: 503 }));
      await expect(down.provider.signIn(EMAIL, 'whatever')).rejects.toBeInstanceOf(AuthUnavailableError);
    });

    it('signIn: a 200 whose token does not verify is an error, never a session', async () => {
      const forged = { status: 200, body: { access_token: await sign({}, { key: otherKey }), refresh_token: 'r' } };
      const { provider } = makeProvider(() => forged);
      await expect(provider.signIn(EMAIL, 'whatever')).rejects.toBeInstanceOf(AuthProviderError);
    });

    it('refresh sends the refresh token and returns the session, which keeps its session ID', async () => {
      const { provider, calls } = makeProvider(async () => tokenAnswer());
      const session = await provider.refresh('refresh-token-0');
      expect(session).toMatchObject({ sessionId: SESSION_ID, refreshToken: 'refresh-token-1' });
      expect(calls()[0]).toMatchObject({ url: `${ISSUER}/token?grant_type=refresh_token`, body: { refresh_token: 'refresh-token-0' } });
    });

    it.each([400, 401, 403, 422])('refresh: %i is an invalid token', async (status) => {
      const { provider } = makeProvider(() => ({ status, body: { error_code: 'refresh_token_not_found' } }));
      expect(await provider.refresh('nope')).toBe('invalid_token');
    });

    it('refresh: a 5xx is "unavailable"', async () => {
      const { provider } = makeProvider(() => ({ status: 500 }));
      await expect(provider.refresh('x')).rejects.toBeInstanceOf(AuthUnavailableError);
    });
  });

  describe('signOut', () => {
    it('ends this session only (scope=local) with the access token as the bearer', async () => {
      const { provider, calls } = makeProvider(() => ({ status: 204 }));
      await expect(provider.signOut('access-token-1')).resolves.toBeUndefined();
      expect(calls()).toEqual([
        {
          url: `${ISSUER}/logout?scope=local`,
          method: 'POST',
          headers: { apikey: PUBLISHABLE_KEY, Authorization: 'Bearer access-token-1' },
          body: undefined,
        },
      ]);
    });

    it.each([401, 403])('%i (a token Supabase does not accept) means there is nothing left to end', async (status) => {
      const { provider } = makeProvider(() => ({ status }));
      await expect(provider.signOut('stale')).resolves.toBeUndefined();
    });

    it.each([429, 500])('%i is "unavailable"', async (status) => {
      const { provider } = makeProvider(() => ({ status }));
      await expect(provider.signOut('x')).rejects.toBeInstanceOf(AuthUnavailableError);
    });
  });

  it('never puts the publishable key or a password in a URL', async () => {
    const { provider, calls } = makeProvider(() => ({ status: 200, body: { id: randomUUID() } }));
    await provider.signUp(EMAIL, 'password-in-body-only');
    for (const call of calls()) {
      expect(call.url).not.toContain(PUBLISHABLE_KEY);
      expect(call.url).not.toContain('password-in-body-only');
    }
  });
});
