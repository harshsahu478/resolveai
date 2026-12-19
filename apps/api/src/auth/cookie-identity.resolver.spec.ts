import type { Database } from '@resolveai/database';
import type { Request } from 'express';
import type { AccessClaims, AuthProvider } from './auth-provider.js';
import { CookieIdentityResolver } from './cookie-identity.resolver.js';
import { ACCESS_COOKIE } from './session-cookies.js';

// The paths that end before the database. The signed-in path, which reads the users table, is
// covered against a real database in auth.integration.spec.ts.
const untouchableDatabase = new Proxy({} as Database, {
  get() {
    throw new Error('the database must not be used');
  },
});

function resolverWith(claims: AccessClaims | null) {
  const verifyAccessToken = vi.fn(async () => claims);
  const provider = { verifyAccessToken } as unknown as AuthProvider;
  return { resolver: new CookieIdentityResolver(provider, untouchableDatabase), verifyAccessToken };
}

const requestWith = (cookie?: string) => ({ headers: cookie ? { cookie } : {} }) as Request;

describe('CookieIdentityResolver', () => {
  it('no access cookie: null, without asking the provider', async () => {
    const { resolver, verifyAccessToken } = resolverWith(null);
    expect(await resolver.resolve(requestWith())).toBeNull();
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  it('an invalid token: null', async () => {
    const { resolver } = resolverWith(null);
    expect(await resolver.resolve(requestWith(`${ACCESS_COOKIE}=bad`))).toBeNull();
  });

  it('AUTH-1: a valid token for an unverified email is null, so unverified users cannot create organizations', async () => {
    const { resolver } = resolverWith({
      authUserId: '6f1c2a9e-0000-4000-8000-000000000001',
      sessionId: 'session-1',
      emailVerified: false,
    });
    expect(await resolver.resolve(requestWith(`${ACCESS_COOKIE}=token`))).toBeNull();
  });

  it('verifies a request once, however often it is asked', async () => {
    const { resolver, verifyAccessToken } = resolverWith(null);
    const request = requestWith(`${ACCESS_COOKIE}=token`);
    await resolver.resolve(request);
    await resolver.resolve(request);
    expect(verifyAccessToken).toHaveBeenCalledTimes(1);
  });
});
