// The membership email normalizer (M3-5a-2). No database needed.
import { describe, expect, it } from 'vitest';
import { normalizeMembershipEmail } from './membership-email.js';

describe('normalizeMembershipEmail', () => {
  it('trims and lowercases a good address', () => {
    expect(normalizeMembershipEmail('  Sam@Mail.COM ')).toBe('sam@mail.com');
    expect(normalizeMembershipEmail('sam@mail.com')).toBe('sam@mail.com');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty', ''],
    ['too short', 'a@'],
    ['no @', 'sam.mail.com'],
    ['nothing before the @', '@mail.com'],
    ['nothing after the @', 'sam@'],
    ['two @', 'a@b@c.com'],
    ['inner space', 'a b@x.com'],
    ['a tab', 'a\tb@x.com'],
    ['a newline', 'a\n@x.com'],
    ['non-ASCII', 'sám@mail.com'],
    ['a zero-width space', 'sam\u200b@mail.com'],
    ['a control character', 'sam\u0000@mail.com'],
    ['too long', `${'a'.repeat(250)}@x.co`],
  ])('stores null for %s', (_name, value) => {
    expect(normalizeMembershipEmail(value as string | null | undefined)).toBeNull();
  });

  it('accepts exactly 254 characters and refuses 255', () => {
    const at254 = `${'a'.repeat(254 - '@x.co'.length)}@x.co`;
    expect(at254).toHaveLength(254);
    expect(normalizeMembershipEmail(at254)).toBe(at254);
    expect(normalizeMembershipEmail(`a${at254}`)).toBeNull();
  });
});
