// Shared builders for the specs. Not part of the package: tsconfig.build.json leaves it out.
import type { AssignmentTarget, MemberActor, SystemActor, TicketState } from './index.js';

export const ORG = 'org-1';
export const OTHER_ORG = 'org-2';

export const admin: MemberActor = { kind: 'member', membershipId: 'm-admin', role: 'admin' };
export const manager: MemberActor = { kind: 'member', membershipId: 'm-manager', role: 'manager' };
export const agentA: MemberActor = { kind: 'member', membershipId: 'm-agent-a', role: 'agent' };
export const agentB: MemberActor = { kind: 'member', membershipId: 'm-agent-b', role: 'agent' };
export const customer: MemberActor = { kind: 'member', membershipId: 'm-customer', role: 'customer' };
export const otherCustomer: MemberActor = { kind: 'member', membershipId: 'm-customer-2', role: 'customer' };
export const system: SystemActor = { kind: 'system' };

/** An unassigned `open` ticket of `customer`; override what a test needs. */
export function ticket(overrides: Partial<TicketState> = {}): TicketState {
  return {
    organizationId: ORG,
    status: 'open',
    requesterId: customer.membershipId,
    assigneeId: null,
    escalated: false,
    ...overrides,
  };
}

/** A ticket assigned to `agentA`, in the given status. */
export const assignedTo = (assignee: MemberActor, status: TicketState['status'] = 'in_progress', escalated = false) =>
  ticket({ status, assigneeId: assignee.membershipId, escalated });

/** An eligible assignee unless overridden (INV-2). */
export function target(overrides: Partial<AssignmentTarget> = {}): AssignmentTarget {
  return { membershipId: agentB.membershipId, organizationId: ORG, role: 'agent', active: true, ...overrides };
}
