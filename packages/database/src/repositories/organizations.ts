// Organization creation and the organization chooser (PRD J1, TEN-8; ARCHITECTURE §11.2).
import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { recordAuditEvent } from '../audit.js';
import type { Database } from '../client.js';
import { memberships, organizations } from '../schema/index.js';
import { normalizeMembershipEmail } from './membership-email.js';
import { type MembershipRole, type UserTransaction, withSystemOrganizationContext } from '../tenant.js';

export interface CreatedOrganization {
  readonly organization: { readonly id: string; readonly name: string; readonly slug: string };
  readonly membership: { readonly id: string; readonly role: 'admin' };
}

export interface CreateOrganizationInput {
  readonly name: string;
  readonly slug: string;
  /** The verified user creating it (AUTH-1), who becomes its Admin (TEN-8). */
  readonly creatorUserId: string;
  /**
   * The creator's verified email from the access-token claims, copied onto the new membership for
   * display (M3-5a-2). Never audited, never logged; anything that does not fit is stored as null.
   */
  readonly creatorEmail?: string | undefined;
  /** The client IP for the audit events (AUD-2). */
  readonly ip?: string;
}

/** The unique constraint that makes slugs global (organizations.ts). */
const SLUG_CONSTRAINT = 'organizations_slug_key';

/**
 * True only for a unique violation (23505) of `organizations_slug_key`. Any other unique violation
 * is a bug, not a taken slug, and must surface as an error. Drizzle wraps driver errors, so the
 * code and constraint may be on the error or on its `cause`.
 */
export function isSlugTakenError(error: unknown): boolean {
  for (const candidate of [error, (error as { cause?: unknown } | null)?.cause]) {
    const { code, constraint } = (candidate ?? {}) as { code?: unknown; constraint?: unknown };
    if (code === '23505') return constraint === SLUG_CONSTRAINT;
  }
  return false;
}

/**
 * Creates an organization with its creator as the active Admin, plus the audit events
 * `organization.created` and `membership.created`, all in one transaction: if any step fails,
 * nothing is kept. Returns 'slug_taken' when the slug already exists; the unique constraint
 * decides, so of two concurrent requests for one slug exactly one wins.
 *
 * An enrollment flow, so it runs in a system context for the new organization (RLS lets an
 * organization be created only by first making its new ID the context). This file is on the
 * withSystemOrganizationContext allowlist in tenant-static.spec.ts.
 */
export async function createOrganizationWithAdmin(
  database: Database,
  input: CreateOrganizationInput,
): Promise<CreatedOrganization | 'slug_taken'> {
  const organizationId = randomUUID();
  const actor = { type: 'user', userId: input.creatorUserId } as const;
  try {
    return await withSystemOrganizationContext(database, { organizationId }, async (tx) => {
      const [organization] = await tx
        .insert(organizations)
        .values({ id: organizationId, name: input.name, slug: input.slug })
        .returning({ id: organizations.id, name: organizations.name, slug: organizations.slug });
      const [membership] = await tx
        .insert(memberships)
        .values({
          organizationId,
          userId: input.creatorUserId,
          role: 'admin',
          status: 'active',
          email: normalizeMembershipEmail(input.creatorEmail),
        })
        .returning({ id: memberships.id });
      await recordAuditEvent(tx, {
        actor,
        action: 'organization.created',
        target: { type: 'organization', id: organizationId },
        ip: input.ip,
        after: { name: organization!.name, slug: organization!.slug },
      });
      await recordAuditEvent(tx, {
        actor,
        action: 'membership.created',
        target: { type: 'membership', id: membership!.id },
        ip: input.ip,
        after: { userId: input.creatorUserId, role: 'admin' },
      });
      return { organization: organization!, membership: { id: membership!.id, role: 'admin' } };
    });
  } catch (error) {
    if (isSlugTakenError(error)) return 'slug_taken';
    throw error;
  }
}

export interface MembershipSummary {
  readonly organization: { readonly id: string; readonly name: string; readonly slug: string };
  readonly role: MembershipRole;
}

/**
 * The context user's active memberships, with their organizations, sorted by name then slug:
 * the organization chooser (TEN-8). Runs in a user-only context, where RLS shows only the user's
 * own memberships and the organizations they are active in; the explicit filters are the
 * application-level control.
 */
export async function listActiveMembershipsForUser(tx: UserTransaction): Promise<MembershipSummary[]> {
  const rows = await tx
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organizationId))
    .where(and(eq(memberships.userId, sql`resolveai.current_user_id()`), eq(memberships.status, 'active')))
    .orderBy(asc(organizations.name), asc(organizations.slug));
  return rows.map(({ id, name, slug, role }) => ({ organization: { id, name, slug }, role }));
}
