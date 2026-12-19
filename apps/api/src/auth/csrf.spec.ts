import { createHmac } from 'node:crypto';
import { csrfTokenFor, csrfTokenMatches } from './csrf.js';

const SECRET = Buffer.from('ab'.repeat(32), 'hex');
const SESSION = '6f1c2a9e-0000-4000-8000-000000000001';

describe('CSRF token', () => {
  it('is HMAC-SHA256(secret, "csrf:v1:" + sessionId), base64url', () => {
    const expected = createHmac('sha256', SECRET).update(`csrf:v1:${SESSION}`).digest('base64url');
    expect(csrfTokenFor(SECRET, SESSION)).toBe(expected);
  });

  it('differs per session and per secret', () => {
    expect(csrfTokenFor(SECRET, SESSION)).not.toBe(csrfTokenFor(SECRET, `${SESSION.slice(0, -1)}2`));
    expect(csrfTokenFor(SECRET, SESSION)).not.toBe(csrfTokenFor(Buffer.from('cd'.repeat(32), 'hex'), SESSION));
  });

  it('matches only the exact token', () => {
    const token = csrfTokenFor(SECRET, SESSION);
    expect(csrfTokenMatches(SECRET, SESSION, token)).toBe(true);
    expect(csrfTokenMatches(SECRET, SESSION, `${token}x`)).toBe(false);
    expect(csrfTokenMatches(SECRET, SESSION, token.slice(0, -1))).toBe(false);
    expect(csrfTokenMatches(SECRET, SESSION, '')).toBe(false);
    expect(csrfTokenMatches(SECRET, SESSION, undefined)).toBe(false);
    expect(csrfTokenMatches(SECRET, SESSION, [token, token])).toBe(false);
  });
});
