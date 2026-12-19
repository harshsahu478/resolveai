// The Supabase Auth adapter behind the application-owned auth port (M2-5; ARCHITECTURE §6.3,
// ADR-20). It talks to the Auth REST API with the publishable key (no secret key is needed) and
// verifies access tokens itself against the project's JWKS. Supabase responses are never
// forwarded: every outcome maps to the port's fixed results, and unknown keys are ignored.
//
// Never logged or returned: passwords, tokens, token hashes, emails, response bodies. Errors carry
// the operation and the HTTP status only.
import { Logger, type OnModuleInit } from '@nestjs/common';
import { createRemoteJWKSet, errors, type JWTPayload, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { SupabaseConfig } from '../../config.js';
import {
  type AccessClaims,
  type AuthProvider,
  type AuthSession,
  AuthUnavailableError,
} from '../auth-provider.js';

/** Thrown for an answer the adapter does not map: a bug or a misconfiguration, so the API answers 500. */
export class AuthProviderError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number,
  ) {
    super(`Supabase Auth ${operation} failed (HTTP ${status})`);
    this.name = 'AuthProviderError';
  }
}

/** Thrown at startup when the API must not run against this Supabase project. */
export class SupabaseStartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupabaseStartupError';
  }
}

export interface SupabaseAuthProviderOptions {
  /** For tests. */
  fetch?: typeof fetch;
  /** For tests: replaces the remote JWKS. */
  keySet?: JWTVerifyGetKey;
  /** For tests: replaces the pause between startup retries. */
  sleep?: (milliseconds: number) => Promise<void>;
  requestTimeoutMs?: number;
}

/** One try plus three retries, about two seconds apart, so a slow-starting stack does not block the API. */
const STARTUP_RETRIES = 3;
const STARTUP_RETRY_DELAY_MS = 2000;
const REQUEST_TIMEOUT_MS = 5000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function readString(source: unknown, key: string): string | undefined {
  const value = isRecord(source) ? source[key] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

const errorCode = (answer: Answer): string | undefined => readString(answer.body, 'error_code');

export class SupabaseAuthProvider implements AuthProvider, OnModuleInit {
  private readonly logger = new Logger(SupabaseAuthProvider.name);
  private readonly authBase: string;
  private readonly keys: JWTVerifyGetKey;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: SupabaseConfig,
    options: SupabaseAuthProviderOptions = {},
  ) {
    this.authBase = `${config.url}/auth/v1`;
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    this.timeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
    // jose caches the keys and refetches when it sees an unknown `kid` (with a cooldown).
    this.keys =
      options.keySet ??
      createRemoteJWKSet(new URL(`${this.authBase}/.well-known/jwks.json`), {
        headers: { apikey: config.publishableKey },
      });
  }

  /**
   * Refuses to run unless `/settings` reports `mailer_autoconfirm: false`: AUTH-1 relies on email
   * confirmation, and a token with `is_anonymous = false` is only a verified account because of it.
   * Checked at startup only. An unreachable or erroring server is retried, then refused (fail
   * closed); a definite wrong answer is refused at once.
   */
  async onModuleInit(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const answer = await this.request('GET', '/settings').catch((error: unknown) => {
        if (error instanceof AuthUnavailableError) return undefined;
        throw error;
      });
      if (answer?.status === 200) {
        if (isRecord(answer.body) && answer.body.mailer_autoconfirm === false) return;
        throw new SupabaseStartupError(
          'Supabase Auth reports mailer_autoconfirm other than false: email confirmation must be on (AUTH-1), so the API will not start',
        );
      }
      if (attempt >= STARTUP_RETRIES) {
        throw new SupabaseStartupError(
          `Supabase Auth at ${this.config.url} could not be checked after ${attempt + 1} attempts, so the API will not start`,
        );
      }
      await this.sleep(STARTUP_RETRY_DELAY_MS);
    }
  }

  /** Same outcome whether or not the email is registered (AUTH-6 groundwork). */
  async signUp(email: string, password: string): Promise<void> {
    const answer = await this.request('POST', '/signup', { email, password });
    if (answer.status === 200) return;
    // Observed on the local stack (ARCHITECTURE §6.3): an existing confirmed email is 422, a repeated
    // sign-up of an unconfirmed one within max_frequency is 429. Both look like success to the caller.
    if (answer.status === 422 && ['user_already_exists', 'email_exists'].includes(errorCode(answer) ?? '')) return;
    if (answer.status === 429) return;
    throw this.unexpected('sign-up', answer);
  }

  async verifyEmail(tokenHash: string, type: 'signup'): Promise<{ authUserId: string } | 'invalid_token'> {
    const answer = await this.request('POST', '/verify', { type, token_hash: tokenHash });
    if (answer.status === 400 || answer.status === 403 || answer.status === 422) return 'invalid_token';
    if (answer.status !== 200) throw this.unexpected('verify', answer);

    const user = isRecord(answer.body) ? answer.body.user : undefined;
    const authUserId = readString(user, 'id');
    if (!authUserId || !UUID.test(authUserId)) throw new AuthProviderError('verify', answer.status);

    // /verify returns a session, but verification must never sign anyone in: end it at once. The
    // tokens are used only for this call; they are never returned or logged.
    const accessToken = readString(answer.body, 'access_token');
    if (accessToken) await this.endSessionQuietly(accessToken);
    return { authUserId };
  }

  async signIn(email: string, password: string): Promise<AuthSession | 'invalid_credentials'> {
    const answer = await this.request('POST', '/token?grant_type=password', { email, password });
    if (answer.status === 200) return this.sessionFrom(answer);
    // A wrong password, an unknown email and an unconfirmed account all look the same to the caller.
    if (answer.status === 400 && ['invalid_credentials', 'email_not_confirmed'].includes(errorCode(answer) ?? '')) {
      return 'invalid_credentials';
    }
    throw this.unexpected('sign-in', answer);
  }

  async refresh(refreshToken: string): Promise<AuthSession | 'invalid_token'> {
    const answer = await this.request('POST', '/token?grant_type=refresh_token', { refresh_token: refreshToken });
    if (answer.status === 200) return this.sessionFrom(answer);
    if ([400, 401, 403, 422].includes(answer.status)) return 'invalid_token';
    throw this.unexpected('refresh', answer);
  }

  /** Ends this session only (`scope=local`): other devices stay signed in. */
  async signOut(accessToken: string): Promise<void> {
    const answer = await this.request('POST', '/logout?scope=local', undefined, accessToken);
    if (answer.status === 200 || answer.status === 204) return;
    // Observed: a token Supabase does not accept is 403, not 401. Either way there is nothing to end.
    if (answer.status === 401 || answer.status === 403) return;
    throw this.unexpected('sign-out', answer);
  }

  /** Null for anything that is not a valid, unexpired token of this project (ARCHITECTURE §6.3). */
  async verifyAccessToken(accessToken: string): Promise<AccessClaims | null> {
    const payload = await this.verifyToken(accessToken);
    return payload ? this.claimsFrom(payload) : null;
  }

  private async verifyToken(token: string): Promise<JWTPayload | null> {
    try {
      const { payload } = await jwtVerify(token, this.keys, {
        algorithms: ['ES256'],
        issuer: this.authBase,
        audience: 'authenticated',
        requiredClaims: ['exp', 'sub', 'session_id'],
        clockTolerance: 5,
      });
      return payload;
    } catch (error) {
      // Keys that could not be fetched are an outage, not a bad token.
      if (
        !(error instanceof errors.JOSEError) ||
        error instanceof errors.JWKSTimeout ||
        error.code === 'ERR_JOSE_GENERIC'
      ) {
        throw new AuthUnavailableError();
      }
      return null;
    }
  }

  /**
   * Supabase tokens carry no `email_verified` claim. A valid token with `is_anonymous = false` is a
   * verified account because confirmations are on (checked at startup) and anonymous sign-ins are
   * off. `user_metadata` can be edited by the user and is never read here.
   */
  private claimsFrom(payload: JWTPayload): AccessClaims | null {
    const { sub, session_id: sessionId, email, role, is_anonymous: isAnonymous } = payload as Record<string, unknown>;
    if (typeof sub !== 'string' || !UUID.test(sub)) return null;
    if (typeof sessionId !== 'string' || sessionId === '') return null;
    if (typeof email !== 'string' || email === '') return null;
    if (role !== 'authenticated') return null;
    return { authUserId: sub, sessionId, email, emailVerified: isAnonymous === false };
  }

  private async sessionFrom(answer: Answer): Promise<AuthSession> {
    const accessToken = readString(answer.body, 'access_token');
    const refreshToken = readString(answer.body, 'refresh_token');
    const payload = accessToken ? await this.verifyToken(accessToken) : null;
    const claims = payload ? this.claimsFrom(payload) : null;
    if (!accessToken || !refreshToken || !payload || !claims || typeof payload.exp !== 'number') {
      throw new AuthProviderError('token response', answer.status);
    }
    return {
      accessToken,
      refreshToken,
      accessTokenExpiresAt: new Date(payload.exp * 1000),
      sessionId: claims.sessionId,
      authUserId: claims.authUserId,
    };
  }

  /** Ends the session /verify created. A failure is logged by class only: the user is not affected. */
  private async endSessionQuietly(accessToken: string): Promise<void> {
    try {
      const answer = await this.request('POST', '/logout?scope=local', undefined, accessToken);
      if (answer.status !== 200 && answer.status !== 204) throw new AuthProviderError('sign-out after verify', answer.status);
    } catch (error) {
      this.logger.warn(`Ending the verification session failed (${error instanceof Error ? error.name : 'unknown error'})`);
    }
  }

  /** 5xx and 429 mean "try later" (503); any other answer the adapter does not know is a bug (500). */
  private unexpected(operation: string, answer: Answer): Error {
    if (answer.status >= 500 || answer.status === 429) return new AuthUnavailableError();
    return new AuthProviderError(operation, answer.status);
  }

  private async request(method: 'GET' | 'POST', path: string, body?: object, bearer?: string): Promise<Answer> {
    const headers: Record<string, string> = { apikey: this.config.publishableKey };
    if (body) headers['Content-Type'] = 'application/json';
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.authBase}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new AuthUnavailableError();
    }
    const text = await response.text().catch(() => '');
    let parsed: unknown;
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: response.status, body: parsed };
  }
}
