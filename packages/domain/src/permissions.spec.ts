// PRD §3.3: one test per cell of the R1-A ticket rows. The expectations below are typed in from
// the PRD table, not read from permissions.ts, so a wrong cell there fails here.
//   true         allowed (✅)            false       denied (—)
//   'assigned'   the actor is the ticket's assignee ("assigned only")
//   'requester'  the actor submitted the ticket     'unassigned'  the ticket has no assignee
//   'self'       the actor is the assignee ("unassign self")
import { describe, expect, it } from 'vitest';
import { type Action, ACTIONS, can, type MemberActor, type MemberRole } from './index.js';
import { admin, agentA, agentB, assignedTo, customer, manager, otherCustomer, system, ticket } from './test-fixtures.js';

type Cell = boolean | 'assigned' | 'requester' | 'unassigned' | 'self';
type Row = readonly [action: Action, prdRow: string, cells: Record<MemberRole, Cell>];

const ROWS: readonly Row[] = [
  ['view_all_tickets', 'View all org tickets and threads, including internal notes', { admin: true, manager: true, agent: true, customer: false }],
  ['view_own_ticket', 'View own tickets in this org (public messages only)', { admin: false, manager: false, agent: false, customer: 'requester' }],
  ['create_ticket', 'Create a ticket', { admin: false, manager: false, agent: false, customer: true }],
  ['reply_public_own', 'Reply publicly on own ticket', { admin: false, manager: false, agent: false, customer: 'requester' }],
  ['reply_public', 'Reply publicly', { admin: true, manager: true, agent: 'assigned', customer: false }],
  ['change_status', 'Change status (except resolving an escalated ticket)', { admin: true, manager: true, agent: 'assigned', customer: false }],
  ['resolve_escalated', 'Resolve an escalated ticket', { admin: true, manager: true, agent: false, customer: false }],
  ['add_internal_note', 'Add internal notes', { admin: true, manager: true, agent: true, customer: false }],
  ['self_assign', 'Self-assign an unassigned ticket', { admin: 'unassigned', manager: 'unassigned', agent: 'unassigned', customer: false }],
  ['assign_any', 'Assign or reassign any ticket', { admin: true, manager: true, agent: false, customer: false }],
  ['unassign_self', 'Unassign self', { admin: 'self', manager: 'self', agent: 'self', customer: false }],
  // Interpretation, PRD silent (L8 only says "assignee removed"): Manager+ may remove anyone's.
  ['unassign_other', 'Unassign someone else (interpretation, PRD silent)', { admin: true, manager: true, agent: false, customer: false }],
];

const ACTOR_OF: Record<MemberRole, MemberActor> = { admin, manager, agent: agentA, customer };
const ROLES: readonly MemberRole[] = ['admin', 'manager', 'agent', 'customer'];

describe('PRD §3.3 permission matrix (R1-A ticket rows)', () => {
  it('has one row per action', () => {
    expect(ROWS.map(([action]) => action).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [...ACTIONS].toSorted((a, b) => a.localeCompare(b)),
    );
  });

  describe.each(ROWS)('%s: %s', (action, _prdRow, cells) => {
    it.each(ROLES)('%s', (role) => {
      const actor = ACTOR_OF[role];
      const cell = cells[role];
      // The same ticket relations for every cell: assigned to someone else, to the actor, unassigned.
      const toSomeoneElse = assignedTo(actor.membershipId === agentB.membershipId ? agentA : agentB);
      const toActor = ticket({ status: 'in_progress', assigneeId: actor.membershipId });
      const unassigned = ticket();
      const ownByActor = ticket({ requesterId: actor.membershipId });
      const ofAnother = ticket({ requesterId: otherCustomer.membershipId });
      switch (cell) {
        case true:
          for (const state of [toSomeoneElse, toActor, unassigned]) expect(can(action, actor, state)).toBe(true);
          break;
        case false:
          for (const state of [toSomeoneElse, toActor, unassigned, ownByActor, ofAnother]) {
            expect(can(action, actor, state)).toBe(false);
          }
          break;
        case 'assigned':
        case 'self':
          expect(can(action, actor, toActor)).toBe(true);
          expect(can(action, actor, toSomeoneElse)).toBe(false);
          expect(can(action, actor, unassigned)).toBe(false);
          break;
        case 'requester':
          expect(can(action, actor, ownByActor)).toBe(true);
          expect(can(action, actor, ofAnother)).toBe(false);
          break;
        case 'unassigned':
          expect(can(action, actor, unassigned)).toBe(true);
          expect(can(action, actor, toSomeoneElse)).toBe(false);
          expect(can(action, actor, toActor)).toBe(false);
          break;
      }
    });
  });

  it('the system is not a member: every action is denied', () => {
    for (const action of ACTIONS) expect(can(action, system, assignedTo(agentA))).toBe(false);
  });

  it('an action that depends on the ticket is denied without one', () => {
    for (const action of ['view_own_ticket', 'reply_public_own', 'self_assign', 'unassign_self'] as const) {
      expect(can(action, action === 'view_own_ticket' || action === 'reply_public_own' ? customer : agentA)).toBe(false);
    }
  });
});
