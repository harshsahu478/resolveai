// Test-only in-memory AuthProvider. Imported only by *.spec.ts files (identity.spec.ts checks it),
// never by a module: tests inject it with overrideProvider(AUTH_PROVIDER).
//
// It mimics the Supabase Auth behaviour the API relies on, and must pass auth-provider.contract.ts
// like the real adapter (M2-5). Where Supabase behaves in a way the API must not rely on, the fake
// is strict and the contract stays silent (see the notes in the contract).
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AccessClaims, AuthProvider, AuthSession } from '../auth-provider.js';

export interface InMemoryAuthProviderOptions {
  /** The clock, so tests can move time forward. */
  now?: () => Date;
  accessTokenTtlSeconds?: number;
  /** Verification links expire after 24 hours (AUTH-1). */
  verificationTtlSeconds?: number;
}

/** A verification email the fake "sent", like a mail catcher would show it. */
export interface SentVerificationEmail {
  readonly to: string;
  readonly tokenHash: string;
}

interface Account {
  readonly authUserId: string;
  readonly passwordDigest: Buffer;
  verified: boolean;
}

/** The same email always gets the same auth user ID, so reruns reuse the same `users` row. */
export function fakeAuthUserId(email: string): string {
  const hex = createHash('sha256').update(`resolveai-fake-auth:${email.toLowerCase()}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const digest = (password: string) => createHash('sha256').update(password).digest();
const token = (prefix: string) => `${prefix}.${randomBytes(24).toString('base64url')}`;

export class InMemoryAuthProvider implements AuthProvider {
  readonly sentEmails: SentVerificationEmail[] = [];

  private readonly now: () => Date;
  private readonly accessTtlMs: number;
  private readonly verificationTtlMs: number;
  private readonly accounts = new Map<string, Account>();
  private readonly verificationTokens = new Map<string, { email: string; expiresAt: number; used: boolean }>();
  private readonly sessions = new Map<string, { authUserId: string; revoked: boolean }>();
  private readonly accessTokens = new Map<string, { sessionId: string; expiresAt: number }>();
  private readonly refreshTokens = new Map<string, { sessionId: string; used: boolean }>();

  constructor(options: InMemoryAuthProviderOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.accessTtlMs = (options.accessTokenTtlSeconds ?? 3600) * 1000;
    this.verificationTtlMs = (options.verificationTtlSeconds ?? 86_400) * 1000;
  }

  /** The newest verification token sent to this email (the mail catcher, for tests). */
  latestVerificationToken(email: string): string | undefined {
    return this.sentEmails.findLast((sent) => sent.to === email.toLowerCase())?.tokenHash;
  }

  /** A verified account with a chosen auth user ID, for example a database fixture user's. */
  seedVerifiedAccount(email: string, password: string, authUserId = fakeAuthUserId(email)): void {
    this.accounts.set(email.toLowerCase(), { authUserId, passwordDigest: digest(password), verified: true });
  }

  verificationEmailCount(email: string): number {
    return this.sentEmails.filter((sent) => sent.to === email.toLowerCase()).length;
  }

  async signUp(email: string, password: string): Promise<void> {
    const key = email.toLowerCase();
    if (this.accounts.has(key)) return; // Like Supabase with confirmation on: no error, no email.
    this.accounts.set(key, { authUserId: fakeAuthUserId(key), passwordDigest: digest(password), verified: false });
    const tokenHash = randomBytes(24).toString('hex');
    this.verificationTokens.set(tokenHash, { email: key, expiresAt: this.time() + this.verificationTtlMs, used: false });
    this.sentEmails.push({ to: key, tokenHash });
  }

  async verifyEmail(tokenHash: string, type: 'signup'): Promise<{ authUserId: string } | 'invalid_token'> {
    const entry = this.verificationTokens.get(tokenHash);
    if (type !== 'signup' || !entry || entry.used || this.time() >= entry.expiresAt) return 'invalid_token';
    entry.used = true;
    const account = this.accounts.get(entry.email)!;
    account.verified = true;
    return { authUserId: account.authUserId };
  }

  async signIn(email: string, password: string): Promise<AuthSession | 'invalid_credentials'> {
    const account = this.accounts.get(email.toLowerCase());
    const given = digest(password);
    const passwordOk = account ? timingSafeEqual(account.passwordDigest, given) : false;
    if (!account || !passwordOk || !account.verified) return 'invalid_credentials';
    const sessionId = randomUUID();
    this.sessions.set(sessionId, { authUserId: account.authUserId, revoked: false });
    return this.issue(sessionId);
  }

  async refresh(refreshToken: string): Promise<AuthSession | 'invalid_token'> {
    const entry = this.refreshTokens.get(refreshToken);
    if (!entry || entry.used || this.sessions.get(entry.sessionId)?.revoked !== false) return 'invalid_token';
    entry.used = true;
    return this.issue(entry.sessionId);
  }

  async signOut(accessToken: string): Promise<void> {
    const entry = this.accessTokens.get(accessToken);
    const session = entry && this.sessions.get(entry.sessionId);
    if (session) session.revoked = true;
  }

  /**
   * Like Supabase, an access token stays valid until it expires, even after sign-out (Supabase
   * verifies JWTs locally). The API clears the cookies on sign-out.
   */
  async verifyAccessToken(accessToken: string): Promise<AccessClaims | null> {
    const entry = this.accessTokens.get(accessToken);
    if (!entry || this.time() >= entry.expiresAt) return null;
    const session = this.sessions.get(entry.sessionId)!;
    const [email, account] = [...this.accounts.entries()].find(([, candidate]) => candidate.authUserId === session.authUserId)!;
    return { authUserId: session.authUserId, sessionId: entry.sessionId, emailVerified: account.verified, email };
  }

  private issue(sessionId: string): AuthSession {
    const expiresAt = this.time() + this.accessTtlMs;
    const accessToken = token('fake-at');
    const refreshToken = token('fake-rt');
    this.accessTokens.set(accessToken, { sessionId, expiresAt });
    this.refreshTokens.set(refreshToken, { sessionId, used: false });
    return {
      accessToken,
      refreshToken,
      accessTokenExpiresAt: new Date(expiresAt),
      sessionId,
      authUserId: this.sessions.get(sessionId)!.authUserId,
    };
  }

  private time(): number {
    return this.now().getTime();
  }
}
