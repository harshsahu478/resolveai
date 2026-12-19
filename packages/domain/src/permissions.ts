// The R1-A rows of the PRD §3.3 permission matrix for tickets. One `can` answers every cell;
// lifecycle.ts uses it, and the tests check each cell against the PRD table. Rows for later tiers
// (priority and tags TKT-6, manual escalation ESC-2, clearing ESC-4, AI, knowledge, insight,
// organization settings and members) are added when their features ship.
import { type Actor, isManagerOrAbove, isStaffRole } from './roles.js';
import type { TicketState } from './ticket.js';

/** One action per §3.3 row (plus `unassign_other`, an interpretation: see below). */
export const ACTIONS = [
  'view_all_tickets', //  Tickets: read, "View all org tickets and threads, including internal notes"
  'view_own_ticket', //   Tickets: read, "View own tickets in this org (public messages only)"
  'create_ticket', //     Tickets: write, "Create a ticket"
  'reply_public_own', //  "Reply publicly on own ticket"
  'reply_public', //      "Reply publicly" (Agent: assigned only)
  'change_status', //     "Change status (except resolving an escalated ticket)" (Agent: assigned only)
  'resolve_escalated', // "Resolve an escalated ticket"
  'add_internal_note', // "Add internal notes" (Agent: any ticket)
  'self_assign', //       "Self-assign an unassigned ticket"
  'assign_any', //        "Assign or reassign any ticket"
  'unassign_self', //     "Unassign self"
  'unassign_other', //    Interpretation, PRD silent: Manager+ may remove another member's assignment (L8)
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * Whether `actor` may perform `action`. Cells that depend on the ticket (the requester, the
 * assignee, whether it has an assignee) need `ticket`; without it they are denied.
 * Other conditions (the ticket's status, an eligible assignee) are checked by the lifecycle rules.
 */
export function can(action: Action, actor: Actor, ticket?: TicketState): boolean {
  if (actor.kind !== 'member') return false;
  const { role, membershipId } = actor;
  const staff = isStaffRole(role);
  const managerOrAbove = isManagerOrAbove(role);
  const isAssignee = ticket !== undefined && ticket.assigneeId !== null && ticket.assigneeId === membershipId;
  const isRequester = ticket !== undefined && ticket.requesterId === membershipId;

  switch (action) {
    case 'view_all_tickets':
      return staff;
    case 'view_own_ticket':
    case 'reply_public_own':
      return role === 'customer' && isRequester;
    case 'create_ticket':
      return role === 'customer';
    case 'reply_public':
    case 'change_status':
      return managerOrAbove || (role === 'agent' && isAssignee);
    case 'resolve_escalated':
      return managerOrAbove;
    case 'add_internal_note':
      return staff;
    case 'self_assign':
      return staff && ticket !== undefined && ticket.assigneeId === null;
    case 'assign_any':
      return managerOrAbove;
    case 'unassign_self':
      return staff && isAssignee;
    case 'unassign_other':
      // Interpretation, PRD silent: §3.3 lists only "assign or reassign any ticket" and "unassign
      // self", while L8 says "assignee removed". Manager+ may remove anyone's assignment.
      return managerOrAbove;
  }
}
