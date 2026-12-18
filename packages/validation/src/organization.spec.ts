import { describe, expect, it } from 'vitest';
import { organizationSlugSchema } from './organization.js';

// The same cases as the database check tests I5/I6 (identity-schema.integration.spec.ts).
// If one side changes, change both.
describe('organizationSlugSchema', () => {
  it.each(['abc', 'acme-support', 'a1-b2-c3', 'x'.repeat(63)])('accepts the slug %s', (slug) => {
    expect(organizationSlugSchema.safeParse(slug).success).toBe(true);
  });

  it.each([
    ['uppercase letters', 'Acme'],
    ['fewer than 3 characters', 'ab'],
    ['more than 63 characters', 'x'.repeat(64)],
    ['a leading hyphen', '-acme'],
    ['a trailing hyphen', 'acme-'],
    ['two hyphens in a row', 'ac--me'],
    ['a space', 'ac me'],
    ['an underscore', 'ac_me'],
  ])('rejects a slug with %s', (_reason, slug) => {
    expect(organizationSlugSchema.safeParse(slug).success).toBe(false);
  });

  it('rejects values that are not strings', () => {
    expect(organizationSlugSchema.safeParse(undefined).success).toBe(false);
    expect(organizationSlugSchema.safeParse(123).success).toBe(false);
  });
});
