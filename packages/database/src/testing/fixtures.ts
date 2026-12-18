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

export const MEMBERSHIP_UA = 'e0000000-0000-4000-8000-0000000000e1';
export const MEMBERSHIP_UB = 'e0000000-0000-4000-8000-0000000000e2';
export const MEMBERSHIP_VB = 'e0000000-0000-4000-8000-0000000000e3';
export const MEMBERSHIP_WA = 'e0000000-0000-4000-8000-0000000000e4';

/** Creates the fixture users, organizations and memberships if they do not exist yet. */
export async function ensureTenancyFixtures(database: Database): Promise<void> {
  await database.db
    .insert(users)
    .values([
      { id: USER_U, authUserId: 'd0000000-0000-4000-8000-0000000000d1' },
      { id: USER_V, authUserId: 'd0000000-0000-4000-8000-0000000000d2' },
      { id: USER_W, authUserId: 'd0000000-0000-4000-8000-0000000000d3' },
    ])
    .onConflictDoNothing();
  await withSystemOrganizationContext(database, { organizationId: ORG_A }, async (tx) => {
    await tx.insert(organizations).values({ id: ORG_A, name: ORG_A_NAME, slug: ORG_A_SLUG }).onConflictDoNothing();
    await tx
      .insert(memberships)
      .values([
        { id: MEMBERSHIP_UA, organizationId: ORG_A, userId: USER_U, role: 'admin' },
        { id: MEMBERSHIP_WA, organizationId: ORG_A, userId: USER_W, role: 'agent', status: 'deactivated' },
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
      ])
      .onConflictDoNothing();
  });
}
