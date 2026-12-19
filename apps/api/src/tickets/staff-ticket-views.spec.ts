import type { TicketMessageRecord, TicketRecord } from '@resolveai/database';
import {
  toPostedStaffMessage,
  toStaffTicketDetailTicket,
  toStaffTicketMessage,
  toStaffTicketSummary,
} from './staff-ticket-views.js';

const CALLER = 'e0000000-0000-4000-8000-0000000000e1';
const OTHER_STAFF = 'e0000000-0000-4000-8000-0000000000e3';
const REQUESTER = 'e0000000-0000-4000-8000-0000000000e5';
const EMAILS = new Map<string, string | null>([
  [REQUESTER, 'customer@example.test'],
  [OTHER_STAFF, 'agent@example.test'],
  [CALLER, null],
]);

const ticket = (overrides: Partial<TicketRecord> = {}): TicketRecord => ({
  id: 'f0000000-0000-4000-8000-000000000001',
  organizationId: 'a0000000-0000-4000-8000-00000000000a',
  number: 1042,
  subject: 'Printer on fire',
  category: 'hardware',
  status: 'in_progress',
  requesterId: REQUESTER,
  assigneeId: OTHER_STAFF,
  escalated: true,
  firstResponseAt: new Date('2026-12-19T10:00:00.000Z'),
  resolvedAt: null,
  createdAt: new Date('2026-12-19T09:00:00.123Z'),
  updatedAt: new Date('2026-12-19T09:30:00.456Z'),
  ...overrides,
});

const message = (overrides: Partial<TicketMessageRecord> = {}): TicketMessageRecord => ({
  id: 'f0000000-0000-4000-8000-000000000002',
  organizationId: 'a0000000-0000-4000-8000-00000000000a',
  ticketId: 'f0000000-0000-4000-8000-000000000001',
  authorId: REQUESTER,
  visibility: 'public',
  body: 'hello',
  createdAt: new Date('2026-12-19T09:00:01.000Z'),
  ...overrides,
});

describe('toStaffTicketSummary (M3-4)', () => {
  it('has exactly the fields staff may see in a queue', () => {
    expect(toStaffTicketSummary(ticket(), CALLER, EMAILS)).toEqual({
      id: 'f0000000-0000-4000-8000-000000000001',
      reference: 'RAI-1042',
      subject: 'Printer on fire',
      category: 'hardware',
      status: 'in_progress',
      escalated: true,
      assignment: 'other',
      requester: { email: 'customer@example.test' },
      assignee: { email: 'agent@example.test' },
      createdAt: '2026-12-19T09:00:00.123Z',
      updatedAt: '2026-12-19T09:30:00.456Z',
    });
  });

  it('shows assignment relative to the caller and never sends a membership ID', () => {
    expect(toStaffTicketSummary(ticket({ assigneeId: null }), CALLER, EMAILS).assignment).toBe('unassigned');
    expect(toStaffTicketSummary(ticket({ assigneeId: CALLER }), CALLER, EMAILS).assignment).toBe('you');
    expect(toStaffTicketSummary(ticket({ assigneeId: OTHER_STAFF }), CALLER, EMAILS).assignment).toBe('other');
    const json = JSON.stringify(toStaffTicketSummary(ticket({ assigneeId: CALLER }), CALLER, EMAILS));
    for (const id of [CALLER, OTHER_STAFF, REQUESTER, 'a0000000-0000-4000-8000-00000000000a']) {
      expect(json).not.toContain(id);
    }
  });

  it('does not pass along a column it does not name (a row widened later stays internal)', () => {
    const widened = { ...ticket(), priority: 'urgent', secret: 'x' } as TicketRecord;
    expect(Object.keys(toStaffTicketSummary(widened, CALLER, EMAILS)).sort()).toEqual([
      'assignee',
      'assignment',
      'category',
      'createdAt',
      'escalated',
      'id',
      'reference',
      'requester',
      'status',
      'subject',
      'updatedAt',
    ]);
  });

  it('labels people by email only: null for an unknown email, null assignee when unassigned', () => {
    const unknown = toStaffTicketSummary(ticket({ assigneeId: CALLER }), CALLER, EMAILS);
    expect(unknown.assignee).toEqual({ email: null });
    expect(toStaffTicketSummary(ticket({ assigneeId: null }), CALLER, EMAILS).assignee).toBeNull();
    expect(toStaffTicketSummary(ticket(), CALLER, new Map()).requester).toEqual({ email: null });
  });

  it('never sends a membership ID next to an email', () => {
    const json = JSON.stringify(toStaffTicketSummary(ticket(), CALLER, EMAILS));
    for (const id of [CALLER, OTHER_STAFF, REQUESTER]) expect(json).not.toContain(id);
  });
});

describe('toStaffTicketDetailTicket', () => {
  it('adds only the two SLA timestamps', () => {
    const detail = toStaffTicketDetailTicket(ticket({ resolvedAt: new Date('2026-12-19T11:00:00.000Z') }), CALLER, EMAILS);
    expect(detail.firstResponseAt).toBe('2026-12-19T10:00:00.000Z');
    expect(detail.resolvedAt).toBe('2026-12-19T11:00:00.000Z');
    expect(Object.keys(detail).sort()).toEqual([
      'assignee',
      'assignment',
      'category',
      'createdAt',
      'escalated',
      'firstResponseAt',
      'id',
      'reference',
      'requester',
      'resolvedAt',
      'status',
      'subject',
      'updatedAt',
    ]);
  });

  it('shows null for timestamps not set yet', () => {
    const detail = toStaffTicketDetailTicket(ticket({ firstResponseAt: null }), CALLER, EMAILS);
    expect(detail.firstResponseAt).toBeNull();
    expect(detail.resolvedAt).toBeNull();
  });
});

describe('toStaffTicketMessage (TKT-2)', () => {
  it('has exactly the fields staff may see, and no author ID', () => {
    const view = toStaffTicketMessage(message(), REQUESTER, CALLER);
    expect(view).toEqual({
      id: 'f0000000-0000-4000-8000-000000000002',
      body: 'hello',
      visibility: 'public',
      author: 'customer',
      isYou: false,
      createdAt: '2026-12-19T09:00:01.000Z',
    });
    expect(JSON.stringify(view)).not.toContain(REQUESTER);
  });

  it('keeps internal notes, marked internal, and tells the requester from staff', () => {
    const note = toStaffTicketMessage(message({ authorId: OTHER_STAFF, visibility: 'internal' }), REQUESTER, CALLER);
    expect(note).toMatchObject({ visibility: 'internal', author: 'staff', isYou: false });
    const mine = toStaffTicketMessage(message({ authorId: CALLER, visibility: 'public' }), REQUESTER, CALLER);
    expect(mine).toMatchObject({ visibility: 'public', author: 'staff', isYou: true });
  });
});

describe('toPostedStaffMessage (M3-5b)', () => {
  it('is the caller\'s own message: author staff, isYou true, exactly the staff message keys, no person ID', () => {
    const view = toPostedStaffMessage({ id: 'f0000000-0000-4000-8000-000000000009', createdAt: new Date('2026-12-19T10:00:00.789Z') }, 'text', 'internal');
    expect(view).toEqual({
      id: 'f0000000-0000-4000-8000-000000000009',
      body: 'text',
      visibility: 'internal',
      author: 'staff',
      isYou: true,
      createdAt: '2026-12-19T10:00:00.789Z',
    });
    expect(Object.keys(view).sort()).toEqual(Object.keys(toStaffTicketMessage(message(), REQUESTER, CALLER)).sort());
  });
});
