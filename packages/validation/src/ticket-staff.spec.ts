import { describe, expect, it } from 'vitest';
import { staffListTicketsQuerySchema, TICKET_QUEUE_VALUES, ticketSearchSchema } from './ticket.js';

describe('ticketSearchSchema (TKT-5)', () => {
  it('trims the term', () => {
    expect(ticketSearchSchema.parse('  printer \t')).toBe('printer');
  });

  it.each(['', ' ', '\t\n', '\u00a0\u2003', ' \t\n\r '])('treats blank input %j as no search', (value) => {
    expect(ticketSearchSchema.parse(value)).toBeUndefined();
  });

  it.each(['100%', 'a_c', 'back\\slash', "' OR 1=1 --", 'x'.repeat(200), '😀'.repeat(200), 'zażółć'])(
    'accepts %j, characters like %, _ and \\ included',
    (value) => {
      expect(ticketSearchSchema.safeParse(value).success).toBe(true);
    },
  );

  it('keeps the characters as they are (the repository escapes them)', () => {
    expect(ticketSearchSchema.parse('100%_\\')).toBe('100%_\\');
  });

  it.each([
    ['201 characters', 'x'.repeat(201)],
    ['201 emoji', '😀'.repeat(201)],
    ['a NUL', 'a\u0000b'],
    ['a newline', 'a\nb'],
    ['a tab', 'a\tb'],
    ['an escape character', 'a\u001bb'],
    ['a C1 control', 'a\u0085b'],
    ['a lone high surrogate', 'a\ud800b'],
    ['a lone low surrogate', 'a\udc00b'],
    ['a number', 5],
    ['an array', ['a']],
  ])('rejects %s', (_name, value) => {
    expect(ticketSearchSchema.safeParse(value).success).toBe(false);
  });
});

describe('staffListTicketsQuerySchema (M3-4)', () => {
  it('lists the four queues of TKT-5', () => {
    expect([...TICKET_QUEUE_VALUES]).toEqual(['mine', 'unassigned', 'escalated', 'all']);
  });

  it.each(TICKET_QUEUE_VALUES)('accepts the %s queue alone', (queue) => {
    expect(staffListTicketsQuerySchema.parse({ queue })).toEqual({ queue });
  });

  it('accepts every parameter together and converts the limit', () => {
    expect(
      staffListTicketsQuerySchema.parse({ queue: 'mine', status: 'open', q: ' foo ', limit: '100', cursor: 'abc' }),
    ).toEqual({ queue: 'mine', status: 'open', q: 'foo', limit: 100, cursor: 'abc' });
  });

  it('a blank q is dropped (no search), not an error', () => {
    const parsed = staffListTicketsQuerySchema.parse({ queue: 'all', q: '   ' });
    expect(parsed.q).toBeUndefined();
  });

  it.each([
    ['no queue', {}],
    ['an empty queue', { queue: '' }],
    ['an unknown queue', { queue: 'everything' }],
    ['a queue in capitals', { queue: 'ALL' }],
    ['an unknown status', { queue: 'all', status: 'closed' }],
    ['limit 0', { queue: 'all', limit: '0' }],
    ['limit 101', { queue: 'all', limit: '101' }],
    ['limit 1.5', { queue: 'all', limit: '1.5' }],
    ['limit abc', { queue: 'all', limit: 'abc' }],
    ['an empty cursor', { queue: 'all', cursor: '' }],
    ['a 301-character cursor', { queue: 'all', cursor: 'x'.repeat(301) }],
    ['a NUL in q', { queue: 'all', q: 'a\u0000b' }],
    ['a 201-character q', { queue: 'all', q: 'x'.repeat(201) }],
  ])('rejects %s', (_name, input) => {
    expect(staffListTicketsQuerySchema.safeParse(input).success).toBe(false);
  });

  it('ignores unknown keys', () => {
    expect(staffListTicketsQuerySchema.parse({ queue: 'all', organizationId: 'x', assigneeId: 'y' })).toEqual({
      queue: 'all',
    });
  });
});
