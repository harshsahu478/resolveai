// Customer portal registration (M2-4; PRD AUTH-4, CUS-1, D9; ARCHITECTURE §11.2).
import { and, eq } from 'drizzle-orm';
import { recordAuditEvent } from '../audit.js';
import type { Database } from '../client.js';
import { memberships, organizations } from '../schema/index.js';
import { normalizeMembershipEmail } from './membership-email.js';
import { type SlugLookupTransaction, withOrganizationSlugLookup, withSystemOrganizationContext } from '../tenant.js';

/** The only organization columns a non-member may receive. */
export interface PortalOrganization {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

/**
 * - `created`: a new active Customer membership (and its audit event).
 * - `already_customer`: the user already is an active Customer there; nothing was written.
 * - `staff_member`: the user is active staff there; one role per user per organization.
 * - `deactivated`: the user's membership there is deactivated; registering never reactivates it.
 */
export type CustomerRegistrationOutcome = 'created' | 'already_customer' | 'staff_member' | 'deactivated';

export interface CustomerRegistration {
  readonly outcome: CustomerRegistrationOutcome;
  readonly organization: PortalOrganization;
}

export interface RegisterCustomerInput {
  /** The portal's slug, from the URL, already validated by the caller. */
  readonly slug: string;
  /** The signed-in, verified user (AUTH-1, CUS-1): never derived from an email address. */
  readonly userId: string;
  /**
   * The caller's verified email from the access-token claims, copied onto a new membership for
   * display (M3-5a-2). Never audited, never logged; null if it does not fit. An existing
   * membership is never updated with it.
   */
  readonly email?: string | undefined;
  /** The client IP for the audit event (AUD-2). */
  readonly ip?: string;
}

/**
 * The organization with this exact slug, seen by a non-member. RLS exposes the whole row, so only
 * id, name and slug are selected (a test pins the table's columns).
 */
export async function findOrganizationBySlug(
  tx: SlugLookupTransaction,
  slug: string,
): Promise<PortalOrganization | undefined> {
  const [row] = await tx
    .select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
    .from(organizations)
    .where(eq(organizations.slug, slug))
    .limit(1);
  return row;
}

/**
 * Makes the user a Customer of the portal's organization (CUS-1): open registration in R1-A.
 * Returns 'not_found' for an unknown slug.
 *
 * Two transactions: the slug lookup (no organization, no user), then the enrollment in a system
 * context for that organization, like organization creation. The unique constraint on
 * (organization_id, user_id) decides between concurrent requests, so exactly one creates the
 * membership and writes the event; the others report what exists. This file is on the
 * withSystemOrganizationContext and withOrganizationSlugLookup allowlists in tenant-static.spec.ts.
 */
export async function registerCustomerBySlug(
  database: Database,
  input: RegisterCustomerInput,
): Promise<CustomerRegistration | 'not_found'> {
  const organization = await withOrganizationSlugLookup(database, { slug: input.slug }, (tx) =>
    findOrganizationBySlug(tx, input.slug),
  );
  if (!organization) return 'not_found';

  // CUS-5 (R1.1): the optional allowed-email-domains check goes here, before the insert. Existing
  // memberships are unaffected by it. users stores no email, so it needs the verified email from
  // the auth provider (for example the access-token claims); planned with CUS-5.

  return withSystemOrganizationContext(database, { organizationId: organization.id }, async (tx) => {
    const [created] = await tx
      .insert(memberships)
      .values({
        organizationId: organization.id,
        userId: input.userId,
        role: 'customer',
        status: 'active',
        email: normalizeMembershipEmail(input.email),
      })
      .onConflictDoNothing({ target: [memberships.organizationId, memberships.userId] })
      .returning({ id: memberships.id });
    if (created) {
      await recordAuditEvent(tx, {
        actor: { type: 'user', userId: input.userId },
        action: 'membership.created',
        target: { type: 'membership', id: created.id },
        ip: input.ip,
        after: { userId: input.userId, role: 'customer' },
      });
      return { outcome: 'created', organization };
    }

    const [existing] = await tx
      .select({ role: memberships.role, status: memberships.status })
      .from(memberships)
      .where(and(eq(memberships.organizationId, organization.id), eq(memberships.userId, input.userId)))
      .limit(1);
    // The conflict means the row exists, and the system context for this org can see it.
    if (!existing) throw new Error('portal registration: membership conflict without a visible membership');
    if (existing.status !== 'active') return { outcome: 'deactivated', organization };
    return { outcome: existing.role === 'customer' ? 'already_customer' : 'staff_member', organization };
  });
}
