// The AuthProvider contract: behaviour the API relies on, checked against every implementation.
// Run now against the in-memory fake (in-memory-auth-provider.spec.ts) and, in M2-5, against the
// Supabase adapter and the local mail catcher. Not a *.spec.ts file itself, so Vitest collects it
// only through those callers.
//
// Deliberately NOT in the contract (implementations may differ, and the API must not rely on it):
// - whether an access token still verifies after sign-out (Supabase: yes, until it expires);
// - whether a refresh token can be reused once (Supabase allows reuse within a short interval);
// - expiry times, which need a controllable clock (fake-only tests cover the 24 h link expiry).
// The M2-5 adapter must also make sure verifyEmail leaves no session behind: Supabase's verifyOtp
// creates one, and the port promises none.
import { describe, expect, it } from 'vitest';
import type { AuthProvider, AuthSession } from '../auth-provider.js';

export interface AuthProviderContractSetup {
  provider: AuthProvider;
  /** A fresh, lowercase email no earlier test used. */
  uniqueEmail(): string;
  /** The newest verification token sent to the email (from the mail catcher). */
  readVerificationToken(email: string): Promise<string>;
  verificationEmailCount(email: string): Promise<number>;
}

const PASSWORD = 'correct horse battery staple';

export function authProviderContract(name: string, setup: () => Promise<AuthProviderContractSetup>): void {
  describe(`AuthProvider contract: ${name}`, () => {
    async function verifiedAccount() {
      const context = await setup();
      const email = context.uniqueEmail();
      await context.provider.signUp(email, PASSWORD);
      const verified = await context.provider.verifyEmail(await context.readVerificationToken(email), 'signup');
      if (verified === 'invalid_token') throw new Error('setup: verification failed');
      return { ...context, email, authUserId: verified.authUserId };
    }

    async function signedIn() {
      const account = await verifiedAccount();
      const session = await account.provider.signIn(account.email, PASSWORD);
      if (session === 'invalid_credentials') throw new Error('setup: sign-in failed');
      return { ...account, session };
    }

    describe('sign-up and verification (AUTH-1)', () => {
      it('sign-up sends one verification email, and verifying returns only the auth user ID, no session', async () => {
        const { provider, uniqueEmail, readVerificationToken, verificationEmailCount } = await setup();
        const email = uniqueEmail();
        await expect(provider.signUp(email, PASSWORD)).resolves.toBeUndefined();
        expect(await verificationEmailCount(email)).toBe(1);

        const result = await provider.verifyEmail(await readVerificationToken(email), 'signup');
        expect(result).toEqual({ authUserId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      });

      it('a verification token works only once', async () => {
        const { provider, uniqueEmail, readVerificationToken } = await setup();
        const email = uniqueEmail();
        await provider.signUp(email, PASSWORD);
        const tokenHash = await readVerificationToken(email);
        expect(await provider.verifyEmail(tokenHash, 'signup')).not.toBe('invalid_token');
        expect(await provider.verifyEmail(tokenHash, 'signup')).toBe('invalid_token');
      });

      it('an unknown verification token is rejected', async () => {
        const { provider } = await setup();
        expect(await provider.verifyEmail('not-a-real-token-hash', 'signup')).toBe('invalid_token');
      });

      it('signing up an existing email succeeds silently and sends no second email', async () => {
        const { provider, email, verificationEmailCount } = await verifiedAccount();
        await expect(provider.signUp(email, 'a different password')).resolves.toBeUndefined();
        expect(await verificationEmailCount(email)).toBe(1);
      });
    });

    describe('sign-in', () => {
      it('an unverified account cannot sign in, even with the right password', async () => {
        const { provider, uniqueEmail } = await setup();
        const email = uniqueEmail();
        await provider.signUp(email, PASSWORD);
        expect(await provider.signIn(email, PASSWORD)).toBe('invalid_credentials');
      });

      it('a verified account signs in, and its access token proves who it is', async () => {
        const { provider, session, authUserId, email } = await signedIn();
        expect(session.authUserId).toBe(authUserId);
        expect(session.accessTokenExpiresAt.getTime()).toBeGreaterThan(Date.now());
        expect(await provider.verifyAccessToken(session.accessToken)).toEqual({
          authUserId,
          sessionId: session.sessionId,
          emailVerified: true,
          email,
        });
      });

      it('a wrong password and an unknown email give the same result', async () => {
        const { provider, email, uniqueEmail } = await verifiedAccount();
        expect(await provider.signIn(email, 'wrong password')).toBe('invalid_credentials');
        expect(await provider.signIn(uniqueEmail(), PASSWORD)).toBe('invalid_credentials');
      });

      it('two sign-ins are two sessions', async () => {
        const { provider, email, session } = await signedIn();
        const second = (await provider.signIn(email, PASSWORD)) as AuthSession;
        expect(second.sessionId).not.toBe(session.sessionId);
      });
    });

    describe('tokens', () => {
      it('garbage and tampered access tokens are rejected', async () => {
        const { provider, session } = await signedIn();
        const last = session.accessToken.at(-1) === 'A' ? 'B' : 'A';
        expect(await provider.verifyAccessToken('garbage')).toBeNull();
        expect(await provider.verifyAccessToken(`${session.accessToken.slice(0, -1)}${last}`)).toBeNull();
        expect(await provider.verifyAccessToken(session.refreshToken)).toBeNull();
      });

      it('refresh gives new tokens for the same session (the CSRF token stays valid)', async () => {
        const { provider, session } = await signedIn();
        const refreshed = await provider.refresh(session.refreshToken);
        if (refreshed === 'invalid_token') throw new Error('refresh failed');
        expect(refreshed.sessionId).toBe(session.sessionId);
        expect(refreshed.accessToken).not.toBe(session.accessToken);
        expect(refreshed.refreshToken).not.toBe(session.refreshToken);
        expect((await provider.verifyAccessToken(refreshed.accessToken))?.sessionId).toBe(session.sessionId);
      });

      it('a garbage refresh token is rejected', async () => {
        const { provider } = await setup();
        expect(await provider.refresh('garbage')).toBe('invalid_token');
      });

      it('after sign-out, the session can no longer be refreshed', async () => {
        const { provider, session } = await signedIn();
        await provider.signOut(session.accessToken);
        expect(await provider.refresh(session.refreshToken)).toBe('invalid_token');
      });
    });
  });
}
