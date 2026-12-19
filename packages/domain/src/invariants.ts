// INV-2 and the shape every ticket state must have (PRD §3.4, §4.1). INV-4 and INV-5 are rules
// about who may do what, so they live next to the commands they restrict (lifecycle.ts).
import { isStaffRole } from './roles.js';
import type { AssignmentTarget, TicketState } from './ticket.js';

/**
 * A ticket's status and assignee agree (follows from §4.1):
 * - `open` has no assignee (L2 assigns, L7 reopens an unassigned ticket, L8 removes the assignee);
 * - `in_progress` and `pending_customer` have one;
 * - `resolved` may have either ("a resolved ticket that loses its assignee stays resolved").
 * The database mirrors this with a check constraint (M3-2).
 */
export function isConsistent(state: TicketState): boolean {
  switch (state.status) {
    case 'open':
      return state.assigneeId === null;
    case 'in_progress':
    case 'pending_customer':
      return state.assigneeId !== null;
    case 'resolved':
      return true;
  }
}

/**
 * INV-2: an assignee must be an active staff member of the ticket's own organization. A customer,
 * a deactivated member or a member of another organization is never eligible.
 */
export function isEligibleAssignee(target: AssignmentTarget, organizationId: string): boolean {
  return target.active && isStaffRole(target.role) && target.organizationId === organizationId;
}
