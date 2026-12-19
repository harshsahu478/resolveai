// Ticket state as the rules see it (PRD §4.1). `closed` is R1.1 (TKT-9, L9) and is not a status here.
import type { MemberRole } from './roles.js';

export const TICKET_STATUSES = ['open', 'in_progress', 'pending_customer', 'resolved'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/**
 * What the rules need to know about one ticket. IDs are membership IDs: the requester is the
 * customer's membership in this organization, the assignee a staff membership. Escalation is a
 * flag independent of status (D11).
 */
export interface TicketState {
  readonly organizationId: string;
  readonly status: TicketStatus;
  readonly requesterId: string;
  /** Zero or one assignee (INV-2). */
  readonly assigneeId: string | null;
  readonly escalated: boolean;
}

/** A candidate assignee, as loaded by the caller from the memberships table (INV-2). */
export interface AssignmentTarget {
  readonly membershipId: string;
  readonly organizationId: string;
  readonly role: MemberRole;
  /** Only an active membership counts (PRD §3.1). */
  readonly active: boolean;
}
