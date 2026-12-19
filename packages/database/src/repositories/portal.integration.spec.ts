// Customer portal registration against a real database (M2-4; PRD AUTH-4, CUS-1, D9, AUD-2;
// ARCHITECTURE §11.2).
//
// Registration commits (it opens its own transactions), and resolveai_app has no DELETE, so every
// run adds organizations with random `m2-4-` slugs, their memberships, audit events and new users.
// Accepted for resolveai_dev (see packages/database/README.md for the reset); CI starts empty.
// Each test registers into its own fresh organization; fixtures A/B and U/V/W are only read.
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../client.js';
import { auditEvents, memberships } from '../schema/index.js';
import { withOrganizationContext, withUserContext } from '../tenant.js';
import { ensureTenancyFixtures, MEMBERSHIP_WA, ORG_A, ORG_A_NAME, ORG_A_SLUG, USER_W } from '../testing/fixtures.js';
import { inCi, readAppDatabaseUrl } from '../testing/integration.js';
import { createOrganizationWithAdmin, listActiveMembershipsForUser } from './organizations.js';
import { registerCustomerBySlug } from './portal.js';
import { ensureUserForAuthIdentity } from './users.js';

const databaseUrl = readAppDatabaseUrl();
const freshSlug = () => `m2-4-${randomUUID().slice(0, 8)}`;

describe.skipIf(!databaseUrl && !inCi)('portal registration repository (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 6 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  const newUser = async () => (await ensureUserForAuthIdentity(database, randomUUID())).id;

  /** A fresh organization with a fresh Admin, so each test starts from a known membership list. */
  async function freshOrganization() {
    const adminId = await newUser();
    const created = await createOrganizationWithAdmin(database, { name: 'Portal Co', slug: freshSlug(), creatorUserId: adminId });
    if (created === 'slug_taken') throw new Error('unexpected slug_taken');
    return { ...created.organization, adminId };
  }

  /** The organization's memberships and customer audit events, read by its Admin. */
  function stateOf(organization: { id: string; adminId: string }) {
    return withOrganizationContext(database, { organizationId: organization.id, userId: organization.adminId }, async (tx) => ({
      memberships: await tx
        .select({ userId: memberships.userId, role: memberships.role, status: memberships.status })
        .from(memberships),
      customerEvents: await tx
        .select({
          actorType: auditEvents.actorType,
          actorUserId: auditEvents.actorUserId,
          targetType: auditEvents.targetType,
          ip: auditEvents.ip,
          after: auditEvents.after,
        })
        .from(auditEvents)
        .where(and(eq(auditEvents.action, 'membership.created'), eq(auditEvents.actorType, 'user')))
        .then((events) => events.filter((event) => (event.after as { role?: string }).role === 'customer')),
    }));
  }

  it('creates an active Customer membership and one membership.created event (CUS-1, AUD-2)', async () => {
    const organization = await freshOrganization();
    const customer = await newUser();
    const result = await registerCustomerBySlug(database, { slug: organization.slug, userId: customer, ip: '203.0.113.9' });
    expect(result).toEqual({
      outcome: 'created',
      organization: { id: organization.id, name: 'Portal Co', slug: organization.slug },
    });

    const state = await stateOf(organization);
    expect(state.memberships).toContainEqual({ userId: customer, role: 'customer', status: 'active' });
    expect(state.memberships).toHaveLength(2);
    expect(state.customerEvents).toEqual([
      {
        actorType: 'user',
        actorUserId: customer,
        targetType: 'membership',
        ip: '203.0.113.9',
        after: { userId: customer, role: 'customer' },
      },
    ]);
  });

  it('registering again reports already_customer and writes nothing', async () => {
    const organization = await freshOrganization();
    const customer = await newUser();
    await registerCustomerBySlug(database, { slug: organization.slug, userId: customer });
    const again = await registerCustomerBySlug(database, { slug: organization.slug, userId: customer });
    expect(again).toMatchObject({ outcome: 'already_customer' });

    const state = await stateOf(organization);
    expect(state.memberships.filter((row) => row.userId === customer)).toHaveLength(1);
    expect(state.customerEvents).toHaveLength(1);
  });

  it('concurrent registrations of one user: exactly one creates the membership and the event', async () => {
    const organization = await freshOrganization();
    const customer = await newUser();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => registerCustomerBySlug(database, { slug: organization.slug, userId: customer })),
    );
    const outcomes = results.map((result) => (result === 'not_found' ? result : result.outcome)).toSorted();
    expect(outcomes).toEqual(['already_customer', 'already_customer', 'already_customer', 'already_customer', 'created']);

    const state = await stateOf(organization);
    expect(state.memberships.filter((row) => row.userId === customer)).toEqual([
      { userId: customer, role: 'customer', status: 'active' },
    ]);
    expect(state.customerEvents).toHaveLength(1);
  });

  it('an active staff member gets staff_member, and their role stays unchanged', async () => {
    const organization = await freshOrganization();
    const result = await registerCustomerBySlug(database, { slug: organization.slug, userId: organization.adminId });
    expect(result).toMatchObject({ outcome: 'staff_member' });

    const state = await stateOf(organization);
    expect(state.memberships).toEqual([{ userId: organization.adminId, role: 'admin', status: 'active' }]);
    expect(state.customerEvents).toEqual([]);
  });

  it('a deactivated member gets deactivated, and the membership is not reactivated (W in A)', async () => {
    const result = await registerCustomerBySlug(database, { slug: ORG_A_SLUG, userId: USER_W });
    expect(result).toEqual({ outcome: 'deactivated', organization: { id: ORG_A, name: ORG_A_NAME, slug: ORG_A_SLUG } });

    // In a user-only context W sees their own memberships, whatever their status.
    const seen = await withUserContext(database, { userId: USER_W }, async (tx) =>
      tx.select({ id: memberships.id, status: memberships.status }).from(memberships),
    );
    expect(seen).toContainEqual({ id: MEMBERSHIP_WA, status: 'deactivated' });
  });

  it('an unknown slug returns not_found and creates nothing', async () => {
    const customer = await newUser();
    expect(await registerCustomerBySlug(database, { slug: freshSlug(), userId: customer })).toBe('not_found');
    expect(await withUserContext(database, { userId: customer }, (tx) => listActiveMembershipsForUser(tx))).toEqual([]);
  });

  it('the membership is for the portal’s organization only (CUS-1, INV-7)', async () => {
    const x = await freshOrganization();
    await freshOrganization(); // another organization the customer never registers in
    const customer = await newUser();
    await registerCustomerBySlug(database, { slug: x.slug, userId: customer });
    expect(await withUserContext(database, { userId: customer }, (tx) => listActiveMembershipsForUser(tx))).toEqual([
      { organization: { id: x.id, name: 'Portal Co', slug: x.slug }, role: 'customer' },
    ]);
  });

  it('a user who is not a users row fails as an error (foreign key), not as an outcome', async () => {
    const organization = await freshOrganization();
    await expect(registerCustomerBySlug(database, { slug: organization.slug, userId: randomUUID() })).rejects.toThrow();
    expect((await stateOf(organization)).memberships).toHaveLength(1);
  });
});
