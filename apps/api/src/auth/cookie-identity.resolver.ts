import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { type Database, findUserByAuthIdentity } from '@resolveai/database';
import type { Request } from 'express';
import type { Identity, IdentityResolver } from '../common/identity.js';
import { DATABASE } from '../database/database.constants.js';
import { AUTH_PROVIDER, type AuthProvider, AuthUnavailableError } from './auth-provider.js';
import { readSessionCookies } from './session-cookies.js';

/**
 * Identity from the access-token cookie (ARCHITECTURE §6.3). A cookie is never trusted as-is: the
 * token is verified by the auth provider on every request. A session proves identity only; it
 * never grants organization access (that is OrgMembershipGuard's job).
 *
 * Null (401) when: no cookie, the token is invalid or expired, the email is not verified (AUTH-1),
 * or there is no ResolveAI user yet. Users are created only by verify-email and sign-in, never here.
 *
 * If the provider cannot verify tokens at all (an outage, such as the signing keys being unreachable)
 * the request is 503, not 401: the caller's session may be fine, and treating it as signed out
 * would be wrong. Any other failure still propagates and becomes a generic 500.
 */
@Injectable()
export class CookieIdentityResolver implements IdentityResolver {
  // The CSRF guard and the route's own guard may both ask within one request: verify once.
  private readonly cache = new WeakMap<Request, Promise<Identity | null>>();

  constructor(
    @Inject(AUTH_PROVIDER) private readonly provider: AuthProvider,
    @Inject(DATABASE) private readonly database: Database,
  ) {}

  resolve(request: Request): Promise<Identity | null> {
    let identity = this.cache.get(request);
    if (!identity) {
      identity = this.resolveUncached(request);
      this.cache.set(request, identity);
    }
    return identity;
  }

  private async resolveUncached(request: Request): Promise<Identity | null> {
    const { accessToken } = readSessionCookies(request);
    if (!accessToken) return null;
    let claims;
    try {
      claims = await this.provider.verifyAccessToken(accessToken);
    } catch (error) {
      if (error instanceof AuthUnavailableError) throw new ServiceUnavailableException('Authentication is not available');
      throw error;
    }
    if (!claims?.emailVerified) return null;
    const user = await findUserByAuthIdentity(this.database, claims.authUserId);
    return user ? { userId: user.id, sessionId: claims.sessionId, email: claims.email } : null;
  }
}
