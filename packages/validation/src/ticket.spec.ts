import { describe, expect, it } from 'vitest';
import {
  createTicketMessageRequestSchema,
  createTicketRequestSchema,
  listTicketsQuerySchema,
  staffNoteRequestSchema,
  staffReplyRequestSchema,
  ticketBodySchema,
  ticketCategorySchema,
  ticketIdSchema,
  ticketSubjectSchema,
} from './ticket.js';

// Whitespace JavaScript's trim() removes: spaces, tab, line feed, carriage return, no-break space,
// em space, line separator, BOM.
const WHITESPACE_ONLY = [' ', '   ', '\t', '\n', '\r\n', '\u00a0', '\u2003', '\u2028', '\ufeff', ' \t\n\r\u00a0 '];

describe('ticketSubjectSchema (TKT-1: 1–200 characters)', () => {
  it('trims the value', () => {
    expect(ticketSubjectSchema.parse('  Printer on fire \t')).toBe('Printer on fire');
  });

  it.each(['a', 'x'.repeat(200), '😀'.repeat(200), 'Zażółć gęślą jaźń', 'tab\u00a0inside is a space, not a tab'])(
    'accepts %j-like input of valid length',
    (value) => {
      expect(ticketSubjectSchema.safeParse(value).success).toBe(true);
    },
  );

  it('counts code points, not UTF-16 units', () => {
    expect('😀'.repeat(200)).toHaveLength(400);
    expect(ticketSubjectSchema.safeParse('😀'.repeat(200)).success).toBe(true);
    expect(ticketSubjectSchema.safeParse('😀'.repeat(201)).success).toBe(false);
  });

  it('rejects 201 characters', () => {
    expect(ticketSubjectSchema.safeParse('x'.repeat(201)).success).toBe(false);
  });

  it.each(['', ...WHITESPACE_ONLY])('rejects the empty or whitespace-only value %j', (value) => {
    expect(ticketSubjectSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    ['a tab inside', 'a\tb'],
    ['a newline inside', 'a\nb'],
    ['a carriage return inside', 'a\rb'],
    ['NUL', 'a\u0000b'],
    ['an escape character', 'a\u001bb'],
    ['DEL', 'a\u007fb'],
    ['a C1 control (NEL)', 'a\u0085b'],
  ])('rejects %s', (_name, value) => {
    expect(ticketSubjectSchema.safeParse(value).success).toBe(false);
  });

  it.each([
    ['a lone high surrogate', 'a\ud800b'],
    ['a lone low surrogate', 'a\udc00b'],
    ['a reversed pair', 'a\ude00\ud83db'],
  ])('rejects %s (broken UTF-16)', (_name, value) => {
    expect(ticketSubjectSchema.safeParse(value).success).toBe(false);
  });

  it.each([123, null, undefined, {}, ['x']])('rejects a non-string (%j)', (value) => {
    expect(ticketSubjectSchema.safeParse(value).success).toBe(false);
  });
});

describe('ticketBodySchema (TKT-1: 1–20,000 characters)', () => {
  it('trims the ends and keeps tabs and line breaks inside', () => {
    expect(ticketBodySchema.parse('\n\n  line one\n\tline two\r\nline three  \n')).toBe('line one\n\tline two\r\nline three');
  });

  it('accepts 1 and 20,000 characters, counted as code points', () => {
    expect(ticketBodySchema.safeParse('x').success).toBe(true);
    expect(ticketBodySchema.safeParse('x'.repeat(20_000)).success).toBe(true);
    expect(ticketBodySchema.safeParse('😀'.repeat(20_000)).success).toBe(true);
    expect(ticketBodySchema.safeParse('😀'.repeat(20_001)).success).toBe(false);
    expect(ticketBodySchema.safeParse('x'.repeat(20_001)).success).toBe(false);
  });

  it.each(['', ...WHITESPACE_ONLY])('rejects the empty or whitespace-only value %j', (value) => {
    expect(ticketBodySchema.safeParse(value).success).toBe(false);
  });

  it.each([
    ['NUL', 'a\u0000b'],
    ['a backspace', 'a\u0008b'],
    ['a vertical tab', 'a\u000bb'],
    ['a form feed', 'a\u000cb'],
    ['an escape character', 'a\u001bb'],
    ['DEL', 'a\u007fb'],
    ['a C1 control', 'a\u009fb'],
    ['a lone surrogate', 'a\ud800b'],
  ])('rejects %s', (_name, value) => {
    expect(ticketBodySchema.safeParse(value).success).toBe(false);
  });
});

describe('ticketCategorySchema (optional, at most 100 characters)', () => {
  it('trims, and gives null for absent, null, empty and whitespace-only values', () => {
    expect(ticketCategorySchema.parse('  hardware ')).toBe('hardware');
    for (const value of [undefined, null, '', ...WHITESPACE_ONLY]) {
      expect(ticketCategorySchema.parse(value), JSON.stringify(value)).toBeNull();
    }
  });

  it('accepts 100 characters and rejects 101', () => {
    expect(ticketCategorySchema.safeParse('c'.repeat(100)).success).toBe(true);
    expect(ticketCategorySchema.safeParse('c'.repeat(101)).success).toBe(false);
    expect(ticketCategorySchema.safeParse('😀'.repeat(100)).success).toBe(true);
    expect(ticketCategorySchema.safeParse('😀'.repeat(101)).success).toBe(false);
  });

  it.each(['a\u0000b', 'a\nb', 'a\tb', 'a\ud800b', 123])('rejects %j', (value) => {
    expect(ticketCategorySchema.safeParse(value).success).toBe(false);
  });
});

describe('createTicketRequestSchema', () => {
  const valid = { subject: ' Printer ', body: ' It broke ', category: ' hardware ' };

  it('parses and trims all three fields', () => {
    expect(createTicketRequestSchema.parse(valid)).toEqual({ subject: 'Printer', body: 'It broke', category: 'hardware' });
  });

  it('category may be left out: it comes out as null', () => {
    expect(createTicketRequestSchema.parse({ subject: 's', body: 'b' })).toEqual({ subject: 's', body: 'b', category: null });
  });

  it.each(['status', 'assigneeId', 'requesterId', 'organizationId', 'escalated', 'number', 'visibility', 'id'])(
    'rejects the unknown key %s',
    (key) => {
      expect(createTicketRequestSchema.safeParse({ ...valid, [key]: 'x' }).success).toBe(false);
    },
  );

  it.each([undefined, null, 'text', 42, [], [valid]])('rejects the non-object %j', (value) => {
    expect(createTicketRequestSchema.safeParse(value).success).toBe(false);
  });

  it('rejects a missing subject or body', () => {
    expect(createTicketRequestSchema.safeParse({ body: 'b' }).success).toBe(false);
    expect(createTicketRequestSchema.safeParse({ subject: 's' }).success).toBe(false);
  });
});

describe('createTicketMessageRequestSchema', () => {
  it('takes a body and nothing else', () => {
    expect(createTicketMessageRequestSchema.parse({ body: ' hi ' })).toEqual({ body: 'hi' });
    expect(createTicketMessageRequestSchema.safeParse({ body: 'hi', visibility: 'internal' }).success).toBe(false);
    expect(createTicketMessageRequestSchema.safeParse({ body: 'hi', status: 'resolved' }).success).toBe(false);
    expect(createTicketMessageRequestSchema.safeParse({ body: '  \t\n' }).success).toBe(false);
    expect(createTicketMessageRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('staffReplyRequestSchema (M3-5b, L3)', () => {
  it('takes a body and an optional boolean keepInProgress', () => {
    expect(staffReplyRequestSchema.parse({ body: ' hi ' })).toEqual({ body: 'hi' });
    expect(staffReplyRequestSchema.parse({ body: 'hi', keepInProgress: true })).toEqual({ body: 'hi', keepInProgress: true });
    expect(staffReplyRequestSchema.parse({ body: 'hi', keepInProgress: false })).toEqual({ body: 'hi', keepInProgress: false });
  });

  it.each([
    ['a visibility', { body: 'hi', visibility: 'internal' }],
    ['a status', { body: 'hi', status: 'resolved' }],
    ['an author', { body: 'hi', authorId: 'x' }],
    ['a string keepInProgress', { body: 'hi', keepInProgress: 'true' }],
    ['a numeric keepInProgress', { body: 'hi', keepInProgress: 1 }],
    ['a null keepInProgress', { body: 'hi', keepInProgress: null }],
    ['a whitespace-only body', { body: '  \t\n' }],
    ['a body over 20,000 characters', { body: 'a'.repeat(20_001) }],
    ['no body', { keepInProgress: true }],
    ['no keys at all', {}],
  ])('rejects %s', (_name, input) => {
    expect(staffReplyRequestSchema.safeParse(input).success).toBe(false);
  });
});

describe('staffNoteRequestSchema (M3-5b, TKT-2)', () => {
  it('takes a body and nothing else', () => {
    expect(staffNoteRequestSchema.parse({ body: ' note ' })).toEqual({ body: 'note' });
    expect(staffNoteRequestSchema.safeParse({ body: 'hi', keepInProgress: true }).success).toBe(false);
    expect(staffNoteRequestSchema.safeParse({ body: 'hi', visibility: 'public' }).success).toBe(false);
    expect(staffNoteRequestSchema.safeParse({ body: '' }).success).toBe(false);
    expect(staffNoteRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('listTicketsQuerySchema', () => {
  it('accepts no parameters, and the four statuses', () => {
    expect(listTicketsQuerySchema.parse({})).toEqual({});
    for (const status of ['open', 'in_progress', 'pending_customer', 'resolved']) {
      expect(listTicketsQuerySchema.parse({ status })).toEqual({ status });
    }
  });

  it('turns the limit into a number, from 1 to 100', () => {
    expect(listTicketsQuerySchema.parse({ limit: '25' })).toEqual({ limit: 25 });
    expect(listTicketsQuerySchema.parse({ limit: '100' })).toEqual({ limit: 100 });
    expect(listTicketsQuerySchema.parse({ limit: '1' })).toEqual({ limit: 1 });
  });

  it.each(['0', '-1', '101', '1000', '1.5', 'abc', '', ['1', '2']])('rejects the limit %j', (limit) => {
    expect(listTicketsQuerySchema.safeParse({ limit }).success).toBe(false);
  });

  it.each(['closed', 'OPEN', '', ['open', 'resolved']])('rejects the status %j', (status) => {
    expect(listTicketsQuerySchema.safeParse({ status }).success).toBe(false);
  });

  it('ignores unknown keys, so they cannot change the result', () => {
    expect(listTicketsQuerySchema.parse({ organizationId: 'x', orgSlug: 'other-org', limit: '5' })).toEqual({ limit: 5 });
  });

  it('accepts a cursor string and rejects an empty or very long one', () => {
    expect(listTicketsQuerySchema.parse({ cursor: 'abc' })).toEqual({ cursor: 'abc' });
    expect(listTicketsQuerySchema.safeParse({ cursor: '' }).success).toBe(false);
    expect(listTicketsQuerySchema.safeParse({ cursor: 'x'.repeat(301) }).success).toBe(false);
  });
});

describe('ticketIdSchema', () => {
  it('accepts a UUID and nothing that looks like a reference number', () => {
    expect(ticketIdSchema.safeParse('a0000000-0000-4000-8000-00000000000a').success).toBe(true);
    for (const value of ['', 'RAI-1042', '1', '1042', 'not-a-uuid', '00000000-0000-0000-0000-00000000000g']) {
      expect(ticketIdSchema.safeParse(value).success, value).toBe(false);
    }
  });
});
