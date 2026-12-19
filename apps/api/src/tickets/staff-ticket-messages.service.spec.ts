// The message service's use of the domain, its error mapping and what it stores, with the database
// layer replaced by mocks (the real behaviour against PostgreSQL, including the races, is in
// staff-ticket-messages.integration.spec.ts).
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  addTicketMessage,
  type Database,
  getMembershipEmails,
  getTicketById,
  getTicketForUpdate,
  saveTicketChange,
  TenantContextError,
  type TenantTransaction,
  type TicketRecord,
  withOrganizationContext,
} from '@resolveai/database';
import type { MockedFunction } from 'vitest';
import type { RequestTenant } from '../tenancy/request-tenant.js';
import { StaffTicketMessagesService } from './staff-ticket-messages.service.js';

vi.mock('@resolveai/database', async (importOriginal) => {
  const original = await importOriginal<typeof import('@resolveai/database')>();
  return {
    ...original,
    withOrganizationContext: vi.fn(),
    addTicketMessage: vi.fn(),
    getTicketById: vi.fn(),
    getTicketForUpdate: vi.fn(),
    getMembershipEmails: vi.fn(),
    saveTicketChange: vi.fn(),
  };
});

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'c0000000-0000-4000-8000-0000000000c1';
const ME = 'e0000000-0000-4000-8000-0000000000e1';
const OTHER = 'e0000000-0000-4000-8000-0000000000e3';
const REQUESTER = 'e0000000-0000-4000-8000-0000000000e5';
const TICKET = 'f0000000-0000-4000-8000-000000000001';
const MESSAGE = 'f0000000-0000-4000-8000-000000000002';
const CREATED = new Date('2026-12-19T10:00:00.000Z');

const tenant: RequestTenant = {
  organization: { id: ORG, name: 'Org', slug: 'org-zz' },
  membership: { id: ME, role: 'agent' },
  userId: USER,
};

const row = (overrides: Partial<TicketRecord> = {}): TicketRecord => ({
  id: TICKET,
  organizationId: ORG,
  number: 7,
  subject: 'Subject',
  category: null,
  status: 'in_progress',
  requesterId: REQUESTER,
  assigneeId: ME,
  escalated: false,
  firstResponseAt: null,
  resolvedAt: null,
  createdAt: new Date('2026-12-19T09:00:00.000Z'),
  updatedAt: new Date('2026-12-19T09:00:00.000Z'),
  ...overrides,
});

const tx = {} as TenantTransaction;
const asMock = <T extends (...args: never[]) => unknown>(fn: T) => fn as unknown as MockedFunction<T>;

function asRole(role: 'admin' | 'manager' | 'agent' | 'customer'): void {
  asMock(getMembershipEmails).mockResolvedValue(new Map());
  asMock(addTicketMessage).mockResolvedValue({ id: MESSAGE, createdAt: CREATED });
  asMock(withOrganizationContext).mockImplementation((async (_db: unknown, _ctx: unknown, work: (t: unknown, m: unknown) => unknown) =>
    work(tx, { id: ME, role })) as never);
}

function storesAs(ticket: TicketRecord): void {
  asMock(saveTicketChange).mockImplementation((async () => ({ outcome: 'saved', ticket })) as never);
}

describe('StaffTicketMessagesService', () => {
  const service = new StaffTicketMessagesService({} as Database);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('reply', () => {
    it('the assigned Agent replies: the ticket is locked, the message is public, L3 is stored and a first response recorded', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row());
      storesAs(row({ status: 'pending_customer' }));
      const result = await service.reply(tenant, TICKET, { body: 'Hello' }, '203.0.113.9');
      expect(result.message).toEqual({
        id: MESSAGE,
        body: 'Hello',
        visibility: 'public',
        author: 'staff',
        isYou: true,
        createdAt: CREATED.toISOString(),
      });
      expect(result.ticket).toMatchObject({ status: 'pending_customer', assignment: 'you' });
      expect(addTicketMessage).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ ticketId: TICKET, authorMembershipId: ME, visibility: 'public', body: 'Hello', ip: '203.0.113.9' }),
      );
      expect(saveTicketChange).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ id: TICKET }),
        { status: 'pending_customer', assigneeId: ME, escalated: false, recordFirstResponse: true },
        { actor: { type: 'user', userId: USER }, ip: '203.0.113.9' },
      );
    });

    it('keepInProgress keeps the ticket in progress', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row());
      storesAs(row());
      await service.reply(tenant, TICKET, { body: 'Working on it', keepInProgress: true }, undefined);
      expect(saveTicketChange).toHaveBeenCalledWith(
        tx,
        expect.anything(),
        expect.objectContaining({ status: 'in_progress', recordFirstResponse: true }),
        expect.anything(),
      );
    });

    it('keepInProgress is ignored when it does not apply (a pending_customer ticket)', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row({ status: 'pending_customer' }));
      storesAs(row({ status: 'pending_customer' }));
      await expect(service.reply(tenant, TICKET, { body: 'More', keepInProgress: true }, undefined)).resolves.toBeDefined();
      expect(saveTicketChange).toHaveBeenCalledWith(
        tx,
        expect.anything(),
        expect.objectContaining({ status: 'pending_customer' }),
        expect.anything(),
      );
    });

    it.each(['admin', 'manager'] as const)('a %s reply on an unassigned open ticket assigns the replier (L2 then L3)', async (role) => {
      asRole(role);
      asMock(getTicketForUpdate).mockResolvedValue(row({ status: 'open', assigneeId: null }));
      storesAs(row({ status: 'pending_customer', assigneeId: ME }));
      await service.reply(tenant, TICKET, { body: 'Hi' }, undefined);
      expect(saveTicketChange).toHaveBeenCalledWith(
        tx,
        expect.anything(),
        { status: 'pending_customer', assigneeId: ME, escalated: false, recordFirstResponse: true },
        expect.anything(),
      );
    });

    it.each([
      ['an unassigned ticket', { assigneeId: null, status: 'open' as const }],
      ["someone else's ticket", { assigneeId: OTHER }],
    ])('an Agent who is not assigned (%s) gets 403 and nothing is written', async (_name, overrides) => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row(overrides));
      await expect(service.reply(tenant, TICKET, { body: 'Hi' }, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      expect(addTicketMessage).not.toHaveBeenCalled();
      expect(saveTicketChange).not.toHaveBeenCalled();
    });

    it('a customer role is 403 before any ticket is read', async () => {
      asRole('customer');
      await expect(service.reply(tenant, TICKET, { body: 'Hi' }, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      expect(getTicketForUpdate).not.toHaveBeenCalled();
    });

    it('a missing ticket is 404 and nothing is written', async () => {
      asRole('manager');
      asMock(getTicketForUpdate).mockResolvedValue(undefined);
      await expect(service.reply(tenant, TICKET, { body: 'Hi' }, undefined)).rejects.toBeInstanceOf(NotFoundException);
      expect(addTicketMessage).not.toHaveBeenCalled();
    });

    it('a stale update is 409', async () => {
      asRole('manager');
      asMock(getTicketForUpdate).mockResolvedValue(row());
      asMock(saveTicketChange).mockResolvedValue({ outcome: 'conflict' });
      await expect(service.reply(tenant, TICKET, { body: 'Hi' }, undefined)).rejects.toBeInstanceOf(ConflictException);
    });

    it('a membership that ended after the guard is 404', async () => {
      asMock(withOrganizationContext).mockRejectedValue(new TenantContextError('no_active_membership'));
      await expect(service.reply(tenant, TICKET, { body: 'Hi' }, undefined)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('note', () => {
    it.each(['admin', 'manager', 'agent'] as const)('a %s adds an internal note to any ticket without locking or saving the ticket', async (role) => {
      asRole(role);
      asMock(getTicketById).mockResolvedValue(row({ assigneeId: OTHER, status: 'resolved' }));
      const result = await service.note(tenant, TICKET, { body: 'Private' }, '203.0.113.9');
      expect(result.message).toMatchObject({ visibility: 'internal', author: 'staff', isYou: true, body: 'Private' });
      expect(result.ticket).toMatchObject({ status: 'resolved', assignment: 'other' });
      expect(addTicketMessage).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ visibility: 'internal', authorMembershipId: ME, body: 'Private' }),
      );
      expect(getTicketForUpdate).not.toHaveBeenCalled();
      expect(saveTicketChange).not.toHaveBeenCalled();
    });

    it('a customer role is 403 and a missing ticket is 404', async () => {
      asRole('customer');
      await expect(service.note(tenant, TICKET, { body: 'x' }, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      asRole('agent');
      asMock(getTicketById).mockResolvedValue(undefined);
      await expect(service.note(tenant, TICKET, { body: 'x' }, undefined)).rejects.toBeInstanceOf(NotFoundException);
      expect(addTicketMessage).not.toHaveBeenCalled();
    });
  });
});
