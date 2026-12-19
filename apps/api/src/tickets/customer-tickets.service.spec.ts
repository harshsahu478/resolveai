// The service's error mapping and the use of the domain, with the database layer replaced by mocks
// (the real behaviour against PostgreSQL is in customer-tickets.integration.spec.ts).
import { ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  addTicketMessage,
  createTicket,
  type Database,
  getTicketForRequester,
  InvalidTicketCursorError,
  listTicketsForRequester,
  saveTicketChange,
  TenantContextError,
  type TenantTransaction,
  type TicketRecord,
  withOrganizationContext,
} from '@resolveai/database';
import type { MockedFunction } from 'vitest';
import type { RequestTenant } from '../tenancy/request-tenant.js';
import { CustomerTicketsService } from './customer-tickets.service.js';

vi.mock('@resolveai/database', async (importOriginal) => {
  const original = await importOriginal<typeof import('@resolveai/database')>();
  return {
    ...original,
    withOrganizationContext: vi.fn(),
    createTicket: vi.fn(),
    listTicketsForRequester: vi.fn(),
    getTicketForRequester: vi.fn(),
    addTicketMessage: vi.fn(),
    saveTicketChange: vi.fn(),
  };
});

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'c0000000-0000-4000-8000-0000000000c4';
const MEMBERSHIP = 'e0000000-0000-4000-8000-0000000000e5';
const STAFF = 'e0000000-0000-4000-8000-0000000000e1';
const TICKET = 'f0000000-0000-4000-8000-000000000001';

const tenant: RequestTenant = {
  organization: { id: ORG, name: 'Org A', slug: 'org-a-zz' },
  membership: { id: MEMBERSHIP, role: 'customer' },
  userId: USER,
};

const record = (overrides: Partial<TicketRecord> = {}): TicketRecord => ({
  id: TICKET,
  organizationId: ORG,
  number: 7,
  subject: 'Subject',
  category: null,
  status: 'open',
  requesterId: MEMBERSHIP,
  assigneeId: null,
  escalated: false,
  firstResponseAt: null,
  resolvedAt: null,
  createdAt: new Date('2026-12-19T09:00:00.000Z'),
  updatedAt: new Date('2026-12-19T09:00:00.000Z'),
  ...overrides,
});

const tx = {} as TenantTransaction;
const asMock = <T extends (...args: never[]) => unknown>(fn: T) => fn as unknown as MockedFunction<T>;

/** Runs the callback with a verified membership of the given role, like withOrganizationContext does. */
function membershipIs(role: 'customer' | 'agent' | 'admin') {
  asMock(withOrganizationContext).mockImplementation((async (_database: Database, _context: unknown, work: (t: TenantTransaction, m: unknown) => unknown) =>
    work(tx, { id: MEMBERSHIP, role })) as never);
}

describe('CustomerTicketsService', () => {
  const service = new CustomerTicketsService({} as Database);

  beforeEach(() => {
    vi.clearAllMocks();
    membershipIs('customer');
  });

  describe('opening the organization context', () => {
    it('a membership that ended after the guard is a 404, like any non-member', async () => {
      asMock(withOrganizationContext).mockRejectedValue(new TenantContextError('no_active_membership'));
      await expect(service.list(tenant, {})).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.get(tenant, TICKET)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.create(tenant, { subject: 's', body: 'b', category: null }, undefined)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.reply(tenant, TICKET, { body: 'b' }, undefined)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('any other context failure is not hidden as a 404', async () => {
      asMock(withOrganizationContext).mockRejectedValue(new TenantContextError('invalid_user_id'));
      await expect(service.list(tenant, {})).rejects.toBeInstanceOf(TenantContextError);
    });

    it('a staff membership is 403 and no ticket function runs', async () => {
      membershipIs('agent');
      await expect(service.list(tenant, {})).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.reply(tenant, TICKET, { body: 'b' }, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      expect(listTicketsForRequester).not.toHaveBeenCalled();
      expect(getTicketForRequester).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it("stores the ticket for the caller's own membership, with the user as the audit actor", async () => {
      asMock(createTicket).mockResolvedValue({ ticket: record(), messageId: 'm1' });
      const result = await service.create(tenant, { subject: 'Subject', body: 'Body', category: 'hw' }, '203.0.113.9');
      expect(createTicket).toHaveBeenCalledWith(tx, {
        requesterMembershipId: MEMBERSHIP,
        subject: 'Subject',
        body: 'Body',
        category: 'hw',
        actor: { type: 'user', userId: USER },
        ip: '203.0.113.9',
      });
      expect(result.ticket).toMatchObject({ id: TICKET, reference: 'RAI-7', status: 'open' });
    });
  });

  describe('list', () => {
    it('passes the status, cursor and limit on and maps the page', async () => {
      asMock(listTicketsForRequester).mockResolvedValue({ items: [record()], nextCursor: 'next' });
      const page = await service.list(tenant, { status: 'open', limit: 5, cursor: 'c' });
      expect(listTicketsForRequester).toHaveBeenCalledWith(tx, MEMBERSHIP, { status: 'open', limit: 5, cursor: 'c' });
      expect(page.nextCursor).toBe('next');
      expect(page.items.map((item) => item.reference)).toEqual(['RAI-7']);
    });

    it('a cursor this API did not issue is 422', async () => {
      asMock(listTicketsForRequester).mockRejectedValue(new InvalidTicketCursorError());
      await expect(service.list(tenant, { cursor: 'junk' })).rejects.toBeInstanceOf(UnprocessableEntityException);
    });
  });

  describe('reply', () => {
    const saved = (status: TicketRecord['status']) => ({ outcome: 'saved' as const, ticket: record({ status }) });

    it('an unknown or not-own ticket is 404 and nothing is written', async () => {
      asMock(getTicketForRequester).mockResolvedValue(undefined);
      await expect(service.reply(tenant, TICKET, { body: 'b' }, undefined)).rejects.toBeInstanceOf(NotFoundException);
      expect(addTicketMessage).not.toHaveBeenCalled();
      expect(saveTicketChange).not.toHaveBeenCalled();
    });

    it('locks the ticket of the caller, then stores a public message authored by the caller', async () => {
      asMock(getTicketForRequester).mockResolvedValue(record({ status: 'open' }));
      asMock(addTicketMessage).mockResolvedValue({ id: 'm2', createdAt: new Date('2026-12-19T09:05:00.000Z') });
      asMock(saveTicketChange).mockResolvedValue(saved('open'));
      const result = await service.reply(tenant, TICKET, { body: 'Thanks' }, undefined);
      expect(getTicketForRequester).toHaveBeenCalledWith(tx, TICKET, MEMBERSHIP, { lock: true });
      expect(addTicketMessage).toHaveBeenCalledWith(tx, expect.objectContaining({
        ticketId: TICKET,
        authorMembershipId: MEMBERSHIP,
        visibility: 'public',
        body: 'Thanks',
      }));
      expect(result.message).toEqual({ id: 'm2', body: 'Thanks', author: 'you', createdAt: '2026-12-19T09:05:00.000Z' });
    });

    it.each([
      ['L4: pending_customer', record({ status: 'pending_customer', assigneeId: STAFF }), 'in_progress', STAFF],
      ['L6: resolved with an assignee', record({ status: 'resolved', assigneeId: STAFF, resolvedAt: new Date() }), 'in_progress', STAFF],
      ['L7: resolved without an assignee', record({ status: 'resolved', resolvedAt: new Date() }), 'open', null],
      ['no change: open', record({ status: 'open' }), 'open', null],
      ['no change: in_progress', record({ status: 'in_progress', assigneeId: STAFF }), 'in_progress', STAFF],
    ])('%s: the domain decides, and the repository stores that state', async (_rule, ticket, status, assigneeId) => {
      asMock(getTicketForRequester).mockResolvedValue(ticket);
      asMock(addTicketMessage).mockResolvedValue({ id: 'm3', createdAt: new Date() });
      asMock(saveTicketChange).mockResolvedValue(saved(status as TicketRecord['status']));
      await service.reply(tenant, TICKET, { body: 'b' }, undefined);
      expect(saveTicketChange).toHaveBeenCalledWith(
        tx,
        ticket,
        { status, assigneeId, escalated: false },
        { actor: { type: 'user', userId: USER }, ip: undefined },
      );
    });

    it('keeps the escalation flag as it is: a customer reply never clears it', async () => {
      const escalated = record({ status: 'in_progress', assigneeId: STAFF, escalated: true });
      asMock(getTicketForRequester).mockResolvedValue(escalated);
      asMock(addTicketMessage).mockResolvedValue({ id: 'm4', createdAt: new Date() });
      asMock(saveTicketChange).mockResolvedValue(saved('in_progress'));
      await service.reply(tenant, TICKET, { body: 'b' }, undefined);
      expect(saveTicketChange).toHaveBeenCalledWith(tx, escalated, expect.objectContaining({ escalated: true }), expect.anything());
    });

    it('a row that changed under the lock is a 409', async () => {
      asMock(getTicketForRequester).mockResolvedValue(record());
      asMock(addTicketMessage).mockResolvedValue({ id: 'm5', createdAt: new Date() });
      asMock(saveTicketChange).mockResolvedValue({ outcome: 'conflict' });
      await expect(service.reply(tenant, TICKET, { body: 'b' }, undefined)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('get', () => {
    it('an unknown or not-own ticket is 404 and its messages are never read', async () => {
      asMock(getTicketForRequester).mockResolvedValue(undefined);
      await expect(service.get(tenant, TICKET)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
