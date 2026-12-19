import { ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  type ActiveMembership,
  type Database,
  getMembershipEmails,
  getTicketById,
  InvalidTicketCursorError,
  listMessagesForStaff,
  listTicketsForStaff,
  type StaffTicketQuery,
  TenantContextError,
  type TenantTransaction,
  withOrganizationContext,
} from '@resolveai/database';
import { can } from '@resolveai/domain';
import type { StaffListTicketsQuery } from '@resolveai/validation';
import { DATABASE } from '../database/database.constants.js';
import type { RequestTenant } from '../tenancy/request-tenant.js';
import {
  type StaffTicketDetail,
  type StaffTicketPage,
  personIdsOf,
  toStaffTicketDetailTicket,
  toStaffTicketMessage,
  toStaffTicketSummary,
} from './staff-ticket-views.js';

/**
 * The staff read side of tickets (M3-4; PRD §3.3 "View all org tickets and threads, including
 * internal notes", TKT-2, TKT-5, TEN-7). The routes sit behind `@TenantRoute('staff')`, which
 * already answered 401/404/403; every method opens its own organization context, which checks the
 * membership again inside the transaction, and asks the domain whether this role may read. Every
 * query filters by the organization. Nothing is written: reads leave no audit event.
 */
@Injectable()
export class StaffTicketsService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** One of the four queues (TKT-5), narrowed by status and subject text, newest first. */
  async list(tenant: RequestTenant, query: StaffListTicketsQuery): Promise<StaffTicketPage> {
    return this.inStaffContext(tenant, async (tx, membership) => {
      const request: StaffTicketQuery = {
        queue: query.queue,
        membershipId: membership.id,
        ...(query.status ? { status: query.status } : {}),
        ...(query.q !== undefined ? { subject: query.q } : {}),
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
      };
      try {
        const page = await listTicketsForStaff(tx, request);
        const emails = await getMembershipEmails(tx, personIdsOf(page.items));
        return {
          items: page.items.map((ticket) => toStaffTicketSummary(ticket, membership.id, emails)),
          nextCursor: page.nextCursor,
        };
      } catch (error) {
        if (error instanceof InvalidTicketCursorError) throw new UnprocessableEntityException('The cursor is not valid');
        throw error;
      }
    });
  }

  /** Any ticket of the organization with its whole thread, internal notes included. */
  async get(tenant: RequestTenant, ticketId: string): Promise<StaffTicketDetail> {
    return this.inStaffContext(tenant, async (tx, membership) => {
      const ticket = await getTicketById(tx, ticketId);
      if (!ticket) throw new NotFoundException();
      const messages = await listMessagesForStaff(tx, ticket.id);
      const emails = await getMembershipEmails(tx, personIdsOf([ticket]));
      return {
        ticket: toStaffTicketDetailTicket(ticket, membership.id, emails),
        messages: messages.map((message) => toStaffTicketMessage(message, ticket.requesterId, membership.id)),
      };
    });
  }

  /**
   * Opens the organization context for the verified caller. A membership that ended after the
   * guard looked it up is a 404, like any other non-member. A role without ticket-read (a
   * customer) is 403 (`can('view_all_tickets')`).
   */
  private async inStaffContext<T>(
    tenant: RequestTenant,
    work: (tx: TenantTransaction, membership: ActiveMembership) => Promise<T>,
  ): Promise<T> {
    try {
      return await withOrganizationContext(
        this.database,
        { organizationId: tenant.organization.id, userId: tenant.userId },
        (tx, membership) => {
          if (!can('view_all_tickets', { kind: 'member', membershipId: membership.id, role: membership.role })) {
            throw new ForbiddenException();
          }
          return work(tx, membership);
        },
      );
    } catch (error) {
      if (error instanceof TenantContextError && error.reason === 'no_active_membership') throw new NotFoundException();
      throw error;
    }
  }
}
