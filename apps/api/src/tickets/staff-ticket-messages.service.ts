import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  type ActiveMembership,
  addTicketMessage,
  type Database,
  getMembershipEmails,
  getTicketById,
  getTicketForUpdate,
  saveTicketChange,
  TenantContextError,
  type TenantTransaction,
  withOrganizationContext,
} from '@resolveai/database';
import { applyCommand, can, type MemberActor, type Rejection } from '@resolveai/domain';
import type { StaffNoteRequest, StaffReplyRequest } from '@resolveai/validation';
import { DATABASE } from '../database/database.constants.js';
import type { RequestTenant } from '../tenancy/request-tenant.js';
import { toTicketState } from './staff-ticket-commands.service.js';
import {
  personIdsOf,
  type StaffTicketMessageResult,
  toPostedStaffMessage,
  toStaffTicketDetailTicket,
} from './staff-ticket-views.js';

/**
 * Staff public replies and internal notes (M3-5b; PRD §3.3, TKT-2, INV-4, L2, L3, TEN-7). The
 * routes sit behind `@TenantRoute('staff')`, which already answered 401/404/403; every method opens
 * its own organization context (which checks the membership again) and lets `@resolveai/domain`
 * decide before anything is written, so a refused call leaves no message and no audit row.
 *
 * - A reply locks the ticket row `FOR UPDATE`, applies `staff_reply` (L3, and L2 for a Manager+
 *   reply on an unassigned ticket, INV-4), stores the public message and the ticket change (which
 *   sets `first_response_at` once) with their audit events in one transaction. Two replies, or a
 *   reply and a command, queue on the row lock and each decides against what the previous stored.
 * - A note takes no lock (approved in the M3-5b plan): it changes no ticket column, so there is
 *   nothing to race on; the message's composite foreign key keeps the ticket in place. It never
 *   moves the status, the assignee, `first_response_at` or `updated_at`.
 *
 * Message text never enters an audit event: `ticket.message_added` carries the message ID and its
 * visibility only.
 */
@Injectable()
export class StaffTicketMessagesService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** L3: a public reply, visible to the customer. Manager+, or the assigned Agent (INV-4). */
  reply(
    tenant: RequestTenant,
    ticketId: string,
    input: StaffReplyRequest,
    ip: string | undefined,
  ): Promise<StaffTicketMessageResult> {
    return this.inStaffContext(tenant, async (tx, membership, actor) => {
      const ticket = await getTicketForUpdate(tx, ticketId);
      if (!ticket) throw new NotFoundException();
      const command = { type: 'staff_reply' as const, ...(input.keepInProgress === undefined ? {} : { keepInProgress: input.keepInProgress }) };
      const decision = applyCommand(toTicketState(ticket), command, actor);
      if (!decision.ok) throw this.refusal(decision.reason);

      const audit = { actor: { type: 'user' as const, userId: tenant.userId }, ip };
      const stored = await addTicketMessage(tx, {
        ticketId: ticket.id,
        authorMembershipId: membership.id,
        visibility: 'public',
        body: input.body,
        ...audit,
      });
      const saved = await saveTicketChange(
        tx,
        ticket,
        {
          status: decision.state.status,
          assigneeId: decision.state.assigneeId,
          escalated: decision.state.escalated,
          recordFirstResponse: true,
        },
        audit,
      );
      if (saved.outcome === 'conflict') throw new ConflictException('The ticket was changed by someone else. Reload it and try again');
      const emails = await getMembershipEmails(tx, personIdsOf([saved.ticket]));
      return {
        message: toPostedStaffMessage(stored, input.body, 'public'),
        ticket: toStaffTicketDetailTicket(saved.ticket, membership.id, emails),
      };
    });
  }

  /** TKT-2: an internal note on any ticket, by any staff member. Never shown to a customer. */
  note(
    tenant: RequestTenant,
    ticketId: string,
    input: StaffNoteRequest,
    ip: string | undefined,
  ): Promise<StaffTicketMessageResult> {
    return this.inStaffContext(tenant, async (tx, membership, actor) => {
      const ticket = await getTicketById(tx, ticketId);
      if (!ticket) throw new NotFoundException();
      const decision = applyCommand(toTicketState(ticket), { type: 'internal_note' }, actor);
      if (!decision.ok) throw this.refusal(decision.reason);

      const stored = await addTicketMessage(tx, {
        ticketId: ticket.id,
        authorMembershipId: membership.id,
        visibility: 'internal',
        body: input.body,
        actor: { type: 'user', userId: tenant.userId },
        ip,
      });
      const emails = await getMembershipEmails(tx, personIdsOf([ticket]));
      return {
        message: toPostedStaffMessage(stored, input.body, 'internal'),
        ticket: toStaffTicketDetailTicket(ticket, membership.id, emails),
      };
    });
  }

  /** The domain's refusals: `forbidden` is 403, an impossible transition is 422 (the same texts as the commands). */
  private refusal(reason: Rejection): ForbiddenException | UnprocessableEntityException {
    if (reason === 'forbidden') return new ForbiddenException();
    return new UnprocessableEntityException('The ticket is not in a state that allows this');
  }

  /**
   * Opens the organization context for the verified caller. A membership that ended after the
   * guard looked it up is a 404; a role that may not read tickets (a customer) is 403.
   */
  private async inStaffContext<T>(
    tenant: RequestTenant,
    work: (tx: TenantTransaction, membership: ActiveMembership, actor: MemberActor) => Promise<T>,
  ): Promise<T> {
    try {
      return await withOrganizationContext(
        this.database,
        { organizationId: tenant.organization.id, userId: tenant.userId },
        (tx, membership) => {
          const actor: MemberActor = { kind: 'member', membershipId: membership.id, role: membership.role };
          if (!can('view_all_tickets', actor)) throw new ForbiddenException();
          return work(tx, membership, actor);
        },
      );
    } catch (error) {
      if (error instanceof TenantContextError && error.reason === 'no_active_membership') throw new NotFoundException();
      throw error;
    }
  }
}
