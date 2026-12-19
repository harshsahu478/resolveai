import { Inject, Injectable } from '@nestjs/common';
import { type Database, findUserByAuthIdentity } from '@resolveai/database';
import type { Request } from 'express';
import type { Identity, IdentityResolver } from '../common/identity.js';
import { DATABASE } from '../database/database.constants.js';
import { AUTH_PROVIDER, type AuthProvider } from './auth-provider.js';
import { readSessionCookies } from './session-cookies.js';

/**
 * Identity from the access-token cookie (ARCHITECTURE §6.3). A cookie is never trusted as-is: the
 * token is verified by the auth provider on every request. A session proves identity only; it
 * never grants organization access (that is OrgMembershipGuard's job).
 *
 * Null (401) when: no cookie, the token is invalid or expired, the email is not verified (AUTH-1),
 * or there is no ResolveAI user yet. Users are created only by verify-email and sign-in, never here.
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
    const claims = await this.provider.verifyAccessToken(accessToken);
    if (!claims?.emailVerified) return null;
    const user = await findUserByAuthIdentity(this.database, claims.authUserId);
    return user ? { userId: user.id, sessionId: claims.sessionId } : null;
  }
}
