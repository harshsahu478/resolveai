export { isConsistent, isEligibleAssignee } from './invariants.js';
export {
  type Applied,
  applyCommand,
  type Command,
  createTicket,
  type LifecycleRule,
  type Outcome,
  type Rejected,
  type Rejection,
  type StatusChange,
} from './lifecycle.js';
export { ACTIONS, type Action, can } from './permissions.js';
export {
  type Actor,
  isManagerOrAbove,
  isStaffRole,
  MEMBER_ROLES,
  type MemberActor,
  type MemberRole,
  type StaffRole,
  type SystemActor,
} from './roles.js';
export { type AssignmentTarget, TICKET_STATUSES, type TicketState, type TicketStatus } from './ticket.js';
