// The synchronizer CSRF token (ARCHITECTURE §6.3, NFR-SEC-3): an HMAC of the session's stable ID,
// so it survives token refreshes and needs no server-side storage. The "csrf:v1:" prefix keeps
// this HMAC separate from any other use of the key and lets the format change later.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const CSRF_HEADER = 'x-csrf-token';

export function csrfTokenFor(secret: Buffer, sessionId: string): string {
  return createHmac('sha256', secret).update(`csrf:v1:${sessionId}`).digest('base64url');
}

/** Constant-time comparison, so response timing reveals nothing about the expected token. */
export function csrfTokenMatches(secret: Buffer, sessionId: string, candidate: unknown): boolean {
  if (typeof candidate !== 'string') return false;
  const expected = Buffer.from(csrfTokenFor(secret, sessionId));
  const given = Buffer.from(candidate);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
