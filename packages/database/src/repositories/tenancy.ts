// Tenancy queries that run before an organization context exists (ARCHITECTURE §5.2, §7.3).
import { and, eq, sql } from 'drizzle-orm';
import { memberships, organizations } from '../schema/index.js';
import type { MembershipRole, UserTransaction } from '../tenant.js';

/** The organization a URL slug names, and the caller's active membership in it. */
export interface ActiveMembershipBySlug {
  readonly organization: { readonly id: string; readonly name: string; readonly slug: string };
  readonly membership: { readonly id: string; readonly role: MembershipRole };
}

/**
 * Finds the organization with this slug, but only if the context user has an active membership
 * in it. Returns undefined both when the slug does not exist and when the user is not an active
 * member, so callers cannot tell the two apart (another org's existence stays hidden: 404).
 *
 * Filtered on the context user explicitly (application-level scoping is the primary control);
 * RLS on both tables is the backstop.
 */
export async function findActiveMembershipBySlug(
  tx: UserTransaction,
  slug: string,
): Promise<ActiveMembershipBySlug | undefined> {
  const [row] = await tx
    .select({
      organizationId: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      membershipId: memberships.id,
      role: memberships.role,
    })
    .from(organizations)
    .innerJoin(memberships, eq(memberships.organizationId, organizations.id))
    .where(
      and(
        eq(organizations.slug, slug),
        eq(memberships.userId, sql`resolveai.current_user_id()`),
        eq(memberships.status, 'active'),
      ),
    )
    .limit(1);
  if (!row) return undefined;
  return {
    organization: { id: row.organizationId, name: row.name, slug: row.slug },
    membership: { id: row.membershipId, role: row.role },
  };
}
