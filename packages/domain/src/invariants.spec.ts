// PRD §3.4: INV-2, INV-4 and INV-5, plus the status/assignee consistency the lifecycle relies on.
import { describe, expect, it } from 'vitest';
import { applyCommand, isConsistent, isEligibleAssignee, type TicketStatus } from './index.js';
import { admin, agentA, agentB, assignedTo, customer, manager, ORG, OTHER_ORG, target, ticket } from './test-fixtures.js';

describe('INV-2: a ticket has zero or one assignee, an active staff member of its organization', () => {
  it.each([
    ['an active agent of the organization', target(), true],
    ['an active manager', target({ role: 'manager' }), true],
    ['an active admin', target({ role: 'admin' }), true],
    ['a customer', target({ role: 'customer' }), false],
    ['a deactivated member', target({ active: false }), false],
    ['a member of another organization', target({ organizationId: OTHER_ORG }), false],
  ])('%s is eligible: %s', (_name, candidate, eligible) => {
    expect(isEligibleAssignee(candidate, ORG)).toBe(eligible);
  });

  it.each([
    ['a customer', target({ role: 'customer' })],
    ['a deactivated member', target({ active: false })],
    ['a member of another organization', target({ organizationId: OTHER_ORG })],
  ])('assigning %s is refused as an invalid assignee, and the ticket is unchanged', (_name, candidate) => {
    expect(applyCommand(ticket(), { type: 'assign', target: candidate }, manager)).toEqual({ ok: false, reason: 'invalid_assignee' });
  });

  it('a permission failure is reported before the assignee is looked at', () => {
    const outcome = applyCommand(ticket(), { type: 'assign', target: target({ role: 'customer' }) }, agentA);
    expect(outcome).toEqual({ ok: false, reason: 'forbidden' });
  });

  it('reassigning replaces the one assignee: there is never a second', () => {
    const outcome = applyCommand(assignedTo(agentA), { type: 'assign', target: target() }, admin);
    if (!outcome.ok) throw new Error('expected the command to be applied');
    expect(outcome.state.assigneeId).toBe(agentB.membershipId);
    expect(outcome.assignmentChange).toEqual({ from: agentA.membershipId, to: agentB.membershipId });
  });
});

describe('INV-4: on an unassigned ticket only Manager+ can reply publicly, and doing so assigns them', () => {
  it('an agent cannot reply on an unassigned ticket', () => {
    expect(applyCommand(ticket(), { type: 'staff_reply' }, agentA)).toEqual({ ok: false, reason: 'forbidden' });
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
  ] as const)('a reply by %s on an unassigned ticket makes them the assignee', (_name, actor) => {
    const outcome = applyCommand(ticket(), { type: 'staff_reply' }, actor);
    if (!outcome.ok) throw new Error('expected the command to be applied');
    expect(outcome.state.assigneeId).toBe(actor.membershipId);
    expect(outcome.assignmentChange).toEqual({ from: null, to: actor.membershipId });
  });
  // The other half of INV-4, approving an AI suggestion, arrives with M5.
});

describe('INV-5: while a ticket is escalated, only Manager+ can resolve it, which clears the flag', () => {
  const escalated = assignedTo(agentA, 'in_progress', true);

  it('the assignee agent is refused', () => {
    expect(applyCommand(escalated, { type: 'resolve' }, agentA)).toEqual({ ok: false, reason: 'forbidden' });
  });

  it('a customer is refused', () => {
    expect(applyCommand(escalated, { type: 'resolve' }, customer)).toEqual({ ok: false, reason: 'forbidden' });
  });

  it.each([
    ['admin', admin],
    ['manager', manager],
  ] as const)('%s resolves it: the flag is cleared and the outcome says so for the audit event', (_name, actor) => {
    const outcome = applyCommand(escalated, { type: 'resolve' }, actor);
    if (!outcome.ok) throw new Error('expected the command to be applied');
    expect(outcome.state.escalated).toBe(false);
    expect(outcome.escalationCleared).toBe(true);
  });

  it('an escalated ticket that is not resolved keeps its flag through other commands', () => {
    const outcome = applyCommand(escalated, { type: 'staff_reply' }, agentA);
    if (!outcome.ok) throw new Error('expected the command to be applied');
    expect(outcome.state.escalated).toBe(true);
  });
});

describe('status and assignee agree (§4.1)', () => {
  it.each([
    ['open', null, true],
    ['open', 'm-agent-a', false],
    ['in_progress', 'm-agent-a', true],
    ['in_progress', null, false],
    ['pending_customer', 'm-agent-a', true],
    ['pending_customer', null, false],
    ['resolved', 'm-agent-a', true],
    ['resolved', null, true],
  ] as [TicketStatus, string | null, boolean][])('%s with assignee %s is consistent: %s', (status, assigneeId, consistent) => {
    expect(isConsistent(ticket({ status, assigneeId }))).toBe(consistent);
  });
});
