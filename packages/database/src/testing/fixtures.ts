// Shared tenancy fixtures for integration tests in this package and in the apps. Test support
// only: exported as the package's `./testing` entry point, never from the main one, and
// tenant-static.spec.ts allows importing it only in *.spec.ts files.
//
// resolveai_app has no DELETE, and TEN-4 needs data that survives across transactions, so these
// rows are created once and kept: fixed IDs plus ON CONFLICT DO NOTHING make every rerun
// harmless. Locally they stay in the development database; CI starts from an empty database.
import type { Database } from '../client.js';
import { memberships, organizations, users } from '../schema/index.js';
import { withSystemOrganizationContext } from '../tenant.js';

export const ORG_A = 'a0000000-0000-4000-8000-00000000000a';
export const ORG_B = 'b0000000-0000-4000-8000-00000000000b';
export const ORG_A_SLUG = 'isolation-test-a';
export const ORG_B_SLUG = 'isolation-test-b';
export const ORG_A_NAME = 'Isolation test A';
export const ORG_B_NAME = 'Isolation test B';

export const USER_U = 'c0000000-0000-4000-8000-0000000000c1'; // admin in A and customer in B
export const USER_V = 'c0000000-0000-4000-8000-0000000000c2'; // agent in B only
export const USER_W = 'c0000000-0000-4000-8000-0000000000c3'; // deactivated agent in A only
// M2-6 (CUS-2): customers with memberships in two organizations.
export const USER_X = 'c0000000-0000-4000-8000-0000000000c4'; // active customer in A and in B
export const USER_Y = 'c0000000-0000-4000-8000-0000000000c5'; // active customer in A, deactivated customer in B

// The auth user IDs the fake auth provider is told about (the fixture users' auth_user_id values).
export const USER_X_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d4';
export const USER_Y_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d5';

export const MEMBERSHIP_UA = 'e0000000-0000-4000-8000-0000000000e1';
export const MEMBERSHIP_UB = 'e0000000-0000-4000-8000-0000000000e2';
export const MEMBERSHIP_VB = 'e0000000-0000-4000-8000-0000000000e3';
export const MEMBERSHIP_WA = 'e0000000-0000-4000-8000-0000000000e4';
export const MEMBERSHIP_XA = 'e0000000-0000-4000-8000-0000000000e5';
export const MEMBERSHIP_XB = 'e0000000-0000-4000-8000-0000000000e6';
export const MEMBERSHIP_YA = 'e0000000-0000-4000-8000-0000000000e7';
export const MEMBERSHIP_YB = 'e0000000-0000-4000-8000-0000000000e8';

/** Creates the fixture users, organizations and memberships if they do not exist yet. */
export async function ensureTenancyFixtures(database: Database): Promise<void> {
  await database.db
    .insert(users)
    .values([
      { id: USER_U, authUserId: 'd0000000-0000-4000-8000-0000000000d1' },
      { id: USER_V, authUserId: 'd0000000-0000-4000-8000-0000000000d2' },
      { id: USER_W, authUserId: 'd0000000-0000-4000-8000-0000000000d3' },
      { id: USER_X, authUserId: USER_X_AUTH_ID },
      { id: USER_Y, authUserId: USER_Y_AUTH_ID },
    ])
    .onConflictDoNothing();
  await withSystemOrganizationContext(database, { organizationId: ORG_A }, async (tx) => {
    await tx.insert(organizations).values({ id: ORG_A, name: ORG_A_NAME, slug: ORG_A_SLUG }).onConflictDoNothing();
    await tx
      .insert(memberships)
      .values([
        { id: MEMBERSHIP_UA, organizationId: ORG_A, userId: USER_U, role: 'admin' },
        { id: MEMBERSHIP_WA, organizationId: ORG_A, userId: USER_W, role: 'agent', status: 'deactivated' },
        { id: MEMBERSHIP_XA, organizationId: ORG_A, userId: USER_X, role: 'customer' },
        { id: MEMBERSHIP_YA, organizationId: ORG_A, userId: USER_Y, role: 'customer' },
      ])
      .onConflictDoNothing();
  });
  await withSystemOrganizationContext(database, { organizationId: ORG_B }, async (tx) => {
    await tx.insert(organizations).values({ id: ORG_B, name: ORG_B_NAME, slug: ORG_B_SLUG }).onConflictDoNothing();
    await tx
      .insert(memberships)
      .values([
        { id: MEMBERSHIP_UB, organizationId: ORG_B, userId: USER_U, role: 'customer' },
        { id: MEMBERSHIP_VB, organizationId: ORG_B, userId: USER_V, role: 'agent' },
        { id: MEMBERSHIP_XB, organizationId: ORG_B, userId: USER_X, role: 'customer' },
        { id: MEMBERSHIP_YB, organizationId: ORG_B, userId: USER_Y, role: 'customer', status: 'deactivated' },
      ])
      .onConflictDoNothing();
  });
}

/**
 * Test-only: adds an active membership with `role` in an organization a test created itself, for
 * staff roles the API can't create yet (invitations are TEN-10), and returns its ID. The fixture
 * organizations are refused: resolveai_app has no DELETE, so a row added there would stay for good.
 * The user must already exist (signing in creates it). `status` defaults to `active`; a test that
 * needs a deactivated member (an ineligible assignee, INV-2) passes `deactivated`. Only *.spec.ts
 * files may use this (tenant-static.spec.ts).
 */
export async function addMemberForTest(
  database: Database,
  input: {
    organizationId: string;
    userId: string;
    role: 'admin' | 'manager' | 'agent' | 'customer';
    status?: 'active' | 'deactivated';
    /** The display email (M3-5a-2), stored as given: the column's check decides what is valid. */
    email?: string;
  },
): Promise<string> {
  if (input.organizationId === ORG_A || input.organizationId === ORG_B) {
    throw new Error('addMemberForTest must not write into the shared fixture organizations');
  }
  return withSystemOrganizationContext(database, { organizationId: input.organizationId }, async (tx) => {
    const [membership] = await tx
      .insert(memberships)
      .values({
        organizationId: input.organizationId,
        userId: input.userId,
        role: input.role,
        ...(input.status ? { status: input.status } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
      })
      .returning({ id: memberships.id });
    return membership!.id;
  });
}
