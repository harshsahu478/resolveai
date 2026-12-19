// Organization creation and the chooser against a real database (M2-3; PRD J1, TEN-8, AUD-2).
//
// Creation commits (it opens its own transaction), and resolveai_app has no DELETE, so every
// run adds organizations with random `m2-3-` slugs, their memberships, audit events and new
// users. Accepted for resolveai_dev; CI starts empty. Fixtures U/V/W are only read, never changed.
import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../client.js';
import { auditEvents, memberships, organizations, users } from '../schema/index.js';
import { withOrganizationContext, withUserContext } from '../tenant.js';
import {
  ensureTenancyFixtures,
  ORG_A,
  ORG_A_NAME,
  ORG_A_SLUG,
  ORG_B,
  ORG_B_NAME,
  ORG_B_SLUG,
  USER_U,
  USER_W,
} from '../testing/fixtures.js';
import { attempt, inCi, inRolledBackTransaction, readAppDatabaseUrl, setTestContext } from '../testing/integration.js';
import { createOrganizationWithAdmin, isSlugTakenError, listActiveMembershipsForUser } from './organizations.js';
import { ensureUserForAuthIdentity } from './users.js';

const databaseUrl = readAppDatabaseUrl();
const freshSlug = () => `m2-3-${randomUUID().slice(0, 8)}`;

describe.skipIf(!databaseUrl && !inCi)('organizations repository (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 4 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  const newUser = async () => (await ensureUserForAuthIdentity(database, randomUUID())).id;
  const chooserOf = (userId: string) => withUserContext(database, { userId }, (tx) => listActiveMembershipsForUser(tx));

  describe('createOrganizationWithAdmin', () => {
    it('creates the organization, an active Admin membership for the creator, and two audit events', async () => {
      const creator = await newUser();
      const slug = freshSlug();
      const created = await createOrganizationWithAdmin(database, {
        name: 'Acme Support',
        slug,
        creatorUserId: creator,
        ip: '203.0.113.7',
      });
      if (created === 'slug_taken') throw new Error('unexpected slug_taken');
      expect(created.organization).toEqual({ id: expect.any(String), name: 'Acme Support', slug });
      const orgId = created.organization.id;

      const seen = await withOrganizationContext(database, { organizationId: orgId, userId: creator }, async (tx, active) => ({
        active,
        memberships: await tx
          .select({ id: memberships.id, userId: memberships.userId, role: memberships.role, status: memberships.status })
          .from(memberships),
        events: await tx
          .select({
            organizationId: auditEvents.organizationId,
            actorType: auditEvents.actorType,
            actorUserId: auditEvents.actorUserId,
            action: auditEvents.action,
            targetType: auditEvents.targetType,
            targetId: auditEvents.targetId,
            ip: auditEvents.ip,
            before: auditEvents.before,
            after: auditEvents.after,
          })
          .from(auditEvents)
          .orderBy(asc(auditEvents.occurredAt)),
      }));

      expect(seen.active).toEqual({ id: created.membership.id, role: 'admin' });
      expect(seen.memberships).toEqual([{ id: created.membership.id, userId: creator, role: 'admin', status: 'active' }]);
      expect(seen.events).toEqual([
        {
          organizationId: orgId,
          actorType: 'user',
          actorUserId: creator,
          action: 'organization.created',
          targetType: 'organization',
          targetId: orgId,
          ip: '203.0.113.7',
          before: null,
          after: { name: 'Acme Support', slug },
        },
        {
          organizationId: orgId,
          actorType: 'user',
          actorUserId: creator,
          action: 'membership.created',
          targetType: 'membership',
          targetId: created.membership.id,
          ip: '203.0.113.7',
          before: null,
          after: { userId: creator, role: 'admin' },
        },
      ]);
    });

    it('a taken slug returns slug_taken and keeps nothing for the second creator', async () => {
      const first = await newUser();
      const second = await newUser();
      const slug = freshSlug();
      expect(await createOrganizationWithAdmin(database, { name: 'First', slug, creatorUserId: first })).not.toBe(
        'slug_taken',
      );
      expect(await createOrganizationWithAdmin(database, { name: 'Second', slug, creatorUserId: second })).toBe(
        'slug_taken',
      );
      expect(await chooserOf(second)).toEqual([]);
    });

    it('two concurrent creations of one slug: exactly one wins', async () => {
      const slug = freshSlug();
      const [a, b] = await Promise.all([
        createOrganizationWithAdmin(database, { name: 'Racer A', slug, creatorUserId: await newUser() }),
        createOrganizationWithAdmin(database, { name: 'Racer B', slug, creatorUserId: await newUser() }),
      ]);
      expect([a, b].filter((result) => result === 'slug_taken')).toHaveLength(1);
    });

    it('a creator who is not a users row fails as an error (foreign key), not as slug_taken', async () => {
      await expect(
        createOrganizationWithAdmin(database, { name: 'Orphan', slug: freshSlug(), creatorUserId: randomUUID() }),
      ).rejects.toThrow();
    });
  });

  describe('isSlugTakenError, on real database errors', () => {
    async function errorOf(work: Parameters<typeof attempt>[1]): Promise<unknown> {
      try {
        await inRolledBackTransaction(database, work);
      } catch (error) {
        return error;
      }
      throw new Error('expected the statement to fail');
    }

    it('is true for a duplicate slug (23505 on organizations_slug_key)', async () => {
      const error = await errorOf(async (tx) => {
        const id = randomUUID();
        await setTestContext(tx, { organizationId: id });
        await tx.insert(organizations).values({ id, name: 'Duplicate', slug: ORG_A_SLUG });
      });
      expect(isSlugTakenError(error)).toBe(true);
    });

    it('is false for a 23505 on any other constraint (here users_auth_user_id_key), which stays a 500', async () => {
      const error = await errorOf(async (tx) => {
        await tx.insert(users).values({ authUserId: 'd0000000-0000-4000-8000-0000000000d1' }); // fixture U's
      });
      const cause = (error as { cause?: { code?: string; constraint?: string } }).cause ?? error;
      expect(cause).toMatchObject({ code: '23505', constraint: 'users_auth_user_id_key' });
      expect(isSlugTakenError(error)).toBe(false);
    });

    it('is false for other errors', async () => {
      const error = await errorOf(async (tx) => {
        await tx.execute(sql`select 1/0`);
      });
      expect(isSlugTakenError(error)).toBe(false);
      expect(isSlugTakenError(undefined)).toBe(false);
      expect(isSlugTakenError(new Error('plain'))).toBe(false);
    });
  });

  describe('listActiveMembershipsForUser (the chooser, TEN-8)', () => {
    it("lists exactly U's active memberships, sorted by organization name", async () => {
      expect(await chooserOf(USER_U)).toEqual([
        { organization: { id: ORG_A, name: ORG_A_NAME, slug: ORG_A_SLUG }, role: 'admin' },
        { organization: { id: ORG_B, name: ORG_B_NAME, slug: ORG_B_SLUG }, role: 'customer' },
      ]);
    });

    it('leaves out deactivated memberships (W is a deactivated agent in A)', async () => {
      expect(await chooserOf(USER_W)).toEqual([]);
    });

    it("a new creator sees exactly the organizations they created, and nobody else's", async () => {
      const creator = await newUser();
      const zed = await createOrganizationWithAdmin(database, { name: 'Zed Org', slug: freshSlug(), creatorUserId: creator });
      const abc = await createOrganizationWithAdmin(database, { name: 'Abc Org', slug: freshSlug(), creatorUserId: creator });
      if (zed === 'slug_taken' || abc === 'slug_taken') throw new Error('unexpected slug_taken');
      expect(await chooserOf(creator)).toEqual([
        { organization: abc.organization, role: 'admin' },
        { organization: zed.organization, role: 'admin' },
      ]);
      expect((await chooserOf(USER_U)).map((entry) => entry.organization.id)).toEqual([ORG_A, ORG_B]);
    });

    it('filters on the context user even where RLS would also hide other rows', async () => {
      // With the context on U, the query must not return V's or anyone else's memberships.
      const ids = await withUserContext(database, { userId: USER_U }, async (tx) =>
        (await listActiveMembershipsForUser(tx)).map((entry) => entry.organization.id),
      );
      expect(ids).not.toContain(undefined);
      expect(new Set(ids)).toEqual(new Set([ORG_A, ORG_B]));
      const count = await withUserContext(database, { userId: USER_U }, async (tx) =>
        (await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.userId, USER_U))).length,
      );
      expect(count).toBe(2);
    });
  });
});
