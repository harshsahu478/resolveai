// The ticket lifecycle (PRD §4.1, L1–L8), INV-2, INV-4 and INV-5 as one pure decision function.
// No I/O: the caller loads the ticket and the actor's membership, calls `applyCommand`, and stores
// the result and an audit event per change in one transaction (M3-5).
//
// Only the transitions in §4.1 exist: every other change is rejected (TKT-3). There is no
// standalone "set status" command; "Change status" in §3.3 is exercised through resolving (L5) and
// the replier's choice to stay `in_progress` (L3).
import { isConsistent, isEligibleAssignee } from './invariants.js';
import { can } from './permissions.js';
import { type Actor, isManagerOrAbove, isStaffRole } from './roles.js';
import type { AssignmentTarget, TicketState, TicketStatus } from './ticket.js';

/** The rule numbers of PRD §4.1. L9 (closed) is R1.1. */
export type LifecycleRule = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L7' | 'L8';

export interface StatusChange {
  readonly rule: LifecycleRule;
  /** `null` only for L1, where the ticket did not exist before. */
  readonly from: TicketStatus | null;
  readonly to: TicketStatus;
}

/** Why a command was refused. The API maps `forbidden` to 403 and the other two to 422. */
export type Rejection = 'forbidden' | 'invalid_transition' | 'invalid_assignee';

export interface Applied {
  readonly ok: true;
  readonly state: TicketState;
  /** In the order applied: a Manager+ reply on an unassigned ticket is L2 then L3. */
  readonly statusChanges: readonly StatusChange[];
  readonly assignmentChange: { readonly from: string | null; readonly to: string | null } | null;
  /** INV-5: resolving an escalated ticket clears the flag; the audit event carries the actor. */
  readonly escalationCleared: boolean;
}

export interface Rejected {
  readonly ok: false;
  readonly reason: Rejection;
}

export type Outcome = Applied | Rejected;

export type Command =
  | { readonly type: 'self_assign' }
  | { readonly type: 'assign'; readonly target: AssignmentTarget }
  | { readonly type: 'unassign' }
  | { readonly type: 'staff_reply'; readonly keepInProgress?: boolean }
  | { readonly type: 'customer_reply' }
  | { readonly type: 'resolve' }
  | { readonly type: 'deactivate_assignee' }
  | { readonly type: 'internal_note' };

const reject = (reason: Rejection): Rejected => ({ ok: false, reason });

function applied(
  state: TicketState,
  statusChanges: readonly StatusChange[] = [],
  assignmentChange: Applied['assignmentChange'] = null,
  escalationCleared = false,
): Applied {
  return { ok: true, state, statusChanges, assignmentChange, escalationCleared };
}

/** L1: a customer submits a ticket: it starts `open`, unassigned and not escalated. */
export function createTicket(actor: Actor, organizationId: string): Outcome {
  if (actor.kind !== 'member' || !can('create_ticket', actor)) return reject('forbidden');
  const state: TicketState = {
    organizationId,
    status: 'open',
    requesterId: actor.membershipId,
    assigneeId: null,
    escalated: false,
  };
  return applied(state, [{ rule: 'L1', from: null, to: 'open' }]);
}

/**
 * Decides one command on an existing ticket. Permission is checked before the ticket's status, so a
 * caller who may not do something learns that (`forbidden`) and not what state the ticket is in.
 * Throws if the state itself is inconsistent: that is corrupt data, not a user error.
 */
export function applyCommand(state: TicketState, command: Command, actor: Actor): Outcome {
  if (!isConsistent(state)) throw new Error('inconsistent ticket state');

  switch (command.type) {
    case 'self_assign': {
      if (actor.kind !== 'member' || !isStaffRole(actor.role)) return reject('forbidden');
      if (state.assigneeId !== null) {
        // An Agent may not take over an assigned ticket (TKT-4); Manager+ should use `assign`.
        return reject(isManagerOrAbove(actor.role) ? 'invalid_transition' : 'forbidden');
      }
      return assignTo(state, actor.membershipId);
    }

    case 'assign': {
      if (!can('assign_any', actor)) return reject('forbidden');
      if (!isEligibleAssignee(command.target, state.organizationId)) return reject('invalid_assignee'); // INV-2
      if (command.target.membershipId === state.assigneeId) return reject('invalid_transition');
      return assignTo(state, command.target.membershipId);
    }

    case 'unassign': {
      if (actor.kind !== 'member' || !isStaffRole(actor.role)) return reject('forbidden');
      if (state.assigneeId === null) return reject('invalid_transition');
      // Self-removal: any staff member. Removing someone else: Manager+ (interpretation, PRD silent).
      if (!can('unassign_self', actor, state) && !can('unassign_other', actor)) return reject('forbidden');
      return removeAssignee(state);
    }

    case 'staff_reply': {
      // INV-4: on an unassigned ticket the Agent is not "assigned", so only Manager+ gets through.
      if (!can('reply_public', actor, state) || actor.kind !== 'member') return reject('forbidden');
      let next = state;
      const changes: StatusChange[] = [];
      let assignmentChange: Applied['assignmentChange'] = null;
      if (state.assigneeId === null) {
        // A public reply by Manager+ on an unassigned ticket assigns the ticket to the replier (INV-4).
        next = { ...next, assigneeId: actor.membershipId };
        assignmentChange = { from: null, to: actor.membershipId };
        if (state.status === 'open') {
          next = { ...next, status: 'in_progress' };
          changes.push({ rule: 'L2', from: 'open', to: 'in_progress' });
        }
      }
      // L3: the default after a public staff reply; the replier may choose to stay in progress.
      if (next.status === 'in_progress' && command.keepInProgress !== true) {
        next = { ...next, status: 'pending_customer' };
        changes.push({ rule: 'L3', from: 'in_progress', to: 'pending_customer' });
      }
      // A reply on a `pending_customer` or `resolved` ticket changes no status. Interpretation, PRD silent.
      return applied(next, changes, assignmentChange);
    }

    case 'customer_reply': {
      if (!can('reply_public_own', actor, state)) return reject('forbidden');
      if (state.status === 'pending_customer') {
        return applied({ ...state, status: 'in_progress' }, [{ rule: 'L4', from: 'pending_customer', to: 'in_progress' }]);
      }
      if (state.status === 'resolved') {
        // Reopen: back to the assignee (L6) or, with no assignee, to the queue (L7).
        return state.assigneeId !== null
          ? applied({ ...state, status: 'in_progress' }, [{ rule: 'L6', from: 'resolved', to: 'in_progress' }])
          : applied({ ...state, status: 'open' }, [{ rule: 'L7', from: 'resolved', to: 'open' }]);
      }
      return applied(state);
    }

    case 'resolve': {
      if (!can('change_status', actor, state)) return reject('forbidden');
      // INV-5: while escalated, only Manager+ may resolve, even the assignee Agent may not.
      if (state.escalated && !can('resolve_escalated', actor)) return reject('forbidden');
      if (state.status !== 'in_progress' && state.status !== 'pending_customer') return reject('invalid_transition');
      return applied(
        { ...state, status: 'resolved', escalated: false },
        [{ rule: 'L5', from: state.status, to: 'resolved' }],
        null,
        state.escalated,
      );
    }

    case 'deactivate_assignee': {
      // INV-3: the system removes the assignee of a deactivated member; the API trigger is TEN-10.
      if (actor.kind !== 'system') return reject('forbidden');
      if (state.assigneeId === null) return reject('invalid_transition');
      return removeAssignee(state);
    }

    case 'internal_note': {
      // Any staff member may add an internal note to any ticket; it changes no status or assignee.
      return can('add_internal_note', actor) ? applied(state) : reject('forbidden');
    }
  }
}

/** L2: the ticket gets an assignee. An `open` ticket moves to `in_progress`; other statuses stay. */
function assignTo(state: TicketState, assigneeId: string): Applied {
  const assignmentChange = { from: state.assigneeId, to: assigneeId };
  if (state.status === 'open') {
    return applied({ ...state, assigneeId, status: 'in_progress' }, [{ rule: 'L2', from: 'open', to: 'in_progress' }], assignmentChange);
  }
  return applied({ ...state, assigneeId }, [], assignmentChange);
}

/** L8: the assignee is removed. Active tickets go back to `open`; a resolved ticket stays resolved. */
function removeAssignee(state: TicketState): Applied {
  const assignmentChange = { from: state.assigneeId, to: null };
  if (state.status === 'in_progress' || state.status === 'pending_customer') {
    return applied({ ...state, assigneeId: null, status: 'open' }, [{ rule: 'L8', from: state.status, to: 'open' }], assignmentChange);
  }
  return applied({ ...state, assigneeId: null }, [], assignmentChange);
}
