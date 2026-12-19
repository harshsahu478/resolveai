// The assignment-target lookup behind INV-2 (M3-5a; PRD TKT-4, INV-2; ARCHITECTURE §7.3).
// Connects as the runtime role resolveai_app. Writes happen only in rolled-back transactions
// (resolveai_app has no DELETE); the lock test writes nothing at all: it takes locks on a fixture
// membership and rolls back.
//
// DATABASE_URL comes from the shell or packages/database/.env (see testing/integration.ts).
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database, type Transaction } from '../client.js';
import { memberships, organizations, users } from '../schema/index.js';
import { type TenantTransaction, withOrganizationContext } from '../tenant.js';
import { MEMBERSHIP_UA, MEMBERSHIP_VB, ORG_B, USER_V, ensureTenancyFixtures } from '../testing/fixtures.js';
import { inCi, inRolledBackTransaction, readAppDatabaseUrl, setTestContext, sqlState } from '../testing/integration.js';
import { getMembershipForAssignment } from './tickets.js';

const databaseUrl = readAppDatabaseUrl();

// The rolled-back test transactions carry a context set by setTestContext, so they stand in for a
// TenantTransaction here; production code gets one only from the helpers in tenant.ts.
const asTenant = (tx: Transaction) => tx as TenantTransaction;

type Role = 'admin' | 'manager' | 'agent' | 'customer';

async function freshOrganization(tx: Transaction): Promise<string> {
  const id = randomUUID();
  await setTestContext(tx, { organizationId: id });
  await tx.insert(organizations).values({ id, name: 'Assignment test', slug: `test-${randomUUID().slice(0, 8)}` });
  return id;
}

async function addMember(tx: Transaction, organizationId: string, role: Role, status: 'active' | 'deactivated' = 'active') {
  const [user] = await tx.insert(users).values({ authUserId: randomUUID() }).returning({ id: users.id });
  const [membership] = await tx
    .insert(memberships)
    .values({ organizationId, userId: user!.id, role, status })
    .returning({ id: memberships.id });
  return membership!.id;
}

describe.skipIf(!databaseUrl && !inCi)('assignment targets (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    // Two connections are open at once in the lock test.
    database = createDatabase(databaseUrl!, { maxConnections: 4 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  describe('getMembershipForAssignment', () => {
    it('returns the organization, role and status of a membership of the context organization', async () => {
      await inRolledBackTransaction(database, async (tx) => {
        const organizationId = await freshOrganization(tx);
        const agent = await addMember(tx, organizationId, 'agent');
        const customer = await addMember(tx, organizationId, 'customer');
        const deactivated = await addMember(tx, organizationId, 'manager', 'deactivated');
        expect(await getMembershipForAssignment(asTenant(tx), agent)).toEqual({
          id: agent,
          organizationId,
          role: 'agent',
          status: 'active',
        });
        expect(await getMembershipForAssignment(asTenant(tx), customer)).toMatchObject({ role: 'customer', status: 'active' });
        expect(await getMembershipForAssignment(asTenant(tx), deactivated)).toMatchObject({
          role: 'manager',
          status: 'deactivated',
        });
      });
    });

    it("another organization's membership, an unknown ID and a malformed ID are all undefined", async () => {
      await inRolledBackTransaction(database, async (tx) => {
        const first = await freshOrganization(tx);
        const mine = await addMember(tx, first, 'agent');
        const second = await freshOrganization(tx); // the context is now on the second organization
        const theirs = await addMember(tx, second, 'agent');
        await setTestContext(tx, { organizationId: first });
        expect(await getMembershipForAssignment(asTenant(tx), mine)).toBeDefined();
        expect(await getMembershipForAssignment(asTenant(tx), theirs)).toBeUndefined();
        expect(await getMembershipForAssignment(asTenant(tx), randomUUID())).toBeUndefined();
        for (const junk of ['', 'RAI-1', '1', 'not-a-uuid', "' or 1=1 --"]) {
          expect(await getMembershipForAssignment(asTenant(tx), junk), junk).toBeUndefined();
        }
      });
    });

    it('sees nothing without a context organization (fails closed)', async () => {
      await inRolledBackTransaction(database, async (tx) => {
        const organizationId = await freshOrganization(tx);
        const agent = await addMember(tx, organizationId, 'agent');
        await setTestContext(tx, {});
        expect(await getMembershipForAssignment(asTenant(tx), agent)).toBeUndefined();
      });
    });
  });

  // The FOR SHARE lock, checked on two connections against a fixture membership (agent V in B).
  // Nothing is written: both transactions only take locks and end. NOWAIT turns "would block" into
  // an immediate error (SQLSTATE 55P03, lock_not_available), so the test can't hang.
  describe('the FOR SHARE lock on the target membership', () => {
    const lockUpdateNoWait = (tx: Transaction) =>
      tx.execute(sql`select id from resolveai.memberships where id = ${MEMBERSHIP_VB} for update nowait`);
    const lockShareNoWait = (tx: Transaction) =>
      tx.execute(sql`select id from resolveai.memberships where id = ${MEMBERSHIP_VB} for share nowait`);

    async function otherConnection(work: (tx: Transaction) => Promise<unknown>): Promise<string> {
      try {
        await withOrganizationContext(database, { organizationId: ORG_B, userId: USER_V }, (tx) => work(tx));
        return 'succeeded';
      } catch (error) {
        return sqlState(error);
      }
    }

    it('control: with no lock held, a second connection can take FOR UPDATE NOWAIT (the test can see a conflict)', async () => {
      expect(await otherConnection(lockUpdateNoWait)).toBe('succeeded');
    });

    it('the lookup is allowed under row-level security as resolveai_app and returns the row', async () => {
      const found = await withOrganizationContext(database, { organizationId: ORG_B, userId: USER_V }, (tx) =>
        getMembershipForAssignment(tx, MEMBERSHIP_VB),
      );
      expect(found).toEqual({ id: MEMBERSHIP_VB, organizationId: ORG_B, role: 'agent', status: 'active' });
    });

    it('while it is held, an update-style lock (what a deactivation takes) on another connection fails with 55P03', async () => {
      const result = await withOrganizationContext(database, { organizationId: ORG_B, userId: USER_V }, async (tx) => {
        const found = await getMembershipForAssignment(tx, MEMBERSHIP_VB);
        const blocked = await otherConnection(lockUpdateNoWait);
        const shared = await otherConnection(lockShareNoWait);
        return { found: found?.id, blocked, shared };
      });
      expect(result.found).toBe(MEMBERSHIP_VB);
      expect(result.blocked).toBe('55P03');
      // Another share lock is compatible: two assignments to the same member don't wait for each other.
      expect(result.shared).toBe('succeeded');
    });

    it('after the holder ends, the update-style lock can be taken again', async () => {
      await withOrganizationContext(database, { organizationId: ORG_B, userId: USER_V }, (tx) =>
        getMembershipForAssignment(tx, MEMBERSHIP_VB),
      );
      expect(await otherConnection(lockUpdateNoWait)).toBe('succeeded');
    });

    it('a membership of another organization is not locked or found from the wrong context', async () => {
      const found = await withOrganizationContext(database, { organizationId: ORG_B, userId: USER_V }, async (tx) => {
        const own = await getMembershipForAssignment(tx, MEMBERSHIP_VB);
        expect(own).toBeDefined();
        // Organization A's admin membership is not visible from context B.
        return getMembershipForAssignment(tx, MEMBERSHIP_UA);
      });
      expect(found).toBeUndefined();
    });
  });
});
