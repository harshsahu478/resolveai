import type { TicketMessageRecord, TicketRecord } from '@resolveai/database';
import { formatReference, toCustomerTicketMessage, toCustomerTicketSummary } from './ticket-views.js';

const MEMBERSHIP = 'e0000000-0000-4000-8000-0000000000e5';
const STAFF = 'e0000000-0000-4000-8000-0000000000e1';

// Every column of the row, with values that must never reach a customer.
const ticket: TicketRecord = {
  id: 'f0000000-0000-4000-8000-000000000001',
  organizationId: 'a0000000-0000-4000-8000-00000000000a',
  number: 1042,
  subject: 'Printer on fire',
  category: 'hardware',
  status: 'pending_customer',
  requesterId: MEMBERSHIP,
  assigneeId: STAFF,
  escalated: true,
  firstResponseAt: new Date('2026-12-19T10:00:00.000Z'),
  resolvedAt: new Date('2026-12-19T11:00:00.000Z'),
  createdAt: new Date('2026-12-19T09:00:00.123Z'),
  updatedAt: new Date('2026-12-19T09:30:00.456Z'),
};

const message = (overrides: Partial<TicketMessageRecord> = {}): TicketMessageRecord => ({
  id: 'f0000000-0000-4000-8000-000000000002',
  organizationId: ticket.organizationId,
  ticketId: ticket.id,
  authorId: MEMBERSHIP,
  visibility: 'public',
  body: 'hello',
  createdAt: new Date('2026-12-19T09:00:01.000Z'),
  ...overrides,
});

describe('toCustomerTicketSummary (TKT-2, CUS-3)', () => {
  it('has exactly the fields a customer may see', () => {
    expect(toCustomerTicketSummary(ticket)).toEqual({
      id: ticket.id,
      reference: 'RAI-1042',
      subject: 'Printer on fire',
      category: 'hardware',
      status: 'pending_customer',
      createdAt: '2026-12-19T09:00:00.123Z',
      updatedAt: '2026-12-19T09:30:00.456Z',
    });
  });

  it('leaves out the assignee, the escalation flag, the requester, the organization, the raw number and the timestamps of the lifecycle', () => {
    const view = toCustomerTicketSummary(ticket) as unknown as Record<string, unknown>;
    for (const field of ['assigneeId', 'escalated', 'requesterId', 'organizationId', 'number', 'firstResponseAt', 'resolvedAt']) {
      expect(view, field).not.toHaveProperty(field);
    }
    expect(JSON.stringify(view)).not.toContain(STAFF);
  });

  it('is not changed by a column added to the row later: only the named fields are copied', () => {
    const wider = { ...ticket, internalNote: 'SECRET' } as TicketRecord;
    expect(JSON.stringify(toCustomerTicketSummary(wider))).not.toContain('SECRET');
  });

  it('keeps a null category', () => {
    expect(toCustomerTicketSummary({ ...ticket, category: null }).category).toBeNull();
  });
});

describe('toCustomerTicketMessage', () => {
  it("shows the caller's own message as 'you' and anyone else's as 'support', with no IDs of people", () => {
    expect(toCustomerTicketMessage(message(), MEMBERSHIP)).toEqual({
      id: 'f0000000-0000-4000-8000-000000000002',
      body: 'hello',
      author: 'you',
      createdAt: '2026-12-19T09:00:01.000Z',
    });
    const fromStaff = toCustomerTicketMessage(message({ authorId: STAFF }), MEMBERSHIP);
    expect(fromStaff.author).toBe('support');
    expect(JSON.stringify(fromStaff)).not.toContain(STAFF);
    expect(Object.keys(fromStaff).sort()).toEqual(['author', 'body', 'createdAt', 'id']);
  });

  it('refuses an internal note: that would be a bug upstream, so it fails instead of leaking', () => {
    expect(() => toCustomerTicketMessage(message({ visibility: 'internal', body: 'SECRET' }), MEMBERSHIP)).toThrow(
      /internal message/,
    );
  });
});

describe('formatReference', () => {
  it('prefixes the number with RAI-', () => {
    expect(formatReference(1)).toBe('RAI-1');
    expect(formatReference(1042)).toBe('RAI-1042');
  });
});
