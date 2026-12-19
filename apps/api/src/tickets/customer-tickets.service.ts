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
  addTicketMessage,
  createTicket as storeNewTicket,
  type Database,
  getTicketForRequester,
  InvalidTicketCursorError,
  listPublicMessages,
  listTicketsForRequester,
  saveTicketChange,
  TenantContextError,
  type TenantTransaction,
  type TicketRecord,
  withOrganizationContext,
} from '@resolveai/database';
import { applyCommand, createTicket as decideNewTicket, type MemberActor, type TicketState } from '@resolveai/domain';
import type { CreateTicketMessageRequest, CreateTicketRequest, ListTicketsQuery } from '@resolveai/validation';
import { DATABASE } from '../database/database.constants.js';
import type { RequestTenant } from '../tenancy/request-tenant.js';
import {
  type CustomerTicketDetail,
  type CustomerTicketMessage,
  type CustomerTicketPage,
  type CustomerTicketSummary,
  toCustomerTicketMessage,
  toCustomerTicketSummary,
} from './ticket-views.js';

/** What the API tells the client about a new reply: the message, and the ticket as it is now. */
export interface CustomerReplyResult {
  readonly message: CustomerTicketMessage;
  readonly ticket: CustomerTicketSummary;
}

function toTicketState(ticket: TicketRecord): TicketState {
  return {
    organizationId: ticket.organizationId,
    status: ticket.status,
    requesterId: ticket.requesterId,
    assigneeId: ticket.assigneeId,
    escalated: ticket.escalated,
  };
}

/**
 * The customer side of tickets (M3-3; PRD TKT-1, CUS-2..4, TEN-7). The routes sit behind
 * `@TenantRoute('customer')`, which already answered 401/404/403; every method here opens its own
 * organization context, which checks the membership again inside the transaction. Every read
 * filters by the organization AND the caller's own membership as requester, and the rules (who may
 * do what, which transition follows) come from @resolveai/domain.
 */
@Injectable()
export class CustomerTicketsService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** L1 (TKT-1): a ticket in `open`, with the customer's text as its first public message. */
  async create(tenant: RequestTenant, input: CreateTicketRequest, ip: string | undefined): Promise<{ ticket: CustomerTicketSummary }> {
    return this.inCustomerContext(tenant, async (tx, membership) => {
      const decision = decideNewTicket(this.actor(membership), tenant.organization.id);
      if (!decision.ok) throw new ForbiddenException();
      const { ticket } = await storeNewTicket(tx, {
        requesterMembershipId: membership.id,
        subject: input.subject,
        body: input.body,
        category: input.category,
        actor: { type: 'user', userId: tenant.userId },
        ip,
      });
      return { ticket: toCustomerTicketSummary(ticket) };
    });
  }

  /** The caller's own tickets in this organization, newest first (CUS-2, CUS-3). */
  async list(tenant: RequestTenant, query: ListTicketsQuery): Promise<CustomerTicketPage> {
    return this.inCustomerContext(tenant, async (tx, membership) => {
      try {
        const page = await listTicketsForRequester(tx, membership.id, query);
        return { items: page.items.map(toCustomerTicketSummary), nextCursor: page.nextCursor };
      } catch (error) {
        if (error instanceof InvalidTicketCursorError) throw new UnprocessableEntityException('The cursor is not valid');
        throw error;
      }
    });
  }

  /**
   * One of the caller's own tickets with its public messages. Someone else's ticket, another
   * organization's ticket and an unknown ID are the same 404 (CUS-2, CUS-3).
   */
  async get(tenant: RequestTenant, ticketId: string): Promise<CustomerTicketDetail> {
    return this.inCustomerContext(tenant, async (tx, membership) => {
      const ticket = await getTicketForRequester(tx, ticketId, membership.id);
      if (!ticket) throw new NotFoundException();
      const messages = await listPublicMessages(tx, ticket.id);
      return {
        ticket: toCustomerTicketSummary(ticket),
        messages: messages.map((message) => toCustomerTicketMessage(message, membership.id)),
      };
    });
  }

  /**
   * A public reply on the caller's own ticket. The domain decides the transition: L4 (a reply on
   * `pending_customer`), L6 (a resolved ticket with an assignee reopens) or L7 (an unassigned one
   * goes back to the queue); on any other status nothing changes. The ticket row is locked first,
   * so two replies at once can't both apply a transition.
   */
  async reply(
    tenant: RequestTenant,
    ticketId: string,
    input: CreateTicketMessageRequest,
    ip: string | undefined,
  ): Promise<CustomerReplyResult> {
    return this.inCustomerContext(tenant, async (tx, membership) => {
      const ticket = await getTicketForRequester(tx, ticketId, membership.id, { lock: true });
      if (!ticket) throw new NotFoundException();

      const decision = applyCommand(toTicketState(ticket), { type: 'customer_reply' }, this.actor(membership));
      if (!decision.ok) {
        throw decision.reason === 'forbidden' ? new ForbiddenException() : new UnprocessableEntityException();
      }

      const actor = { type: 'user' as const, userId: tenant.userId };
      const message = await addTicketMessage(tx, {
        ticketId: ticket.id,
        authorMembershipId: membership.id,
        visibility: 'public',
        body: input.body,
        actor,
        ip,
      });
      const saved = await saveTicketChange(
        tx,
        ticket,
        {
          status: decision.state.status,
          assigneeId: decision.state.assigneeId,
          escalated: decision.state.escalated,
        },
        { actor, ip },
      );
      if (saved.outcome === 'conflict') throw new ConflictException();

      return {
        message: { id: message.id, body: input.body, author: 'you', createdAt: message.createdAt.toISOString() },
        ticket: toCustomerTicketSummary(saved.ticket),
      };
    });
  }

  private actor(membership: ActiveMembership): MemberActor {
    return { kind: 'member', membershipId: membership.id, role: membership.role };
  }

  /**
   * Opens the organization context for the verified caller. A membership that ended after the
   * guard looked it up is a 404, like any other non-member; a staff membership here is 403.
   */
  private async inCustomerContext<T>(
    tenant: RequestTenant,
    work: (tx: TenantTransaction, membership: ActiveMembership) => Promise<T>,
  ): Promise<T> {
    try {
      return await withOrganizationContext(
        this.database,
        { organizationId: tenant.organization.id, userId: tenant.userId },
        (tx, membership) => {
          if (membership.role !== 'customer') throw new ForbiddenException();
          return work(tx, membership);
        },
      );
    } catch (error) {
      if (error instanceof TenantContextError && error.reason === 'no_active_membership') throw new NotFoundException();
      throw error;
    }
  }
}
