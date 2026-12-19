// The application-owned auth port (ARCHITECTURE §6.3, ADR-20). The API depends only on this;
// the Supabase Auth adapter (M2-5) and the in-memory fake (tests) implement it, and both must pass
// testing/auth-provider.contract.ts. No vendor types cross this boundary.
import { Injectable } from '@nestjs/common';

/** Tokens for one signed-in session. Stored only in API-set HttpOnly cookies. */
export interface AuthSession {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessTokenExpiresAt: Date;
  /** Stable for the whole session, across refreshes: the CSRF token is bound to it. */
  readonly sessionId: string;
  readonly authUserId: string;
}

/** What a verified access token proves. */
export interface AccessClaims {
  readonly authUserId: string;
  readonly sessionId: string;
  readonly emailVerified: boolean;
  /**
   * The account's email, as the provider put it in the token. Read only by CookieIdentityResolver,
   * which hands it to the two paths that create a membership, so it is copied once for display
   * (`memberships.email`, M3-5a-2; DATA-2/DATA-3). Never logged, never audited. CUS-5 (allowed
   * email domains) will use it too.
   */
  readonly email: string;
}

export interface AuthProvider {
  /**
   * Registers the email, or does nothing visible if it is already registered: the outcome is the
   * same either way (account-enumeration safety). Sends a verification email for a new account.
   */
  signUp(email: string, password: string): Promise<void>;

  /**
   * Redeems a verification token (single use, 24 h, AUTH-1). Never returns a session: the user
   * signs in afterwards, so a forwarded verification link cannot sign anyone in (login CSRF).
   */
  verifyEmail(tokenHash: string, type: 'signup'): Promise<{ authUserId: string } | 'invalid_token'>;

  /** Wrong password, unknown email and unverified account all give the same result. */
  signIn(email: string, password: string): Promise<AuthSession | 'invalid_credentials'>;

  /** New tokens for the same session (same sessionId). */
  refresh(refreshToken: string): Promise<AuthSession | 'invalid_token'>;

  /** Ends the session: its refresh tokens stop working. */
  signOut(accessToken: string): Promise<void>;

  /** Claims of a valid, unexpired access token, or null for anything else. */
  verifyAccessToken(accessToken: string): Promise<AccessClaims | null>;
}

/** Injection token for the AuthProvider. */
export const AUTH_PROVIDER = Symbol('AUTH_PROVIDER');

/** Thrown by the provider when no auth service is configured; the API answers 503. */
export class AuthNotConfiguredError extends Error {
  constructor() {
    super('No authentication provider is configured');
    this.name = 'AuthNotConfiguredError';
  }
}

/**
 * Thrown by a provider when the auth service cannot be used right now: the network failed, it timed
 * out, it answered 5xx, or it is rate limiting this API. The API answers 503.
 */
export class AuthUnavailableError extends Error {
  constructor() {
    super('The authentication provider is unavailable');
    this.name = 'AuthUnavailableError';
  }
}

/**
 * The production binding when no Supabase project is configured (SUPABASE_URL unset). Auth endpoints answer 503 and
 * no access token is ever valid, so protected routes answer 401. There is deliberately no switch
 * (env var, config flag, header) that turns on the in-memory fake; tests use overrideProvider.
 */
@Injectable()
export class UnconfiguredAuthProvider implements AuthProvider {
  async signUp(): Promise<void> {
    throw new AuthNotConfiguredError();
  }

  async verifyEmail(): Promise<never> {
    throw new AuthNotConfiguredError();
  }

  async signIn(): Promise<never> {
    throw new AuthNotConfiguredError();
  }

  async refresh(): Promise<never> {
    throw new AuthNotConfiguredError();
  }

  async signOut(): Promise<void> {
    throw new AuthNotConfiguredError();
  }

  async verifyAccessToken(): Promise<null> {
    return null;
  }
}
