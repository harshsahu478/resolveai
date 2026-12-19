// PRD §4.1 lifecycle L1–L8 and TKT-3 ("every other transition is rejected").
import { describe, expect, it } from 'vitest';
import {
  type Actor,
  type Applied,
  applyCommand,
  type Command,
  createTicket,
  isConsistent,
  type LifecycleRule,
  type Outcome,
  type Rejection,
  type TicketState,
  type TicketStatus,
} from './index.js';
import {
  admin,
  agentA,
  agentB,
  assignedTo,
  customer,
  manager,
  ORG,
  otherCustomer,
  system,
  target,
  ticket,
} from './test-fixtures.js';

function ok(outcome: Outcome): Applied {
  if (!outcome.ok) throw new Error(`expected the command to be applied, got ${outcome.reason}`);
  return outcome;
}

const rejection = (outcome: Outcome): Rejection => {
  if (outcome.ok) throw new Error('expected the command to be rejected');
  return outcome.reason;
};

const changes = (outcome: Applied) => outcome.statusChanges.map(({ rule, from, to }) => [rule, from, to]);

describe('L1: (new) → open, a customer submits', () => {
  it('creates an open, unassigned, unescalated ticket for the requester', () => {
    const outcome = ok(createTicket(customer, ORG));
    expect(outcome.state).toEqual({
      organizationId: ORG,
      status: 'open',
      requesterId: customer.membershipId,
      assigneeId: null,
      escalated: false,
    });
    expect(changes(outcome)).toEqual([['L1', null, 'open']]);
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
    ['agent', agentA],
    ['the system', system],
  ] satisfies [string, Actor][])('is forbidden for %s', (_name, actor) => {
    expect(rejection(createTicket(actor, ORG))).toBe('forbidden');
  });
});

describe('L2: open → in_progress, the ticket gets an assignee', () => {
  it.each([
    ['admin', admin],
    ['manager', manager],
    ['agent', agentA],
  ] as const)('%s self-assigns an unassigned ticket', (_name, actor) => {
    const outcome = ok(applyCommand(ticket(), { type: 'self_assign' }, actor));
    expect(outcome.state).toMatchObject({ status: 'in_progress', assigneeId: actor.membershipId });
    expect(changes(outcome)).toEqual([['L2', 'open', 'in_progress']]);
    expect(outcome.assignmentChange).toEqual({ from: null, to: actor.membershipId });
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
  ] as const)('%s assigns an eligible member', (_name, actor) => {
    const outcome = ok(applyCommand(ticket(), { type: 'assign', target: target() }, actor));
    expect(outcome.state).toMatchObject({ status: 'in_progress', assigneeId: agentB.membershipId });
    expect(changes(outcome)).toEqual([['L2', 'open', 'in_progress']]);
  });

  it.each([
    ['an agent', agentA],
    ['a customer', customer],
    ['the system', system],
  ] satisfies [string, Actor][])('assigning someone is forbidden for %s', (_name, actor) => {
    expect(rejection(applyCommand(ticket(), { type: 'assign', target: target() }, actor))).toBe('forbidden');
  });

  it('self-assigning is forbidden for a customer and for the system', () => {
    expect(rejection(applyCommand(ticket(), { type: 'self_assign' }, customer))).toBe('forbidden');
    expect(rejection(applyCommand(ticket(), { type: 'self_assign' }, system))).toBe('forbidden');
  });

  it('an agent cannot self-assign a ticket that has an assignee; Manager+ is told to use assign', () => {
    expect(rejection(applyCommand(assignedTo(agentA), { type: 'self_assign' }, agentB))).toBe('forbidden');
    expect(rejection(applyCommand(assignedTo(agentA), { type: 'self_assign' }, manager))).toBe('invalid_transition');
  });

  it('assigning a resolved ticket keeps it resolved', () => {
    const outcome = ok(applyCommand(ticket({ status: 'resolved' }), { type: 'self_assign' }, agentA));
    expect(outcome.state).toMatchObject({ status: 'resolved', assigneeId: agentA.membershipId });
    expect(outcome.statusChanges).toEqual([]);
  });

  it('reassigning keeps the status and replaces the single assignee', () => {
    const outcome = ok(applyCommand(assignedTo(agentA, 'pending_customer'), { type: 'assign', target: target() }, manager));
    expect(outcome.state).toMatchObject({ status: 'pending_customer', assigneeId: agentB.membershipId });
    expect(outcome.statusChanges).toEqual([]);
    expect(outcome.assignmentChange).toEqual({ from: agentA.membershipId, to: agentB.membershipId });
  });

  it('assigning the current assignee again is an invalid transition', () => {
    const outcome = applyCommand(assignedTo(agentB), { type: 'assign', target: target() }, manager);
    expect(rejection(outcome)).toBe('invalid_transition');
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
  ] as const)('a public reply by %s on an unassigned ticket assigns the replier: L2 then L3 (INV-4)', (_name, actor) => {
    const outcome = ok(applyCommand(ticket(), { type: 'staff_reply' }, actor));
    expect(outcome.state).toMatchObject({ status: 'pending_customer', assigneeId: actor.membershipId });
    expect(changes(outcome)).toEqual([
      ['L2', 'open', 'in_progress'],
      ['L3', 'in_progress', 'pending_customer'],
    ]);
    expect(outcome.assignmentChange).toEqual({ from: null, to: actor.membershipId });
  });

  it('the same reply with "keep in progress" stops at L2', () => {
    const outcome = ok(applyCommand(ticket(), { type: 'staff_reply', keepInProgress: true }, manager));
    expect(outcome.state).toMatchObject({ status: 'in_progress', assigneeId: manager.membershipId });
    expect(changes(outcome)).toEqual([['L2', 'open', 'in_progress']]);
  });
});

describe('L3: in_progress → pending_customer, a public staff reply', () => {
  it('the assignee agent’s reply moves the ticket to pending_customer', () => {
    const outcome = ok(applyCommand(assignedTo(agentA), { type: 'staff_reply' }, agentA));
    expect(outcome.state.status).toBe('pending_customer');
    expect(changes(outcome)).toEqual([['L3', 'in_progress', 'pending_customer']]);
    expect(outcome.assignmentChange).toBeNull();
  });

  it('the replier can keep the ticket in progress', () => {
    const outcome = ok(applyCommand(assignedTo(agentA), { type: 'staff_reply', keepInProgress: true }, agentA));
    expect(outcome.state.status).toBe('in_progress');
    expect(outcome.statusChanges).toEqual([]);
  });

  it('Manager+ may reply on a ticket assigned to someone else, without changing the assignee', () => {
    const outcome = ok(applyCommand(assignedTo(agentA), { type: 'staff_reply' }, manager));
    expect(outcome.state).toMatchObject({ status: 'pending_customer', assigneeId: agentA.membershipId });
  });

  it('a reply on a pending_customer ticket changes no status', () => {
    const outcome = ok(applyCommand(assignedTo(agentA, 'pending_customer'), { type: 'staff_reply' }, agentA));
    expect(outcome.state.status).toBe('pending_customer');
    expect(outcome.statusChanges).toEqual([]);
  });

  it('a reply on a resolved ticket changes no status (interpretation, PRD silent)', () => {
    const outcome = ok(applyCommand(assignedTo(agentA, 'resolved'), { type: 'staff_reply' }, agentA));
    expect(outcome.state.status).toBe('resolved');
    expect(outcome.statusChanges).toEqual([]);
  });

  it('Manager+ replying on a resolved, unassigned ticket assigns the replier and keeps it resolved', () => {
    const outcome = ok(applyCommand(ticket({ status: 'resolved' }), { type: 'staff_reply' }, admin));
    expect(outcome.state).toMatchObject({ status: 'resolved', assigneeId: admin.membershipId });
    expect(outcome.statusChanges).toEqual([]);
  });

  it.each([
    ['an agent who is not the assignee', agentB, assignedTo(agentA)],
    ['an agent on an unassigned ticket (INV-4)', agentA, ticket()],
    ['a customer', customer, assignedTo(agentA)],
    ['the system', system, assignedTo(agentA)],
  ] satisfies [string, Actor, TicketState][])('is forbidden for %s', (_name, actor, state) => {
    expect(rejection(applyCommand(state, { type: 'staff_reply' }, actor))).toBe('forbidden');
  });
});

describe('L4: pending_customer → in_progress, the customer replies', () => {
  it('the requester’s reply returns the ticket to the assignee', () => {
    const outcome = ok(applyCommand(assignedTo(agentA, 'pending_customer'), { type: 'customer_reply' }, customer));
    expect(outcome.state.status).toBe('in_progress');
    expect(changes(outcome)).toEqual([['L4', 'pending_customer', 'in_progress']]);
  });

  it.each([
    ['another customer', otherCustomer],
    ['an agent', agentA],
    ['an admin', admin],
    ['the system', system],
  ] satisfies [string, Actor][])('is forbidden for %s', (_name, actor) => {
    expect(rejection(applyCommand(assignedTo(agentA, 'pending_customer'), { type: 'customer_reply' }, actor))).toBe('forbidden');
  });

  it.each([
    ['open', ticket()],
    ['in_progress', assignedTo(agentA)],
  ])('a reply on an %s ticket changes no status', (_name, state) => {
    const outcome = ok(applyCommand(state, { type: 'customer_reply' }, customer));
    expect(outcome.state.status).toBe(state.status);
    expect(outcome.statusChanges).toEqual([]);
  });
});

describe('L5: in_progress / pending_customer → resolved', () => {
  it.each(['in_progress', 'pending_customer'] as const)('the assignee agent resolves a %s ticket', (status) => {
    const outcome = ok(applyCommand(assignedTo(agentA, status), { type: 'resolve' }, agentA));
    expect(outcome.state.status).toBe('resolved');
    expect(changes(outcome)).toEqual([['L5', status, 'resolved']]);
    expect(outcome.escalationCleared).toBe(false);
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
  ] as const)('%s resolves a ticket assigned to someone else', (_name, actor) => {
    expect(ok(applyCommand(assignedTo(agentA), { type: 'resolve' }, actor)).state.status).toBe('resolved');
  });

  it.each([
    ['an agent who is not the assignee', agentB],
    ['a customer', customer],
    ['the system', system],
  ] satisfies [string, Actor][])('is forbidden for %s', (_name, actor) => {
    expect(rejection(applyCommand(assignedTo(agentA), { type: 'resolve' }, actor))).toBe('forbidden');
  });

  it.each([
    ['an open ticket', ticket()],
    ['an already resolved ticket', assignedTo(agentA, 'resolved')],
  ])('resolving %s is an invalid transition', (_name, state) => {
    expect(rejection(applyCommand(state, { type: 'resolve' }, manager))).toBe('invalid_transition');
  });

  it('INV-5: the assignee agent cannot resolve an escalated ticket', () => {
    expect(rejection(applyCommand(assignedTo(agentA, 'in_progress', true), { type: 'resolve' }, agentA))).toBe('forbidden');
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
  ] as const)('INV-5: %s resolves an escalated ticket, which clears the flag', (_name, actor) => {
    const outcome = ok(applyCommand(assignedTo(agentA, 'in_progress', true), { type: 'resolve' }, actor));
    expect(outcome.state).toMatchObject({ status: 'resolved', escalated: false });
    expect(outcome.escalationCleared).toBe(true);
  });
});

describe('L6 and L7: resolved → in_progress or open, the customer replies', () => {
  it('L6: an assigned ticket goes back to the assignee', () => {
    const outcome = ok(applyCommand(assignedTo(agentA, 'resolved'), { type: 'customer_reply' }, customer));
    expect(outcome.state).toMatchObject({ status: 'in_progress', assigneeId: agentA.membershipId });
    expect(changes(outcome)).toEqual([['L6', 'resolved', 'in_progress']]);
  });

  it('L7: an unassigned ticket goes back to the queue', () => {
    const outcome = ok(applyCommand(ticket({ status: 'resolved' }), { type: 'customer_reply' }, customer));
    expect(outcome.state).toMatchObject({ status: 'open', assigneeId: null });
    expect(changes(outcome)).toEqual([['L7', 'resolved', 'open']]);
  });
});

describe('L8: in_progress / pending_customer → open, the assignee is removed', () => {
  it.each(['in_progress', 'pending_customer'] as const)('the assignee agent unassigns self from a %s ticket', (status) => {
    const outcome = ok(applyCommand(assignedTo(agentA, status), { type: 'unassign' }, agentA));
    expect(outcome.state).toMatchObject({ status: 'open', assigneeId: null });
    expect(changes(outcome)).toEqual([['L8', status, 'open']]);
    expect(outcome.assignmentChange).toEqual({ from: agentA.membershipId, to: null });
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
  ] as const)('%s removes another member’s assignment (interpretation, PRD silent)', (_name, actor) => {
    const outcome = ok(applyCommand(assignedTo(agentA), { type: 'unassign' }, actor));
    expect(outcome.state).toMatchObject({ status: 'open', assigneeId: null });
  });

  it('an agent cannot remove someone else’s assignment', () => {
    expect(rejection(applyCommand(assignedTo(agentA), { type: 'unassign' }, agentB))).toBe('forbidden');
  });

  it.each([
    ['a customer', customer],
    ['the system', system],
  ] satisfies [string, Actor][])('unassigning is forbidden for %s', (_name, actor) => {
    expect(rejection(applyCommand(assignedTo(agentA), { type: 'unassign' }, actor))).toBe('forbidden');
  });

  it('unassigning a ticket with no assignee is an invalid transition', () => {
    expect(rejection(applyCommand(ticket(), { type: 'unassign' }, manager))).toBe('invalid_transition');
  });

  it('a resolved ticket that loses its assignee stays resolved', () => {
    const outcome = ok(applyCommand(assignedTo(agentA, 'resolved'), { type: 'unassign' }, agentA));
    expect(outcome.state).toMatchObject({ status: 'resolved', assigneeId: null });
    expect(outcome.statusChanges).toEqual([]);
  });

  describe('INV-3: the assignee is deactivated (the system acts)', () => {
    it.each(['in_progress', 'pending_customer'] as const)('a %s ticket returns to open', (status) => {
      const outcome = ok(applyCommand(assignedTo(agentA, status), { type: 'deactivate_assignee' }, system));
      expect(outcome.state).toMatchObject({ status: 'open', assigneeId: null });
      expect(changes(outcome)).toEqual([['L8', status, 'open']]);
    });

    it('a resolved ticket stays resolved and loses the assignee', () => {
      const outcome = ok(applyCommand(assignedTo(agentA, 'resolved'), { type: 'deactivate_assignee' }, system));
      expect(outcome.state).toMatchObject({ status: 'resolved', assigneeId: null });
    });

    it('only the system may do it, and there must be an assignee', () => {
      expect(rejection(applyCommand(assignedTo(agentA), { type: 'deactivate_assignee' }, admin))).toBe('forbidden');
      expect(rejection(applyCommand(ticket(), { type: 'deactivate_assignee' }, system))).toBe('invalid_transition');
    });
  });
});

describe('internal notes (§3.3: Admin, Manager and any Agent, on any ticket)', () => {
  it.each([
    ['admin', admin],
    ['manager', manager],
    ['an agent who is not the assignee', agentB],
  ] satisfies [string, Actor][])('are allowed for %s and change nothing', (_name, actor) => {
    const state = assignedTo(agentA);
    const outcome = ok(applyCommand(state, { type: 'internal_note' }, actor));
    expect(outcome.state).toEqual(state);
    expect(outcome.statusChanges).toEqual([]);
  });

  it('are forbidden for a customer', () => {
    expect(rejection(applyCommand(assignedTo(agentA), { type: 'internal_note' }, customer))).toBe('forbidden');
  });
});

it('an inconsistent ticket state is refused loudly, not decided on', () => {
  expect(() => applyCommand(ticket({ status: 'open', assigneeId: agentA.membershipId }), { type: 'resolve' }, manager)).toThrow(
    'inconsistent ticket state',
  );
});

// TKT-3: "Each allowed transition (L1–L8) succeeds for the authorized actor and is audited. Every
// other transition is rejected." The table is typed in from PRD §4.1.
describe('TKT-3: only the transitions of §4.1 ever happen', () => {
  const PRD_TABLE: readonly (readonly [LifecycleRule, TicketStatus | null, TicketStatus])[] = [
    ['L1', null, 'open'],
    ['L2', 'open', 'in_progress'],
    ['L3', 'in_progress', 'pending_customer'],
    ['L4', 'pending_customer', 'in_progress'],
    ['L5', 'in_progress', 'resolved'],
    ['L5', 'pending_customer', 'resolved'],
    ['L6', 'resolved', 'in_progress'],
    ['L7', 'resolved', 'open'],
    ['L8', 'in_progress', 'open'],
    ['L8', 'pending_customer', 'open'],
  ];

  const statuses: TicketStatus[] = ['open', 'in_progress', 'pending_customer', 'resolved'];
  const actors: Actor[] = [admin, manager, agentA, agentB, customer, otherCustomer, system];
  const commands: Command[] = [
    { type: 'self_assign' },
    { type: 'assign', target: target() },
    { type: 'assign', target: target({ role: 'customer' }) },
    { type: 'assign', target: target({ organizationId: 'another-org' }) },
    { type: 'assign', target: target({ active: false }) },
    { type: 'unassign' },
    { type: 'staff_reply' },
    { type: 'staff_reply', keepInProgress: true },
    { type: 'customer_reply' },
    { type: 'resolve' },
    { type: 'deactivate_assignee' },
    { type: 'internal_note' },
  ];
  const states: TicketState[] = statuses
    .flatMap((status) =>
      [null, agentA.membershipId].flatMap((assigneeId) =>
        [false, true].map((escalated) => ticket({ status, assigneeId, escalated })),
      ),
    )
    .filter(isConsistent);

  it('every applied command follows the table, chains from the ticket’s status and ends consistent', () => {
    const seen = new Set<LifecycleRule>();
    let applied = 0;
    for (const state of states) {
      for (const actor of actors) {
        for (const command of commands) {
          const outcome = applyCommand(state, command, actor);
          if (!outcome.ok) continue;
          applied += 1;
          let status: TicketStatus = state.status;
          for (const { rule, from, to } of outcome.statusChanges) {
            expect(PRD_TABLE).toContainEqual([rule, from, to]);
            expect(from).toBe(status);
            status = to;
            seen.add(rule);
          }
          expect(outcome.state.status).toBe(status);
          expect(isConsistent(outcome.state)).toBe(true);
          expect(outcome.state.organizationId).toBe(state.organizationId);
          expect(outcome.state.requesterId).toBe(state.requesterId);
        }
      }
    }
    expect(applied).toBeGreaterThan(0);
    expect([...seen].toSorted((a, b) => a.localeCompare(b))).toEqual(['L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8']);
  });

  it('a rejected command carries only a reason: no state, no changes', () => {
    const outcome = applyCommand(assignedTo(agentA), { type: 'resolve' }, customer);
    expect(outcome).toEqual({ ok: false, reason: 'forbidden' });
  });

  it('a ticket never reaches a status outside the four R1-A statuses (closed is R1.1)', () => {
    for (const state of states) {
      for (const actor of actors) {
        for (const command of commands) {
          const outcome = applyCommand(state, command, actor);
          if (outcome.ok) expect(statuses).toContain(outcome.state.status);
        }
      }
    }
  });
});
