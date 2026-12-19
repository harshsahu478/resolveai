// The only ways to open a tenant context (ARCHITECTURE §7.3, §11.2; PRD TEN-3, TEN-6, TEN-8,
// CUS-1).
//
// Each helper validates its IDs before opening a transaction, then sets them transaction-locally
// with set_config(..., true) as the transaction's first statement, so the context disappears at
// commit or rollback and can never leak to the next user of a pooled connection (TEN-4).
//
// `work` receives a branded transaction type. Repositories take TenantTransaction,
// UserTransaction or SlugLookupTransaction, never the raw pool, so a tenant query without
// context is a type error.
// RLS in the database stays the backstop.
import { and, eq, sql } from 'drizzle-orm';
import type { Database, Transaction } from './client.js';
import { membershipRole, memberships } from './schema/index.js';

declare const tenantBrand: unique symbol;
declare const userBrand: unique symbol;
declare const slugLookupBrand: unique symbol;

/** A transaction with an organization context set. */
export type TenantTransaction = Transaction & { readonly [tenantBrand]: true };

/** A transaction with only a user context set: no organization is active. */
export type UserTransaction = Transaction & { readonly [userBrand]: true };

/**
 * A transaction with neither an organization nor a user, only a slug to look up: RLS shows at
 * most the one organization with that exact slug, and nothing else.
 */
export type SlugLookupTransaction = Transaction & { readonly [slugLookupBrand]: true };

export type MembershipRole = (typeof membershipRole.enumValues)[number];

/** The caller's active membership in the context organization. */
export interface ActiveMembership {
  readonly id: string;
  readonly role: MembershipRole;
}

export type TenantContextFailure =
  | 'invalid_organization_id'
  | 'invalid_user_id'
  | 'invalid_slug'
  | 'no_active_membership';

const failureMessages: Record<TenantContextFailure, string> = {
  invalid_organization_id: 'tenant context: organizationId is not a valid UUID',
  invalid_user_id: 'tenant context: userId is not a valid UUID',
  invalid_slug: 'tenant context: slug is not a valid organization slug',
  no_active_membership: 'tenant context: the user has no active membership in the organization',
};

/** Thrown before any tenant work runs. The message never contains the IDs themselves. */
export class TenantContextError extends Error {
  readonly reason: TenantContextFailure;

  constructor(reason: TenantContextFailure) {
    super(failureMessages[reason]);
    this.name = 'TenantContextError';
    this.reason = reason;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The organizations_slug_format check (schema/organizations.ts).
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function requireSlug(value: unknown): string {
  if (typeof value !== 'string' || value.length < 3 || value.length > 63 || !SLUG.test(value)) {
    throw new TenantContextError('invalid_slug');
  }
  return value;
}

function requireUuid(value: unknown, failure: TenantContextFailure): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new TenantContextError(failure);
  return value;
}

/** Sets both settings transaction-locally; '' means "not set" to resolveai.current_*_id(). */
async function setContext(tx: Transaction, organizationId: string, userId: string): Promise<void> {
  await tx.execute(sql`
    select set_config('app.current_org_id', ${organizationId}, true),
           set_config('app.current_user_id', ${userId}, true)`);
}

/**
 * For API requests in an organization. Sets the organization and the user, then checks, inside
 * the same transaction, that the user has an active membership there. Without one it throws
 * `no_active_membership`, the transaction rolls back and `work` never runs.
 */
export async function withOrganizationContext<T>(
  database: Database,
  context: { organizationId: string; userId: string },
  work: (tx: TenantTransaction, membership: ActiveMembership) => Promise<T>,
): Promise<T> {
  const organizationId = requireUuid(context.organizationId, 'invalid_organization_id');
  const userId = requireUuid(context.userId, 'invalid_user_id');
  return database.db.transaction(async (tx) => {
    await setContext(tx, organizationId, userId);
    const [membership] = await tx
      .select({ id: memberships.id, role: memberships.role })
      .from(memberships)
      .where(
        and(
          eq(memberships.organizationId, organizationId),
          eq(memberships.userId, userId),
          eq(memberships.status, 'active'),
        ),
      )
      .limit(1);
    if (!membership) throw new TenantContextError('no_active_membership');
    return work(tx as TenantTransaction, membership);
  });
}

/**
 * Organization context with no user and no membership check. Only for worker jobs, which take
 * the organization from the persisted job (TEN-6), and for enrollment flows that create a first
 * membership (organization creation, customer portal sign-up). Every caller is listed in an
 * allowlist in tenant-static.spec.ts, so each new use gets reviewed.
 */
export async function withSystemOrganizationContext<T>(
  database: Database,
  context: { organizationId: string },
  work: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  const organizationId = requireUuid(context.organizationId, 'invalid_organization_id');
  return database.db.transaction(async (tx) => {
    await setContext(tx, organizationId, '');
    return work(tx as TenantTransaction);
  });
}

/**
 * User context with no organization: for resolving memberships and the organization chooser
 * (TEN-8). Only the user's own memberships, and the organizations where one is active, are
 * visible.
 */
export async function withUserContext<T>(
  database: Database,
  context: { userId: string },
  work: (tx: UserTransaction) => Promise<T>,
): Promise<T> {
  const userId = requireUuid(context.userId, 'invalid_user_id');
  return database.db.transaction(async (tx) => {
    await setContext(tx, '', userId);
    return work(tx as UserTransaction);
  });
}

/**
 * Looks up an organization by its exact slug for a caller who is not a member of it yet:
 * customer portal registration (CUS-1, ARCHITECTURE §11.2). No organization and no user are set;
 * the policy organizations_select_by_slug (migration 0007) then shows only the organization with
 * this slug, and memberships and audit events stay invisible. Every caller is listed in an
 * allowlist in tenant-static.spec.ts. RLS exposes whole rows, so callers select only the columns
 * they need.
 */
export async function withOrganizationSlugLookup<T>(
  database: Database,
  context: { slug: string },
  work: (tx: SlugLookupTransaction) => Promise<T>,
): Promise<T> {
  const slug = requireSlug(context.slug);
  return database.db.transaction(async (tx) => {
    await tx.execute(sql`
      select set_config('app.current_org_id', '', true),
             set_config('app.current_user_id', '', true),
             set_config('app.lookup_org_slug', ${slug}, true)`);
    return work(tx as SlugLookupTransaction);
  });
}
