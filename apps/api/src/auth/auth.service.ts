import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { type Database, ensureUserForAuthIdentity } from '@resolveai/database';
import { DATABASE } from '../database/database.constants.js';
import { AUTH_CONFIG, type AuthConfig } from './auth-config.js';
import {
  AUTH_PROVIDER,
  AuthNotConfiguredError,
  type AuthProvider,
  type AuthSession,
  AuthUnavailableError,
} from './auth-provider.js';
import { csrfTokenFor } from './csrf.js';

/** One message for every failed sign-in, so the response never reveals which part was wrong. */
const INVALID_CREDENTIALS = 'Invalid email or password';

/**
 * Sign-up, verification, sign-in, refresh and sign-out (ARCHITECTURE §6.3; PRD AUTH-1, NFR-SEC-3).
 * Provider responses are never forwarded: each outcome maps to a fixed ResolveAI response.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_PROVIDER) private readonly provider: AuthProvider,
    @Inject(DATABASE) private readonly database: Database,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
  ) {}

  /** Same outcome whether or not the email is registered (no account enumeration). */
  async signUp(email: string, password: string): Promise<void> {
    await this.call(() => this.provider.signUp(email, password));
  }

  /**
   * Redeems the verification link and makes sure the ResolveAI user exists. Creates no session:
   * the user signs in next, so a forwarded verification link cannot sign anyone in.
   */
  async verifyEmail(tokenHash: string, type: 'signup'): Promise<void> {
    const result = await this.call(() => this.provider.verifyEmail(tokenHash, type));
    if (result === 'invalid_token') {
      throw new UnprocessableEntityException('The verification link is invalid or has expired');
    }
    await ensureUserForAuthIdentity(this.database, result.authUserId);
  }

  async signIn(email: string, password: string): Promise<{ session: AuthSession; userId: string }> {
    const session = await this.call(() => this.provider.signIn(email, password));
    if (session === 'invalid_credentials') throw new UnauthorizedException(INVALID_CREDENTIALS);
    // The provider only signs in verified accounts, so creating the user here meets AUTH-1.
    const user = await ensureUserForAuthIdentity(this.database, session.authUserId);
    return { session, userId: user.id };
  }

  /** New tokens for the same session, or null if the refresh token is no longer valid. */
  async refresh(refreshToken: string): Promise<AuthSession | null> {
    const session = await this.call(() => this.provider.refresh(refreshToken));
    return session === 'invalid_token' ? null : session;
  }

  async signOut(accessToken: string): Promise<void> {
    await this.call(() => this.provider.signOut(accessToken));
  }

  /**
   * Sign-out when the access token is missing or expired (it lives only 1 h, the refresh token
   * much longer): redeem the refresh token for a fresh access token and end the session that
   * returns, so the refresh token stops working at the provider too (ARCHITECTURE §6.3). A refresh
   * token the provider no longer accepts means there is nothing left to end.
   */
  async signOutWithRefreshToken(refreshToken: string): Promise<void> {
    const session = await this.call(() => this.provider.refresh(refreshToken));
    if (session === 'invalid_token') return;
    await this.call(() => this.provider.signOut(session.accessToken));
  }

  csrfToken(sessionId: string): string {
    return csrfTokenFor(this.config.csrfSecret, sessionId);
  }

  private async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AuthNotConfiguredError || error instanceof AuthUnavailableError) {
        throw new ServiceUnavailableException('Authentication is not available');
      }
      throw error;
    }
  }
}
