// The service's error mapping and permission check, with the database layer replaced by mocks
// (the real behaviour against PostgreSQL is in staff-tickets.integration.spec.ts).
import { ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  type Database,
  getMembershipEmails,
  getTicketById,
  InvalidTicketCursorError,
  listMessagesForStaff,
  listTicketsForStaff,
  TenantContextError,
  type TenantTransaction,
  type TicketRecord,
  withOrganizationContext,
} from '@resolveai/database';
import type { MockedFunction } from 'vitest';
import type { RequestTenant } from '../tenancy/request-tenant.js';
import { StaffTicketsService } from './staff-tickets.service.js';

vi.mock('@resolveai/database', async (importOriginal) => {
  const original = await importOriginal<typeof import('@resolveai/database')>();
  return {
    ...original,
    withOrganizationContext: vi.fn(),
    getMembershipEmails: vi.fn(),
    getTicketById: vi.fn(),
    listMessagesForStaff: vi.fn(),
    listTicketsForStaff: vi.fn(),
  };
});

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const USER = 'c0000000-0000-4000-8000-0000000000c1';
const MEMBERSHIP = 'e0000000-0000-4000-8000-0000000000e1';
const TICKET = 'f0000000-0000-4000-8000-000000000001';

const tenant: RequestTenant = {
  organization: { id: ORG, name: 'Org', slug: 'org-zz' },
  membership: { id: MEMBERSHIP, role: 'agent' },
  userId: USER,
};

const row: TicketRecord = {
  id: TICKET,
  organizationId: ORG,
  number: 7,
  subject: 'Subject',
  category: null,
  status: 'open',
  requesterId: 'e0000000-0000-4000-8000-0000000000e5',
  assigneeId: null,
  escalated: false,
  firstResponseAt: null,
  resolvedAt: null,
  createdAt: new Date('2026-12-19T09:00:00.000Z'),
  updatedAt: new Date('2026-12-19T09:00:00.000Z'),
};

const tx = {} as TenantTransaction;
const asMock = <T extends (...args: never[]) => unknown>(fn: T) => fn as unknown as MockedFunction<T>;

/** Runs the callback with a membership of the given role, as withOrganizationContext would. */
function asRole(role: 'admin' | 'manager' | 'agent' | 'customer'): void {
  asMock(getMembershipEmails).mockResolvedValue(new Map());
  asMock(withOrganizationContext).mockImplementation((async (_db: unknown, _ctx: unknown, work: (t: unknown, m: unknown) => unknown) =>
    work(tx, { id: MEMBERSHIP, role })) as never);
}

describe('StaffTicketsService', () => {
  const service = new StaffTicketsService({} as Database);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe.each(['admin', 'manager', 'agent'] as const)('a %s', (role) => {
    it('may read a queue and a ticket', async () => {
      asRole(role);
      asMock(listTicketsForStaff).mockResolvedValue({ items: [row], nextCursor: null });
      asMock(getTicketById).mockResolvedValue(row);
      asMock(listMessagesForStaff).mockResolvedValue([]);
      await expect(service.list(tenant, { queue: 'all' })).resolves.toMatchObject({ items: [{ reference: 'RAI-7' }] });
      await expect(service.get(tenant, TICKET)).resolves.toMatchObject({ messages: [] });
    });
  });

  it('a customer is 403 on both reads, and nothing is queried', async () => {
    asRole('customer');
    await expect(service.list(tenant, { queue: 'all' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.get(tenant, TICKET)).rejects.toBeInstanceOf(ForbiddenException);
    expect(listTicketsForStaff).not.toHaveBeenCalled();
    expect(getTicketById).not.toHaveBeenCalled();
    expect(listMessagesForStaff).not.toHaveBeenCalled();
  });

  it('passes the queue, the caller, the filters and the paging to the repository, and nothing else', async () => {
    asRole('agent');
    asMock(listTicketsForStaff).mockResolvedValue({ items: [], nextCursor: null });
    await service.list(tenant, { queue: 'mine', status: 'open', q: 'term', cursor: 'c', limit: 5 });
    expect(listTicketsForStaff).toHaveBeenCalledWith(tx, {
      queue: 'mine',
      membershipId: MEMBERSHIP,
      status: 'open',
      subject: 'term',
      cursor: 'c',
      limit: 5,
    });
    await service.list(tenant, { queue: 'all' });
    expect(listTicketsForStaff).toHaveBeenLastCalledWith(tx, { queue: 'all', membershipId: MEMBERSHIP });
  });

  it('opens the context for the organization and user of the verified tenant', async () => {
    asRole('agent');
    asMock(listTicketsForStaff).mockResolvedValue({ items: [], nextCursor: null });
    await service.list(tenant, { queue: 'all' });
    expect(withOrganizationContext).toHaveBeenCalledWith(
      expect.anything(),
      { organizationId: ORG, userId: USER },
      expect.any(Function),
    );
  });

  it('an invalid cursor is 422', async () => {
    asRole('agent');
    asMock(listTicketsForStaff).mockRejectedValue(new InvalidTicketCursorError());
    await expect(service.list(tenant, { queue: 'all', cursor: 'junk' })).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('another error is not turned into a client error', async () => {
    asRole('agent');
    asMock(listTicketsForStaff).mockRejectedValue(new Error('database down'));
    await expect(service.list(tenant, { queue: 'all' })).rejects.toThrow('database down');
  });

  it('an unknown ticket is 404 and its messages are not read', async () => {
    asRole('agent');
    asMock(getTicketById).mockResolvedValue(undefined);
    await expect(service.get(tenant, TICKET)).rejects.toBeInstanceOf(NotFoundException);
    expect(listMessagesForStaff).not.toHaveBeenCalled();
  });

  it('a membership that ended after the guard is 404 on both reads', async () => {
    asMock(withOrganizationContext).mockRejectedValue(new TenantContextError('no_active_membership'));
    await expect(service.list(tenant, { queue: 'all' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.get(tenant, TICKET)).rejects.toBeInstanceOf(NotFoundException);
  });
});
