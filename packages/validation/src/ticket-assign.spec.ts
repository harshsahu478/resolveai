import { describe, expect, it } from 'vitest';
import { assignTicketRequestSchema } from './ticket.js';

const ID = 'e0000000-0000-4000-8000-0000000000e1';

describe('assignTicketRequestSchema (M3-5a, TKT-4)', () => {
  it('accepts a membership ID', () => {
    expect(assignTicketRequestSchema.parse({ assigneeId: ID })).toEqual({ assigneeId: ID });
  });

  it.each([
    ['no body fields', {}],
    ['a missing assigneeId', { other: ID }],
    ['null', { assigneeId: null }],
    ['an empty string', { assigneeId: '' }],
    ['a reference number', { assigneeId: 'RAI-1' }],
    ['a number', { assigneeId: 1 }],
    ['an array', { assigneeId: [ID] }],
    ['a UUID with extra characters', { assigneeId: `${ID} ` }],
    ['junk', { assigneeId: "' or 1=1 --" }],
    ['a body that is not an object', ID],
    ['an array body', [ID]],
  ])('rejects %s', (_name, input) => {
    expect(assignTicketRequestSchema.safeParse(input).success).toBe(false);
  });

  it.each(['status', 'escalated', 'requesterId', 'organizationId', 'assignee', 'role'])(
    'rejects an extra key (%s): nothing but the assignee may ride along',
    (key) => {
      expect(assignTicketRequestSchema.safeParse({ assigneeId: ID, [key]: 'x' }).success).toBe(false);
    },
  );
});
