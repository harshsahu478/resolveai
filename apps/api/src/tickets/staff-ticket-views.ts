// What staff see of a ticket (PRD §3.3 "View all org tickets and threads, including internal
// notes", TKT-2, TKT-5; M3-4).
//
// Like the customer views, every response is built here field by field: never a spread, never a
// database row. A column added to the tickets table later stays internal until someone decides
// otherwise. What is deliberately left out:
// - Membership, user and organization IDs, and the raw reference number. Who is assigned is shown
//   as `unassigned`, `you` or `other`, and a person as the email copy kept on their membership
//   (`memberships.email`, M3-5a-2), which is null for older memberships. Nothing here is ever
//   shown to a customer: the customer views (ticket-views.ts) have no person labels at all.
// - Message bodies in a list: only the detail carries them.
import type { TicketMessageRecord, TicketRecord } from '@resolveai/database';
import type {
  StaffAssignment,
  StaffTicketDetailTicket,
  StaffTicketMessage,
  StaffTicketSummary,
} from '@resolveai/validation';
import { formatReference } from './ticket-views.js';

/** Emails by membership ID, from `getMembershipEmails`. A missing entry reads as an unknown email. */
export type EmailLookup = ReadonlyMap<string, string | null>;

function assignmentOf(ticket: TicketRecord, callerMembershipId: string): StaffAssignment {
  if (ticket.assigneeId === null) return 'unassigned';
  return ticket.assigneeId === callerMembershipId ? 'you' : 'other';
}

/** The membership IDs whose emails these tickets need: one lookup per request. */
export function personIdsOf(tickets: readonly TicketRecord[]): string[] {
  return tickets.flatMap((ticket) => (ticket.assigneeId ? [ticket.requesterId, ticket.assigneeId] : [ticket.requesterId]));
}

export function toStaffTicketSummary(
  ticket: TicketRecord,
  callerMembershipId: string,
  emails: EmailLookup,
): StaffTicketSummary {
  return {
    id: ticket.id,
    reference: formatReference(ticket.number),
    subject: ticket.subject,
    category: ticket.category,
    status: ticket.status,
    escalated: ticket.escalated,
    assignment: assignmentOf(ticket, callerMembershipId),
    requester: { email: emails.get(ticket.requesterId) ?? null },
    assignee: ticket.assigneeId ? { email: emails.get(ticket.assigneeId) ?? null } : null,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
  };
}

export function toStaffTicketDetailTicket(
  ticket: TicketRecord,
  callerMembershipId: string,
  emails: EmailLookup,
): StaffTicketDetailTicket {
  return {
    ...toStaffTicketSummary(ticket, callerMembershipId, emails),
    firstResponseAt: ticket.firstResponseAt ? ticket.firstResponseAt.toISOString() : null,
    resolvedAt: ticket.resolvedAt ? ticket.resolvedAt.toISOString() : null,
  };
}

/** The message the caller has just written, as the reply and note routes answer it. */
export function toPostedStaffMessage(
  stored: { readonly id: string; readonly createdAt: Date },
  body: string,
  visibility: TicketMessageRecord['visibility'],
): StaffTicketMessage {
  return { id: stored.id, body, visibility, author: 'staff', isYou: true, createdAt: stored.createdAt.toISOString() };
}

/**
 * A message as staff see it. Only the ticket's requester is a customer and only staff otherwise
 * write on a ticket, so the author kind needs no role column.
 */
export function toStaffTicketMessage(
  message: TicketMessageRecord,
  requesterMembershipId: string,
  callerMembershipId: string,
): StaffTicketMessage {
  return {
    id: message.id,
    body: message.body,
    visibility: message.visibility,
    author: message.authorId === requesterMembershipId ? 'customer' : 'staff',
    isYou: message.authorId === callerMembershipId,
    createdAt: message.createdAt.toISOString(),
  };
}
