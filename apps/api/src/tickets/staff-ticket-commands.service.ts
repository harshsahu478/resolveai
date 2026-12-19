import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  type ActiveMembership,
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
import {
  applyCommand,
  type AssignmentTarget,
  can,
  type Command,
  type MemberActor,
  type Outcome,
  type Rejection,
  type TicketState,
} from '@resolveai/domain';
import type { StaffTicketCommandResult } from '@resolveai/validation';
import { DATABASE } from '../database/database.constants.js';
import type { RequestTenant } from '../tenancy/request-tenant.js';
import { personIdsOf, toStaffTicketDetailTicket } from './staff-ticket-views.js';

/** The four routes of M3-5a, named as in the URL. */
export type StaffTicketCommandName = 'claim' | 'assign' | 'unassign' | 'resolve';

const ALREADY_ASSIGNED = 'This ticket is already assigned';

/** The domain's view of a ticket row. Shared with the message routes (M3-5b). */
export function toTicketState(ticket: TicketRecord): TicketState {
  return {
    organizationId: ticket.organizationId,
    status: ticket.status,
    requesterId: ticket.requesterId,
    assigneeId: ticket.assigneeId,
    escalated: ticket.escalated,
  };
}

/**
 * Assignment, unassignment and resolving (M3-5a; PRD TKT-3, TKT-4, §4.1 L2/L5/L8, INV-2, INV-4,
 * INV-5, TEN-7). The routes sit behind `@TenantRoute('staff')`, which already answered
 * 401/404/403; every method opens its own organization context (which checks the membership
 * again), locks the ticket row `FOR UPDATE`, lets `@resolveai/domain` decide, and stores the
 * decision with `saveTicketChange`, whose conditional update and audit events share the
 * transaction. Nothing here decides who may do what: that is the domain's `applyCommand`.
 *
 * Races: two commands on one ticket queue up on the row lock, and the second one decides against
 * the row the first one stored. If the lock were ever skipped, `saveTicketChange` only updates a
 * row that still matches what was loaded and answers `conflict` (409) otherwise.
 */
@Injectable()
export class StaffTicketCommandsService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** Self-assign an unassigned ticket (TKT-4; L2 when it was `open`). */
  claim(tenant: RequestTenant, ticketId: string, ip: string | undefined): Promise<StaffTicketCommandResult> {
    return this.inStaffContext(tenant, async (tx, membership, actor) => {
      const ticket = await this.lockTicket(tx, ticketId);
      const decision = applyCommand(toTicketState(ticket), { type: 'self_assign' }, actor);
      // Whoever loses a claim, whatever their role and whether or not they already hold the
      // ticket, gets the same answer (403) with the same message.
      if (!decision.ok && ticket.assigneeId !== null) throw new ForbiddenException(ALREADY_ASSIGNED);
      return this.store(tx, tenant, membership, ticket, decision, ip);
    });
  }

  /** Assign or reassign to any active staff member of this organization (Manager+; INV-2). */
  assign(
    tenant: RequestTenant,
    ticketId: string,
    assigneeId: string,
    ip: string | undefined,
  ): Promise<StaffTicketCommandResult> {
    return this.inStaffContext(tenant, async (tx, membership, actor) => {
      // Permission first: someone who may not assign must not learn whether a member ID exists.
      if (!can('assign_any', actor)) throw new ForbiddenException();
      // Lock order: the target membership before the ticket row (see getMembershipForAssignment).
      // An unlocked read first, so a missing ticket is 404 before a bad target is 422.
      if (!(await getTicketById(tx, ticketId))) throw new NotFoundException();
      const candidate = await getMembershipForAssignment(tx, assigneeId);
      if (!candidate) throw this.refusal('invalid_assignee');
      const target: AssignmentTarget = {
        membershipId: candidate.id,
        organizationId: candidate.organizationId,
        role: candidate.role,
        active: candidate.status === 'active',
      };
      const ticket = await this.lockTicket(tx, ticketId);
      const decision = applyCommand(toTicketState(ticket), { type: 'assign', target }, actor);
      return this.store(tx, tenant, membership, ticket, decision, ip);
    });
  }

  /** Remove the assignee: your own, or (Manager+) anyone's (L8). */
  unassign(tenant: RequestTenant, ticketId: string, ip: string | undefined): Promise<StaffTicketCommandResult> {
    return this.decideAndStore(tenant, ticketId, { type: 'unassign' }, ip);
  }

  /** Resolve (L5): Manager+ always; the assigned Agent only while the ticket is not escalated (INV-5). */
  resolve(tenant: RequestTenant, ticketId: string, ip: string | undefined): Promise<StaffTicketCommandResult> {
    return this.decideAndStore(tenant, ticketId, { type: 'resolve' }, ip);
  }

  private decideAndStore(
    tenant: RequestTenant,
    ticketId: string,
    command: Command,
    ip: string | undefined,
  ): Promise<StaffTicketCommandResult> {
    return this.inStaffContext(tenant, async (tx, membership, actor) => {
      const ticket = await this.lockTicket(tx, ticketId);
      return this.store(tx, tenant, membership, ticket, applyCommand(toTicketState(ticket), command, actor), ip);
    });
  }

  /** The ticket row, locked until the transaction ends; another organization's or an unknown one is 404. */
  private async lockTicket(tx: TenantTransaction, ticketId: string): Promise<TicketRecord> {
    const ticket = await getTicketForUpdate(tx, ticketId);
    if (!ticket) throw new NotFoundException();
    return ticket;
  }

  /** Stores an accepted decision (with its audit events) or turns a refusal into the HTTP error. */
  private async store(
    tx: TenantTransaction,
    tenant: RequestTenant,
    membership: ActiveMembership,
    ticket: TicketRecord,
    decision: Outcome,
    ip: string | undefined,
  ): Promise<StaffTicketCommandResult> {
    if (!decision.ok) throw this.refusal(decision.reason);
    const saved = await saveTicketChange(
      tx,
      ticket,
      {
        status: decision.state.status,
        assigneeId: decision.state.assigneeId,
        escalated: decision.state.escalated,
      },
      { actor: { type: 'user', userId: tenant.userId }, ip },
    );
    if (saved.outcome === 'conflict') throw new ConflictException('The ticket was changed by someone else. Reload it and try again');
    const emails = await getMembershipEmails(tx, personIdsOf([saved.ticket]));
    return { ticket: toStaffTicketDetailTicket(saved.ticket, membership.id, emails) };
  }

  /**
   * The domain's refusals: `forbidden` is 403; an impossible transition or an ineligible assignee
   * is 422. One message per kind, so a bad assignee never says why (unknown, another
   * organization, a customer or a deactivated member all read alike).
   */
  private refusal(reason: Rejection): ForbiddenException | UnprocessableEntityException {
    switch (reason) {
      case 'forbidden':
        return new ForbiddenException();
      case 'invalid_transition':
        return new UnprocessableEntityException('The ticket is not in a state that allows this');
      case 'invalid_assignee':
        return new UnprocessableEntityException('That member cannot be assigned');
    }
  }

  /**
   * Opens the organization context for the verified caller. A membership that ended after the
   * guard looked it up is a 404, like any other non-member; a role that may not read tickets (a
   * customer) is 403.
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
