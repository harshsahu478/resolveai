// The session cookies (ARCHITECTURE §6.3, NFR-SEC-3). `__Host-` makes the browser insist on
// Secure, Path=/ and no Domain, so the cookie is bound to exactly the host that set it. Browsers
// treat http://localhost as secure, so this also works behind the Vite dev proxy.
import { parse } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';
import type { AuthSession } from './auth-provider.js';

export const ACCESS_COOKIE = '__Host-ra_access';
export const REFRESH_COOKIE = '__Host-ra_refresh';

/** The refresh cookie lasts 7 days and is renewed by every refresh (the PRD sets no session length). */
export const REFRESH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const BASE: CookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

export function setSessionCookies(response: Response, session: AuthSession, now = Date.now()): void {
  response.cookie(ACCESS_COOKIE, session.accessToken, {
    ...BASE,
    maxAge: Math.max(0, session.accessTokenExpiresAt.getTime() - now),
  });
  response.cookie(REFRESH_COOKIE, session.refreshToken, { ...BASE, maxAge: REFRESH_COOKIE_MAX_AGE_MS });
}

export function clearSessionCookies(response: Response): void {
  response.clearCookie(ACCESS_COOKIE, BASE);
  response.clearCookie(REFRESH_COOKIE, BASE);
}

/** The session tokens from the request's Cookie header. Empty values count as absent. */
export function readSessionCookies(request: Request): { accessToken?: string; refreshToken?: string } {
  const header = request.headers.cookie;
  if (!header) return {};
  const cookies = parse(header);
  return {
    accessToken: cookies[ACCESS_COOKIE] || undefined,
    refreshToken: cookies[REFRESH_COOKIE] || undefined,
  };
}
