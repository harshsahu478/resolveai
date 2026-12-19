// The display copy of a member's verified email (M3-5a-2; PRD DATA-2/DATA-3).
//
// `memberships.email` exists only so staff can tell people apart: it is copied once, when the
// membership is created, from the verified access-token claim (never from a request body), is not
// refreshed if the account's email changes, and is shown to staff of the same organization only.
// It is never logged and never written to an audit event (audit rows hold IDs only). An erasure
// job must clear it (DATA-2); its retention is decided with DATA-3.
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { memberships } from '../schema/index.js';
import type { MembershipRole, TenantTransaction } from '../tenant.js';

const contextOrganization = sql<string>`resolveai.current_org_id()`;

/** Printable ASCII only, one `@`, no whitespace: always accepted by `memberships_email_format`. */
const SHAPE = /^[\x21-\x7e]+$/;
const MIN_LENGTH = 3;
/** The practical maximum (RFC 5321), the same as the API's `emailSchema` and the database check. */
const MAX_LENGTH = 254;

/**
 * The value to store for a verified email: trimmed and lowercased, or `null` when it does not fit
 * the column's check. A display column must never make creating a membership fail, so anything odd
 * (non-ASCII, no `@`, too long) becomes `null`, which staff see as an unknown email.
 *
 * Stricter than the database check on purpose (ASCII only), so JavaScript and PostgreSQL can never
 * disagree about whitespace or case folding.
 */
export function normalizeMembershipEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value.length < MIN_LENGTH || value.length > MAX_LENGTH || !SHAPE.test(value)) return null;
  const at = value.indexOf('@');
  if (at < 1 || at !== value.lastIndexOf('@') || at === value.length - 1) return null;
  return value;
}

/** One active staff member, as the assignees list needs them. */
export interface StaffMemberSummary {
  readonly id: string;
  readonly role: Exclude<MembershipRole, 'customer'>;
  readonly email: string | null;
}

/**
 * The emails of these memberships of the context organization, by membership ID. An ID of another
 * organization (or an unknown one) is simply absent. Deactivated memberships are included: a
 * ticket still shows who its requester or assignee was.
 */
export async function getMembershipEmails(
  tx: TenantTransaction,
  membershipIds: readonly string[],
): Promise<Map<string, string | null>> {
  const ids = [...new Set(membershipIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: memberships.id, email: memberships.email })
    .from(memberships)
    .where(and(inArray(memberships.id, ids), eq(memberships.organizationId, contextOrganization)));
  return new Map(rows.map((row) => [row.id, row.email]));
}

/**
 * Every active Admin, Manager and Agent of the context organization, sorted by email (unknown
 * emails last) and then by ID. Customers and deactivated members are never listed.
 */
export async function listActiveStaff(tx: TenantTransaction): Promise<StaffMemberSummary[]> {
  const rows = await tx
    .select({ id: memberships.id, role: memberships.role, email: memberships.email })
    .from(memberships)
    .where(
      and(
        eq(memberships.organizationId, contextOrganization),
        eq(memberships.status, 'active'),
        inArray(memberships.role, ['admin', 'manager', 'agent']),
      ),
    )
    .orderBy(sql`${memberships.email} asc nulls last`, asc(memberships.id));
  return rows as StaffMemberSummary[];
}
