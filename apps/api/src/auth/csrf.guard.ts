import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IDENTITY_RESOLVER, type IdentityResolver } from '../common/identity.js';
import { AUTH_CONFIG, type AuthConfig } from './auth-config.js';
import { CSRF_HEADER, csrfTokenMatches } from './csrf.js';

/**
 * How a state-changing route is protected. The Origin check always applies.
 * - `session` (the default): a signed-in session and its CSRF token are required.
 * - `session-if-present`: the token is required only if there is a session (sign-out).
 * - `origin-only`: no token (sign-up, sign-in, verify-email have no session yet; refresh may run
 *   with an expired access token, and a forged refresh only rotates the victim's own tokens).
 */
export type CsrfPolicy = 'session' | 'session-if-present' | 'origin-only';

const CSRF_POLICY = Symbol('CSRF_POLICY');

/** Relaxes the CSRF policy of one route. Every use is a review decision. */
export const Csrf = (policy: Exclude<CsrfPolicy, 'session'>) => SetMetadata(CSRF_POLICY, policy);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global CSRF protection for cookie-authenticated requests (ARCHITECTURE §6.3, NFR-SEC-3).
 * SameSite=Lax alone is not enough: same-site sibling subdomains can still send credentialed
 * requests. Safe methods never change state and pass.
 *
 * 1. Origin must equal WEB_ORIGIN exactly; a missing Origin is rejected (403).
 * 2. Unless the route relaxes it, X-CSRF-Token must equal HMAC(CSRF_SECRET, "csrf:v1:" + sessionId):
 *    no session is 401, a missing or wrong token is 403.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(IDENTITY_RESOLVER) private readonly identity: IdentityResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method)) return true;

    if (request.headers.origin !== this.config.webOrigin) throw new ForbiddenException();

    const policy =
      this.reflector.getAllAndOverride<CsrfPolicy | undefined>(CSRF_POLICY, [context.getHandler(), context.getClass()]) ??
      'session';
    if (policy === 'origin-only') return true;

    const identity = await this.identity.resolve(request);
    if (!identity) {
      if (policy === 'session-if-present') return true;
      throw new UnauthorizedException();
    }
    if (!csrfTokenMatches(this.config.csrfSecret, identity.sessionId, request.headers[CSRF_HEADER])) {
      throw new ForbiddenException();
    }
    return true;
  }
}
