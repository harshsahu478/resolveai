import { describe, expect, it } from 'vitest';
import {
  createOrganizationRequestSchema,
  newOrganizationSlugSchema,
  organizationSlugSchema,
  RESERVED_ORGANIZATION_SLUGS,
} from './organization.js';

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

  it('still accepts reserved slugs: they are only refused for new organizations', () => {
    expect(organizationSlugSchema.safeParse('admin').success).toBe(true);
  });
});

describe('newOrganizationSlugSchema', () => {
  it('holds exactly the approved reserved slugs', () => {
    expect([...RESERVED_ORGANIZATION_SLUGS].sort()).toEqual(
      [
        'admin', 'api', 'app', 'auth', 'docs', 'health', 'help', 'login', 'new', 'portal', 'resolveai',
        'settings', 'signup', 'status', 'support', 'www',
      ].sort(),
    );
  });

  it.each([...RESERVED_ORGANIZATION_SLUGS])('rejects the reserved slug %s', (slug) => {
    const result = newOrganizationSlugSchema.safeParse(slug);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('This slug is reserved');
  });

  it('accepts slugs that only contain a reserved word', () => {
    expect(newOrganizationSlugSchema.safeParse('acme-support').success).toBe(true);
    expect(newOrganizationSlugSchema.safeParse('admins').success).toBe(true);
  });

  it('still applies the slug format', () => {
    expect(newOrganizationSlugSchema.safeParse('Acme').success).toBe(false);
  });
});

describe('createOrganizationRequestSchema', () => {
  it('trims the name', () => {
    expect(createOrganizationRequestSchema.parse({ name: '  Acme Support ', slug: 'acme' })).toEqual({
      name: 'Acme Support',
      slug: 'acme',
    });
  });

  it.each([
    ['a blank name', { name: '   ', slug: 'acme' }],
    ['a name over 100 characters', { name: 'x'.repeat(101), slug: 'acme' }],
    ['a reserved slug', { name: 'Acme', slug: 'portal' }],
    ['a missing slug', { name: 'Acme' }],
    ['an unknown key', { name: 'Acme', slug: 'acme', ownerId: 'someone' }],
  ])('rejects %s', (_case, body) => {
    expect(createOrganizationRequestSchema.safeParse(body).success).toBe(false);
  });
});
