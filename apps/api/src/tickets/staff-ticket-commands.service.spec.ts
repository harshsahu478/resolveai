// The command service's error mapping, lock order and use of the domain, with the database layer
// replaced by mocks (the real behaviour against PostgreSQL, including the races, is in
// staff-ticket-commands.integration.spec.ts).
import { ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  type Database,
  getMembershipEmails,
  getMembershipForAssignment,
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
import { StaffTicketCommandsService } from './staff-ticket-commands.service.js';

vi.mock('@resolveai/database', async (importOriginal) => {
  const original = await importOriginal<typeof import('@resolveai/database')>();
  return {
    ...original,
    withOrganizationContext: vi.fn(),
    getTicketById: vi.fn(),
    getTicketForUpdate: vi.fn(),
    getMembershipEmails: vi.fn(),
    getMembershipForAssignment: vi.fn(),
    saveTicketChange: vi.fn(),
  };
});

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'c0000000-0000-4000-8000-0000000000c1';
const ME = 'e0000000-0000-4000-8000-0000000000e1';
const OTHER = 'e0000000-0000-4000-8000-0000000000e3';
const REQUESTER = 'e0000000-0000-4000-8000-0000000000e5';
const TICKET = 'f0000000-0000-4000-8000-000000000001';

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
  status: 'open',
  requesterId: REQUESTER,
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

function asRole(role: 'admin' | 'manager' | 'agent' | 'customer'): void {
  asMock(getMembershipEmails).mockResolvedValue(new Map());
  asMock(withOrganizationContext).mockImplementation((async (_db: unknown, _ctx: unknown, work: (t: unknown, m: unknown) => unknown) =>
    work(tx, { id: ME, role })) as never);
}

/** The ticket as stored after the change: the mock returns it from saveTicketChange. */
function storesAs(ticket: TicketRecord): void {
  asMock(saveTicketChange).mockImplementation((async () => ({ outcome: 'saved', ticket })) as never);
}

describe('StaffTicketCommandsService', () => {
  const service = new StaffTicketCommandsService({} as Database);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('claim', () => {
    it('assigns an open ticket to the caller: in_progress, stored with the audit actor and IP', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row());
      storesAs(row({ status: 'in_progress', assigneeId: ME }));
      const result = await service.claim(tenant, TICKET, '203.0.113.9');
      expect(result.ticket).toMatchObject({ status: 'in_progress', assignment: 'you' });
      expect(saveTicketChange).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ id: TICKET }),
        { status: 'in_progress', assigneeId: ME, escalated: false },
        { actor: { type: 'user', userId: USER }, ip: '203.0.113.9' },
      );
    });

    it.each(['admin', 'manager', 'agent'] as const)('a %s who loses (the ticket already has an assignee) gets 403 with the same message', async (role) => {
      asRole(role);
      asMock(getTicketForUpdate).mockResolvedValue(row({ status: 'in_progress', assigneeId: OTHER }));
      const failure = await service.claim(tenant, TICKET, undefined).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ForbiddenException);
      expect((failure as ForbiddenException).getResponse()).toMatchObject({ message: 'This ticket is already assigned' });
      expect(saveTicketChange).not.toHaveBeenCalled();
    });

    it('the holder retrying gets the same 403', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row({ status: 'in_progress', assigneeId: ME }));
      await expect(service.claim(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('an unknown ticket is 404', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(undefined);
      await expect(service.claim(tenant, TICKET, undefined)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('a stale update (the row moved) is 409, not a second assignee', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row());
      asMock(saveTicketChange).mockResolvedValue({ outcome: 'conflict' });
      await expect(service.claim(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('assign', () => {
    const candidate = { id: OTHER, organizationId: ORG, role: 'agent', status: 'active' } as const;

    it('an Agent is 403 before any lookup, so a member ID can not be probed', async () => {
      asRole('agent');
      await expect(service.assign(tenant, TICKET, OTHER, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      expect(getTicketById).not.toHaveBeenCalled();
      expect(getMembershipForAssignment).not.toHaveBeenCalled();
      expect(getTicketForUpdate).not.toHaveBeenCalled();
    });

    it('a missing ticket is 404 before a bad assignee is 422', async () => {
      asRole('manager');
      asMock(getTicketById).mockResolvedValue(undefined);
      await expect(service.assign(tenant, TICKET, OTHER, undefined)).rejects.toBeInstanceOf(NotFoundException);
      expect(getMembershipForAssignment).not.toHaveBeenCalled();
    });

    it('locks the target membership before the ticket row', async () => {
      asRole('manager');
      const order: string[] = [];
      asMock(getTicketById).mockImplementation((async () => (order.push('read ticket'), row())) as never);
      asMock(getMembershipForAssignment).mockImplementation((async () => (order.push('lock member'), candidate)) as never);
      asMock(getTicketForUpdate).mockImplementation((async () => (order.push('lock ticket'), row())) as never);
      storesAs(row({ status: 'in_progress', assigneeId: OTHER }));
      await service.assign(tenant, TICKET, OTHER, undefined);
      expect(order).toEqual(['read ticket', 'lock member', 'lock ticket']);
    });

    it.each([
      ['an unknown or other-organization member', undefined],
      ['a customer', { ...candidate, role: 'customer' }],
      ['a deactivated member', { ...candidate, status: 'deactivated' }],
      ['a member of another organization (even if the lookup returned it)', { ...candidate, organizationId: 'b0000000-0000-4000-8000-00000000000b' }],
    ])('%s is 422 with one message for every cause', async (_name, found) => {
      asRole('manager');
      asMock(getTicketById).mockResolvedValue(row());
      asMock(getMembershipForAssignment).mockResolvedValue(found as never);
      asMock(getTicketForUpdate).mockResolvedValue(row());
      const failure = await service.assign(tenant, TICKET, OTHER, undefined).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(UnprocessableEntityException);
      expect((failure as UnprocessableEntityException).getResponse()).toMatchObject({ message: 'That member cannot be assigned' });
      expect(saveTicketChange).not.toHaveBeenCalled();
    });

    it('the current assignee again is 422 (nothing to change)', async () => {
      asRole('manager');
      asMock(getTicketById).mockResolvedValue(row({ status: 'in_progress', assigneeId: OTHER }));
      asMock(getMembershipForAssignment).mockResolvedValue(candidate);
      asMock(getTicketForUpdate).mockResolvedValue(row({ status: 'in_progress', assigneeId: OTHER }));
      await expect(service.assign(tenant, TICKET, OTHER, undefined)).rejects.toBeInstanceOf(UnprocessableEntityException);
    });
  });

  describe('unassign and resolve', () => {
    it('an Agent unassigning someone else is 403; unassigning an unassigned ticket is 422', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(row({ status: 'in_progress', assigneeId: OTHER }));
      await expect(service.unassign(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      asMock(getTicketForUpdate).mockResolvedValue(row());
      await expect(service.unassign(tenant, TICKET, undefined)).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('INV-5: the assigned Agent may not resolve an escalated ticket (403); a Manager may', async () => {
      const escalated = row({ status: 'in_progress', assigneeId: ME, escalated: true });
      asMock(getTicketForUpdate).mockResolvedValue(escalated);
      asRole('agent');
      await expect(service.resolve(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      expect(saveTicketChange).not.toHaveBeenCalled();
      asRole('manager');
      storesAs(row({ status: 'resolved', assigneeId: ME, escalated: false, resolvedAt: new Date() }));
      await service.resolve(tenant, TICKET, undefined);
      expect(saveTicketChange).toHaveBeenCalledWith(
        tx,
        escalated,
        { status: 'resolved', assigneeId: ME, escalated: false },
        expect.anything(),
      );
    });

    it('resolving an open ticket is 422 for a Manager and 403 for an Agent (permission before state)', async () => {
      asMock(getTicketForUpdate).mockResolvedValue(row());
      asRole('manager');
      await expect(service.resolve(tenant, TICKET, undefined)).rejects.toBeInstanceOf(UnprocessableEntityException);
      asRole('agent');
      await expect(service.resolve(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('every command', () => {
    it('a customer is 403 and nothing is loaded', async () => {
      asRole('customer');
      await expect(service.claim(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.assign(tenant, TICKET, OTHER, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.unassign(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.resolve(tenant, TICKET, undefined)).rejects.toBeInstanceOf(ForbiddenException);
      expect(getTicketForUpdate).not.toHaveBeenCalled();
      expect(getTicketById).not.toHaveBeenCalled();
    });

    it('a membership that ended after the guard is 404', async () => {
      asMock(withOrganizationContext).mockRejectedValue(new TenantContextError('no_active_membership'));
      await expect(service.claim(tenant, TICKET, undefined)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.resolve(tenant, TICKET, undefined)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('another error is not turned into a client error', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockRejectedValue(new Error('database down'));
      await expect(service.claim(tenant, TICKET, undefined)).rejects.toThrow('database down');
    });

    it('opens the context for the organization and user of the verified tenant', async () => {
      asRole('agent');
      asMock(getTicketForUpdate).mockResolvedValue(undefined);
      await service.claim(tenant, TICKET, undefined).catch(() => undefined);
      expect(withOrganizationContext).toHaveBeenCalledWith(
        expect.anything(),
        { organizationId: ORG, userId: USER },
        expect.any(Function),
      );
    });
  });
});
