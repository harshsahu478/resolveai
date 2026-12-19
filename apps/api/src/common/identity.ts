import type { Request } from 'express';

/** The signed-in user, as far as ResolveAI is concerned. */
export interface Identity {
  /** The `users.id`. */
  readonly userId: string;
  /** The auth session's stable ID, which the CSRF token is bound to. */
  readonly sessionId: string;
  /**
   * The verified email from the access-token claims. It exists only to be copied onto a new
   * membership for display (M3-5a-2): never log it, never audit it, never put it in a response
   * or in the tenant context.
   */
  readonly email: string;
}

/**
 * Answers "who is calling?" for a request. Guards and controllers depend only on this port; the
 * production implementation is CookieIdentityResolver (src/auth/), which reads the API-set
 * session cookie (ARCHITECTURE §6.3). Tests may replace it only with overrideProvider.
 */
export interface IdentityResolver {
  resolve(request: Request): Promise<Identity | null>;
}

/** Injection token for the IdentityResolver. */
export const IDENTITY_RESOLVER = Symbol('IDENTITY_RESOLVER');
