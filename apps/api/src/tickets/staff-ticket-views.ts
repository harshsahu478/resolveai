// What staff see of a ticket (PRD §3.3 "View all org tickets and threads, including internal
// notes", TKT-2, TKT-5; M3-4).
//
// Like the customer views, every response is built here field by field: never a spread, never a
// database row. A column added to the tickets table later stays internal until someone decides
// otherwise. What is deliberately left out:
// - Membership, user and organization IDs, and the raw reference number. Nothing stores a name or
//   an email, so an ID would tell a person nothing, and who is assigned is shown as `unassigned`,
//   `you` or `other`. Who the requester is, and a members list, come with the M3-5a plan.
// - Message bodies in a list: only the detail carries them.
import type { TicketMessageRecord, TicketRecord } from '@resolveai/database';
import { formatReference } from './ticket-views.js';

/** Relative to the caller: no membership ID is sent. */
export type StaffAssignment = 'unassigned' | 'you' | 'other';

/** A ticket in a queue. */
export interface StaffTicketSummary {
  readonly id: string;
  /** Display only (`RAI-1042`): never an access key. */
  readonly reference: string;
  readonly subject: string;
  readonly category: string | null;
  readonly status: TicketRecord['status'];
  /** What the Escalated queue lists (ESC-3). */
  readonly escalated: boolean;
  readonly assignment: StaffAssignment;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The ticket in the detail view: the summary plus the timestamps SLA tracking will use (TKT-8). */
export interface StaffTicketDetailTicket extends StaffTicketSummary {
  readonly firstResponseAt: string | null;
  readonly resolvedAt: string | null;
}

export interface StaffTicketMessage {
  readonly id: string;
  readonly body: string;
  /** Staff see both kinds, visually distinguished (TKT-2). */
  readonly visibility: TicketMessageRecord['visibility'];
  /** The requester or a staff member. No membership or user IDs. */
  readonly author: 'customer' | 'staff';
  /** True for the caller's own messages. */
  readonly isYou: boolean;
  readonly createdAt: string;
}

export interface StaffTicketDetail {
  readonly ticket: StaffTicketDetailTicket;
  readonly messages: StaffTicketMessage[];
}

/** What a ticket command (claim, assign, unassign, resolve) answers: the ticket as it is now. */
export interface StaffTicketCommandResult {
  readonly ticket: StaffTicketDetailTicket;
}

export interface StaffTicketPage {
  readonly items: StaffTicketSummary[];
  readonly nextCursor: string | null;
}

function assignmentOf(ticket: TicketRecord, callerMembershipId: string): StaffAssignment {
  if (ticket.assigneeId === null) return 'unassigned';
  return ticket.assigneeId === callerMembershipId ? 'you' : 'other';
}

export function toStaffTicketSummary(ticket: TicketRecord, callerMembershipId: string): StaffTicketSummary {
  return {
    id: ticket.id,
    reference: formatReference(ticket.number),
    subject: ticket.subject,
    category: ticket.category,
    status: ticket.status,
    escalated: ticket.escalated,
    assignment: assignmentOf(ticket, callerMembershipId),
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
  };
}

export function toStaffTicketDetailTicket(ticket: TicketRecord, callerMembershipId: string): StaffTicketDetailTicket {
  return {
    ...toStaffTicketSummary(ticket, callerMembershipId),
    firstResponseAt: ticket.firstResponseAt ? ticket.firstResponseAt.toISOString() : null,
    resolvedAt: ticket.resolvedAt ? ticket.resolvedAt.toISOString() : null,
  };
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
