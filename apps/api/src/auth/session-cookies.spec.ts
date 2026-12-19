import type { Request } from 'express';
import { ACCESS_COOKIE, readSessionCookies, REFRESH_COOKIE } from './session-cookies.js';

const withCookie = (cookie?: string) => ({ headers: cookie === undefined ? {} : { cookie } }) as Request;

describe('readSessionCookies', () => {
  it('reads both session cookies among others', () => {
    expect(readSessionCookies(withCookie(`theme=dark; ${ACCESS_COOKIE}=at.1; ${REFRESH_COOKIE}=rt.2`))).toEqual({
      accessToken: 'at.1',
      refreshToken: 'rt.2',
    });
  });

  it('treats a missing header, a missing cookie and an empty value as absent', () => {
    expect(readSessionCookies(withCookie())).toEqual({});
    expect(readSessionCookies(withCookie('theme=dark'))).toEqual({ accessToken: undefined, refreshToken: undefined });
    expect(readSessionCookies(withCookie(`${ACCESS_COOKIE}=`)).accessToken).toBeUndefined();
  });

  it('ignores cookies without the __Host- prefix (a sibling subdomain cannot set a __Host- cookie)', () => {
    expect(readSessionCookies(withCookie('ra_access=forged')).accessToken).toBeUndefined();
  });

  it('tolerates malformed input', () => {
    expect(() => readSessionCookies(withCookie(';;=; =x; %zz'))).not.toThrow();
  });
});
