// Member roles and actors (PRD §3.2, D10). Defined here so the domain imports nothing: the values
// must match the database enum `membership_role`, which a test checks when it exists (M3-2).

export const MEMBER_ROLES = ['admin', 'manager', 'agent', 'customer'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** Staff roles are cumulative: Admin ⊇ Manager ⊇ Agent (D10). Customer is separate. */
export type StaffRole = Exclude<MemberRole, 'customer'>;

export function isStaffRole(role: MemberRole): role is StaffRole {
  return role !== 'customer';
}

/** "Manager+" in the PRD. */
export function isManagerOrAbove(role: MemberRole): boolean {
  return role === 'admin' || role === 'manager';
}

/** A person acting through an active membership in the ticket's organization. */
export interface MemberActor {
  readonly kind: 'member';
  readonly membershipId: string;
  readonly role: MemberRole;
}

/** The system itself, for example INV-3 when an assignee is deactivated. */
export interface SystemActor {
  readonly kind: 'system';
}

export type Actor = MemberActor | SystemActor;
