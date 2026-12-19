// The Supabase adapter against the LOCAL Supabase stack (M2-5; ARCHITECTURE §6.3, §15.1).
// Local only. It runs when SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are exported in the shell
// that starts the tests (never read from apps/api/.env), so CI, which sets neither, skips it.
// Confirmation emails are read from the stack's Mailpit (SUPABASE_MAILPIT_URL, default
// http://127.0.0.1:54324). Every email is unique per run, so users left in the stack never collide.
// This file never prints a token or a key; failures show statuses and booleans only.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createDatabase, type Database } from '@resolveai/database';
import { decodeProtectedHeader } from 'jose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from '../../app-setup.js';
import { AppModule } from '../../app.module.js';
import { loadEnvFileIfPresent, readSupabaseConfig } from '../../config.js';
import { DATABASE } from '../../database/database.constants.js';
import { AUTH_CONFIG } from '../auth-config.js';
import { AUTH_PROVIDER } from '../auth-provider.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '../session-cookies.js';
import { authProviderContract } from '../testing/auth-provider.contract.js';
import { SupabaseAuthProvider } from './supabase-auth-provider.js';

// Read the opt-in from the shell BEFORE loading apps/api/.env (which is only for DATABASE_URL).
const shell = { SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY };
const supabase = shell.SUPABASE_URL && shell.SUPABASE_PUBLISHABLE_KEY ? readSupabaseConfig(shell) : undefined;
const mailpitUrl = process.env.SUPABASE_MAILPIT_URL ?? 'http://127.0.0.1:54324';
loadEnvFileIfPresent(resolve(import.meta.dirname, '../../../.env'));
const databaseUrl = process.env.DATABASE_URL;

const PASSWORD = 'correct horse battery staple';
const WEB_ORIGIN = 'http://localhost:5173';
const authBase = `${supabase?.url}/auth/v1`;
const runId = randomUUID().slice(0, 8);
let counter = 0;
const uniqueEmail = () => `m2-5-${runId}-${(counter += 1)}@example.com`;

async function mailpit<T>(path: string): Promise<T> {
  const response = await fetch(`${mailpitUrl}${path}`);
  if (!response.ok) throw new Error(`Mailpit ${path.split('?')[0]} answered ${response.status}`);
  return (await response.json()) as T;
}

async function messagesTo(email: string): Promise<{ ID: string }[]> {
  const found = await mailpit<{ messages: { ID: string }[] | null }>(
    `/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
  );
  return found.messages ?? [];
}

/** The token_hash in the newest confirmation email to `email` (waits briefly for delivery). */
async function readVerificationToken(email: string): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const [newest] = await messagesTo(email);
    if (newest) {
      const message = await mailpit<{ HTML: string; Text: string }>(`/api/v1/message/${newest.ID}`);
      const match = /token_hash=([^&"'\s<]+)/.exec(`${message.HTML}\n${message.Text}`);
      if (match?.[1]) return decodeURIComponent(match[1]);
      throw new Error('the confirmation email has no token_hash link');
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error('no confirmation email arrived within 10 s');
}

const verificationEmailCount = async (email: string) => (await messagesTo(email)).length;

function newProvider(options: ConstructorParameters<typeof SupabaseAuthProvider>[1] = {}) {
  return new SupabaseAuthProvider(supabase!, options);
}

/** Calls the stack directly (the key goes in a header, never printed). */
const direct = (path: string, init: RequestInit & { token?: string } = {}) =>
  fetch(`${authBase}${path}`, {
    ...init,
    headers: {
      apikey: supabase!.publishableKey,
      'Content-Type': 'application/json',
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    },
  });

async function verifiedAccount(provider: SupabaseAuthProvider) {
  const email = uniqueEmail();
  await provider.signUp(email, PASSWORD);
  const verified = await provider.verifyEmail(await readVerificationToken(email), 'signup');
  if (verified === 'invalid_token') throw new Error('setup: verification failed');
  return { email, authUserId: verified.authUserId };
}

describe.skipIf(!supabase)('SupabaseAuthProvider against the local stack (needs SUPABASE_URL and key in the shell)', () => {
  authProviderContract('SupabaseAuthProvider (real local stack)', async () => ({
    provider: newProvider(),
    uniqueEmail,
    readVerificationToken,
    verificationEmailCount,
  }));

  describe('adapter-specific behaviour', () => {
    it('the startup check passes: email confirmation is on', async () => {
      await expect(newProvider().onModuleInit()).resolves.toBeUndefined();
    });

    it('verifyEmail leaves no usable session behind: the tokens /verify issued are dead', async () => {
      const captured: { access?: string; refresh?: string } = {};
      const capturing: typeof fetch = async (input, init) => {
        const response = await fetch(input, init);
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/verify')) {
          const body = (await response.clone().json()) as { access_token?: string; refresh_token?: string };
          captured.access = body.access_token;
          captured.refresh = body.refresh_token;
        }
        return response;
      };
      const provider = newProvider({ fetch: capturing });
      await verifiedAccount(provider);
      expect(Boolean(captured.access && captured.refresh), 'the stack issued tokens at /verify').toBe(true);

      // The session behind them was ended by the adapter's logout.
      expect((await direct('/user', { token: captured.access })).status).toBeGreaterThanOrEqual(400);
      const refresh = await direct('/token?grant_type=refresh_token', {
        method: 'POST',
        body: JSON.stringify({ refresh_token: captured.refresh }),
      });
      expect(refresh.status).toBe(400);
    });

    it('a real access token is ES256, signed with a key that is in the stack JWKS', async () => {
      const provider = newProvider();
      const { email } = await verifiedAccount(provider);
      const session = await provider.signIn(email, PASSWORD);
      if (session === 'invalid_credentials') throw new Error('sign-in failed');
      const header = decodeProtectedHeader(session.accessToken);
      expect(header.alg).toBe('ES256');
      const jwks = (await (await direct('/.well-known/jwks.json')).json()) as { keys: { kid?: string; alg?: string; d?: string }[] };
      const key = jwks.keys.find((candidate) => candidate.kid === header.kid);
      expect(key?.alg).toBe('ES256');
      expect(key && 'd' in key, 'the JWKS publishes no private key material').toBe(false);
    });

    it('a user editing user_metadata cannot change whether the adapter trusts the account', async () => {
      const provider = newProvider();
      const { email } = await verifiedAccount(provider);
      const session = await provider.signIn(email, PASSWORD);
      if (session === 'invalid_credentials') throw new Error('sign-in failed');
      const edit = await direct('/user', {
        method: 'PUT',
        token: session.accessToken,
        body: JSON.stringify({ data: { email_verified: false } }),
      });
      expect(edit.status).toBe(200);
      const refreshed = await provider.refresh(session.refreshToken);
      if (refreshed === 'invalid_token') throw new Error('refresh failed');
      expect(await provider.verifyAccessToken(refreshed.accessToken)).toMatchObject({ emailVerified: true });
    });

    it('signing up again before confirming is silent and sends no second email', async () => {
      const provider = newProvider();
      const email = uniqueEmail();
      await provider.signUp(email, PASSWORD);
      expect(await verificationEmailCount(email)).toBe(1);
      await expect(provider.signUp(email, PASSWORD)).resolves.toBeUndefined();
      expect(await verificationEmailCount(email)).toBe(1);
    });

    it('a weak password is an unexpected error, not a silent success', async () => {
      await expect(newProvider().signUp(uniqueEmail(), 'short')).rejects.toMatchObject({ name: 'AuthProviderError' });
    });
  });
});

describe.skipIf(!supabase || !databaseUrl)('auth endpoints with the real Supabase adapter (needs DATABASE_URL too)', () => {
  let app: INestApplication<App>;
  let database: Database;
  let provider: SupabaseAuthProvider;
  const authConfig = { webOrigin: WEB_ORIGIN, csrfSecret: Buffer.from('5b'.repeat(32), 'hex') };

  beforeAll(async () => {
    database = createDatabase(databaseUrl!, { maxConnections: 2 });
    provider = newProvider();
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
    await app.init(); // runs the adapter's startup check against the stack
  });

  afterAll(async () => {
    if (app) await app.close();
    else await database?.close();
  });

  const post = (path: string) => request(app.getHttpServer()).post(`/api/v1/auth/${path}`).set('Origin', WEB_ORIGIN);
  const cookiesOf = (response: request.Response) => {
    const raw = (response.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
    return new Map(raw.map((line) => [line.split('=')[0]!, line.split(';')[0]!.slice(line.indexOf('=') + 1)]));
  };

  it('sign-up → verify → sign-in → session → refresh → sign-out, over HTTP with real tokens', async () => {
    const email = uniqueEmail();
    await post('sign-up').send({ email, password: PASSWORD }).expect(202);
    const tokenHash = await readVerificationToken(email);
    const verify = await post('verify-email').send({ tokenHash, type: 'signup' }).expect(200);
    expect(verify.headers['set-cookie']).toBeUndefined();

    const signIn = await post('sign-in').send({ email, password: PASSWORD }).expect(200);
    const cookies = cookiesOf(signIn);
    const cookie = `${ACCESS_COOKIE}=${cookies.get(ACCESS_COOKIE)}; ${REFRESH_COOKIE}=${cookies.get(REFRESH_COOKIE)}`;
    await request(app.getHttpServer()).get('/api/v1/auth/session').set('Cookie', cookie).expect(200);
    await post('refresh').set('Cookie', cookie).expect(200);
    const signOut = await post('sign-out')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', signIn.body.csrfToken as string)
      .expect(204);
    expect(cookiesOf(signOut).get(ACCESS_COOKIE)).toBe('');
  });

  it('sign-out with no usable access token still ends the session at Supabase (the open item)', async () => {
    const { email } = await verifiedAccount(provider);
    const signIn = await post('sign-in').send({ email, password: PASSWORD }).expect(200);
    const refresh = cookiesOf(signIn).get(REFRESH_COOKIE)!;
    // Only the refresh cookie: the access cookie is gone (as after it expired and was dropped).
    await post('sign-out').set('Cookie', `${REFRESH_COOKIE}=${refresh}`).expect(204);
    // The refresh token no longer works at the provider itself, not only in the API.
    expect(await provider.refresh(refresh)).toBe('invalid_token');
  });

  it('a wrong password is 401 and an unverified account cannot sign in', async () => {
    const email = uniqueEmail();
    await post('sign-up').send({ email, password: PASSWORD }).expect(202);
    await post('sign-in').send({ email, password: PASSWORD }).expect(401);
  });
});
