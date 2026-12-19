import { randomUUID } from 'node:crypto';
import { authProviderContract } from './auth-provider.contract.js';
import { fakeAuthUserId, InMemoryAuthProvider } from './in-memory-auth-provider.js';

authProviderContract('InMemoryAuthProvider', async () => {
  const provider = new InMemoryAuthProvider();
  return {
    provider,
    uniqueEmail: () => `contract-${randomUUID()}@example.test`,
    readVerificationToken: async (email) => {
      const tokenHash = provider.latestVerificationToken(email);
      if (!tokenHash) throw new Error('no verification email');
      return tokenHash;
    },
    verificationEmailCount: async (email) => provider.verificationEmailCount(email),
  };
});

// Fake-only: behaviour that needs a controllable clock, or that is specific to the fake.
describe('InMemoryAuthProvider (fake-only)', () => {
  const PASSWORD = 'correct horse battery staple';

  function withClock(start = Date.UTC(2026, 0, 1)) {
    let now = start;
    const provider = new InMemoryAuthProvider({ now: () => new Date(now) });
    return { provider, advance: (seconds: number) => (now += seconds * 1000) };
  }

  it('a verification link works until just before 24 hours, and not at 24 hours (AUTH-1)', async () => {
    const { provider, advance } = withClock();
    await provider.signUp('early@example.test', PASSWORD);
    await provider.signUp('late@example.test', PASSWORD);
    advance(86_399);
    expect(await provider.verifyEmail(provider.latestVerificationToken('early@example.test')!, 'signup')).not.toBe(
      'invalid_token',
    );
    advance(1);
    expect(await provider.verifyEmail(provider.latestVerificationToken('late@example.test')!, 'signup')).toBe(
      'invalid_token',
    );
  });

  it('an access token stops verifying when it expires', async () => {
    const { provider, advance } = withClock();
    await provider.signUp('a@example.test', PASSWORD);
    await provider.verifyEmail(provider.latestVerificationToken('a@example.test')!, 'signup');
    const session = await provider.signIn('a@example.test', PASSWORD);
    if (session === 'invalid_credentials') throw new Error('sign-in failed');
    advance(3599);
    expect(await provider.verifyAccessToken(session.accessToken)).not.toBeNull();
    advance(1);
    expect(await provider.verifyAccessToken(session.accessToken)).toBeNull();
  });

  it('derives the same auth user ID from the same email, in any case', () => {
    expect(fakeAuthUserId('Ana@Example.test')).toBe(fakeAuthUserId('ana@example.test'));
    expect(fakeAuthUserId('ana@example.test')).not.toBe(fakeAuthUserId('bo@example.test'));
    expect(fakeAuthUserId('ana@example.test')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
