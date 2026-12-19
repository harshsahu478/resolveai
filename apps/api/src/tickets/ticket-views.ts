// What a customer may see of a ticket (PRD TKT-2, CUS-3, CUS-4; M3-3).
//
// Every response is built here, field by field: never a spread, never a database row. A field that
// is not named below cannot reach a customer, so a column added to the tickets table later stays
// internal until someone decides otherwise. Internal notes are kept out twice: the customer
// message read (`listPublicMessages`) can't return them, and `toCustomerTicketMessage` refuses one.
import type { TicketMessageRecord, TicketRecord } from '@resolveai/database';

/** A ticket in a list, and the ticket in a create or reply response. */
export interface CustomerTicketSummary {
  readonly id: string;
  /** Display only (`RAI-1042`): never an access key (CUS-4). */
  readonly reference: string;
  readonly subject: string;
  readonly category: string | null;
  readonly status: TicketRecord['status'];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CustomerTicketMessage {
  readonly id: string;
  readonly body: string;
  /** `you` for the caller's own messages, `support` for staff. No membership or user IDs. */
  readonly author: 'you' | 'support';
  readonly createdAt: string;
}

export interface CustomerTicketDetail {
  readonly ticket: CustomerTicketSummary;
  readonly messages: CustomerTicketMessage[];
}

export interface CustomerTicketPage {
  readonly items: CustomerTicketSummary[];
  readonly nextCursor: string | null;
}

export function formatReference(number: number): string {
  return `RAI-${number}`;
}

export function toCustomerTicketSummary(ticket: TicketRecord): CustomerTicketSummary {
  return {
    id: ticket.id,
    reference: formatReference(ticket.number),
    subject: ticket.subject,
    category: ticket.category,
    status: ticket.status,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
  };
}

/** A public message as the caller sees it. An internal note is a bug upstream: it fails loudly (500). */
export function toCustomerTicketMessage(message: TicketMessageRecord, callerMembershipId: string): CustomerTicketMessage {
  if (message.visibility !== 'public') throw new Error('an internal message reached a customer view');
  return {
    id: message.id,
    body: message.body,
    author: message.authorId === callerMembershipId ? 'you' : 'support',
    createdAt: message.createdAt.toISOString(),
  };
}
