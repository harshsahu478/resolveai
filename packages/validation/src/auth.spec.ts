import { describe, expect, it } from 'vitest';
import { emailSchema, newPasswordSchema, signInRequestSchema, signUpRequestSchema, verifyEmailRequestSchema } from './auth.js';

describe('emailSchema', () => {
  it('trims and lowercases before checking', () => {
    expect(emailSchema.parse('  Ana.Silva@Example.COM ')).toBe('ana.silva@example.com');
  });

  it.each(['', 'ana', 'ana@', '@example.com', 'ana silva@example.com', `${'a'.repeat(250)}@example.com`])(
    'rejects %s',
    (email) => {
      expect(emailSchema.safeParse(email).success).toBe(false);
    },
  );
});

describe('newPasswordSchema', () => {
  it('accepts 8 characters and exactly 72 bytes', () => {
    expect(newPasswordSchema.safeParse('12345678').success).toBe(true);
    expect(newPasswordSchema.safeParse('x'.repeat(72)).success).toBe(true);
    expect(newPasswordSchema.safeParse('é'.repeat(36)).success).toBe(true); // 2 bytes each
  });

  it('rejects fewer than 8 characters', () => {
    expect(newPasswordSchema.safeParse('1234567').success).toBe(false);
  });

  it('counts bytes, not characters: 37 two-byte characters (74 bytes) are too long', () => {
    expect(newPasswordSchema.safeParse('x'.repeat(73)).success).toBe(false);
    expect(newPasswordSchema.safeParse('é'.repeat(37)).success).toBe(false);
  });

  it('never puts the password in an error message', () => {
    const password = 'Secret-73-bytes-'.padEnd(73, 'z');
    const result = newPasswordSchema.safeParse(password);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('Secret-73-bytes-');
  });
});

describe('request schemas', () => {
  it('sign-up normalizes the email and rejects unknown keys', () => {
    expect(signUpRequestSchema.parse({ email: 'A@B.CO', password: '12345678' })).toEqual({
      email: 'a@b.co',
      password: '12345678',
    });
    expect(signUpRequestSchema.safeParse({ email: 'a@b.co', password: '12345678', role: 'admin' }).success).toBe(false);
  });

  it('sign-in accepts a short password (a wrong password is a 401, not a 422)', () => {
    expect(signInRequestSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
    expect(signInRequestSchema.safeParse({ email: 'a@b.co', password: '' }).success).toBe(false);
  });

  it('verify-email accepts only the signup type', () => {
    expect(verifyEmailRequestSchema.safeParse({ tokenHash: 'abc', type: 'signup' }).success).toBe(true);
    expect(verifyEmailRequestSchema.safeParse({ tokenHash: 'abc', type: 'recovery' }).success).toBe(false);
    expect(verifyEmailRequestSchema.safeParse({ tokenHash: '', type: 'signup' }).success).toBe(false);
  });
});
