import type { Database } from '@resolveai/database';
import { ServiceUnavailableException } from '@nestjs/common';
import type { Request } from 'express';
import { type AccessClaims, type AuthProvider, AuthUnavailableError } from './auth-provider.js';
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

function resolverFailingWith(error: Error) {
  const verifyAccessToken = vi.fn(async (): Promise<AccessClaims | null> => {
    throw error;
  });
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
      email: 'unverified@example.test',
    });
    expect(await resolver.resolve(requestWith(`${ACCESS_COOKIE}=token`))).toBeNull();
  });

  it('a provider outage is 503, not null: a session that may be fine is not treated as signed out', async () => {
    const { resolver } = resolverFailingWith(new AuthUnavailableError());
    const failure = await resolver.resolve(requestWith(`${ACCESS_COOKIE}=token`)).catch((rejected: unknown) => rejected);
    expect(failure).toBeInstanceOf(ServiceUnavailableException);
    expect((failure as ServiceUnavailableException).getStatus()).toBe(503);
  });

  it('an outage is reported once per request and the provider is asked once', async () => {
    const { resolver, verifyAccessToken } = resolverFailingWith(new AuthUnavailableError());
    const request = requestWith(`${ACCESS_COOKIE}=token`);
    await expect(resolver.resolve(request)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(resolver.resolve(request)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(verifyAccessToken).toHaveBeenCalledTimes(1);
  });

  it('any other provider failure is not disguised as an outage (it stays an unexpected error, a 500)', async () => {
    const unexpected = new Error('something else broke');
    const { resolver } = resolverFailingWith(unexpected);
    await expect(resolver.resolve(requestWith(`${ACCESS_COOKIE}=token`))).rejects.toBe(unexpected);
  });

  it('verifies a request once, however often it is asked', async () => {
    const { resolver, verifyAccessToken } = resolverWith(null);
    const request = requestWith(`${ACCESS_COOKIE}=token`);
    await resolver.resolve(request);
    await resolver.resolve(request);
    expect(verifyAccessToken).toHaveBeenCalledTimes(1);
  });
});
