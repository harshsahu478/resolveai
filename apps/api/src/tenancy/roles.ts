import type { MembershipRole } from '@resolveai/database';

/**
 * The staff roles. They are cumulative, admin ⊇ manager ⊇ agent (PRD D10); customer is a separate,
 * non-staff role (PRD §3.2). The single source for every staff-or-customer decision in the API.
 */
export const STAFF_ROLES: ReadonlySet<MembershipRole> = new Set<MembershipRole>(['admin', 'manager', 'agent']);

export function isStaffRole(role: MembershipRole): boolean {
  return STAFF_ROLES.has(role);
}
