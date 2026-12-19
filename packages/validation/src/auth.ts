import { z } from 'zod';

/**
 * An email address, trimmed and lowercased before it is checked, so `" Ana@Example.com "` and
 * `"ana@example.com"` are the same account. 254 characters is the practical maximum (RFC 5321).
 */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address').max(254, 'Must be at most 254 characters'));

const utf8 = new TextEncoder();

/**
 * A new password. At least 8 characters; at most 72 **bytes**, because Supabase Auth stores bcrypt
 * hashes (ARCHITECTURE §6.3) and bcrypt silently ignores everything after byte 72. Bytes are
 * counted with TextEncoder so the same rule works in the browser. Messages never include the value.
 */
export const newPasswordSchema = z
  .string()
  .min(8, 'Must be at least 8 characters')
  .refine((value) => utf8.encode(value).length <= 72, 'Must be at most 72 bytes');

/** POST /api/v1/auth/sign-up (AUTH-1). */
export const signUpRequestSchema = z.strictObject({ email: emailSchema, password: newPasswordSchema });
export type SignUpRequest = z.infer<typeof signUpRequestSchema>;

/**
 * POST /api/v1/auth/sign-in. The password is only bounded, not checked against the sign-up rules:
 * a wrong password is a 401 like any other, never a 422 that hints at the rules.
 */
export const signInRequestSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, 'Required').max(1024, 'Must be at most 1024 characters'),
});
export type SignInRequest = z.infer<typeof signInRequestSchema>;

/** POST /api/v1/auth/verify-email: the `token_hash` and `type` from the verification link. */
export const verifyEmailRequestSchema = z.strictObject({
  tokenHash: z.string().min(1, 'Required').max(1024, 'Must be at most 1024 characters'),
  type: z.literal('signup'),
});
export type VerifyEmailRequest = z.infer<typeof verifyEmailRequestSchema>;
