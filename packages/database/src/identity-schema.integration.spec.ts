// Identity and tenancy tables (M1-2): users, organizations, memberships (PRD §3.1, TEN-5, TEN-8).
// Connects as the runtime role resolveai_app. Every write runs in a transaction that is rolled
// back, so the suite leaves no rows behind.
//
// Since M1-3, RLS requires an organization context for every write to organizations and
// memberships, and it is checked before the constraints these tests target. So each write first
// sets the context to the organization it writes (setTestContext), inside the same rolled-back
// transaction. The RLS behaviour itself is tested in tenant-isolation.integration.spec.ts.
//
// DATABASE_URL comes from the shell or packages/database/.env (see testing/integration.ts).
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { type SQL, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { memberships, organizations, users } from './schema/index.js';
import {
  attempt as attemptIn,
  inCi,
  inRolledBackTransaction,
  readAppDatabaseUrl,
  setTestContext,
  type Transaction,
} from './testing/integration.js';

const databaseUrl = readAppDatabaseUrl();

/** A slug no other test (or parallel run) uses, so unique checks never wait on another transaction. */
function freshSlug(): string {
  return `test-${randomUUID().slice(0, 8)}`;
}

/**
 * Inserts an organization with a new ID, after making that ID the context (as the real
 * organization-creation flow does). The context stays on that organization afterwards.
 */
async function insertOrganization(tx: Transaction, values: { name: string; slug: string }): Promise<string> {
  const id = randomUUID();
  await setTestContext(tx, { organizationId: id });
  await tx.insert(organizations).values({ id, ...values });
  return id;
}

/** Inserts one user and one organization; returns their IDs. The context is left on the organization. */
async function seed(tx: Transaction): Promise<{ userId: string; organizationId: string }> {
  const [user] = await tx.insert(users).values({ authUserId: randomUUID() }).returning();
  const organizationId = await insertOrganization(tx, { name: 'Acme', slug: freshSlug() });
  return { userId: user!.id, organizationId };
}

describe.skipIf(!databaseUrl && !inCi)('identity and tenancy schema (integration, TEN-8, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(() => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 1 });
  });

  afterAll(async () => {
    await database?.close();
  });

  async function rows(query: SQL): Promise<Record<string, unknown>[]> {
    return (await database.db.execute(query)).rows;
  }

  const attempt = (work: (tx: Transaction) => Promise<unknown>) => attemptIn(database, work);

  it('I1: the tables and enum types exist and are owned by resolveai_owner', async () => {
    const tables = await rows(sql`
      select c.relname as name, pg_catalog.pg_get_userbyid(c.relowner) as owner
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'resolveai' and c.relkind = 'r'
        and c.relname in ('users', 'organizations', 'memberships') order by c.relname`);
    expect(tables).toEqual([
      { name: 'memberships', owner: 'resolveai_owner' },
      { name: 'organizations', owner: 'resolveai_owner' },
      { name: 'users', owner: 'resolveai_owner' },
    ]);

    const types = await rows(sql`
      select t.typname as name, pg_catalog.pg_get_userbyid(t.typowner) as owner
      from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace
      where n.nspname = 'resolveai' and t.typtype = 'e'
        and t.typname in ('membership_role', 'membership_status') order by t.typname`);
    expect(types).toEqual([
      { name: 'membership_role', owner: 'resolveai_owner' },
      { name: 'membership_status', owner: 'resolveai_owner' },
    ]);
  });

  it.each(['users', 'organizations', 'memberships'])(
    'I2: resolveai_app has exactly SELECT, INSERT and UPDATE on resolveai.%s',
    async (table) => {
      const qualified = `resolveai.${table}`;
      const result = await rows(sql`
        select
          has_table_privilege(${qualified}, 'SELECT') as select,
          has_table_privilege(${qualified}, 'INSERT') as insert,
          has_table_privilege(${qualified}, 'UPDATE') as update,
          has_table_privilege(${qualified}, 'DELETE') as delete,
          has_table_privilege(${qualified}, 'TRUNCATE') as truncate,
          has_table_privilege(${qualified}, 'REFERENCES') as references,
          has_table_privilege(${qualified}, 'TRIGGER') as trigger`);
      expect(result).toEqual([
        {
          select: true,
          insert: true,
          update: true,
          delete: false,
          truncate: false,
          references: false,
          trigger: false,
        },
      ]);
    },
  );

  it('I3: a user, an organization and a membership can be created; status defaults to active', async () => {
    const membership = await inRolledBackTransaction(database, async (tx) => {
      const { userId, organizationId } = await seed(tx);
      const [row] = await tx.insert(memberships).values({ organizationId, userId, role: 'admin' }).returning();
      return row!;
    });
    expect(membership).toMatchObject({ role: 'admin', status: 'active' });
    expect(membership.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('I4: a user can hold memberships with different roles in different organizations (D9)', async () => {
    const roles = await inRolledBackTransaction(database, async (tx) => {
      const { userId, organizationId } = await seed(tx);
      await tx.insert(memberships).values({ organizationId, userId, role: 'agent' });
      const otherId = await insertOrganization(tx, { name: 'Other', slug: freshSlug() });
      await tx.insert(memberships).values({ organizationId: otherId, userId, role: 'customer' });
      // Read as the user with no organization set: RLS shows a user's own memberships only then.
      await setTestContext(tx, { userId });
      const result = await tx.execute(
        sql`select role::text from resolveai.memberships where user_id = ${userId} order by role`,
      );
      return result.rows;
    });
    expect(roles).toEqual([{ role: 'agent' }, { role: 'customer' }]);
  });

  it.each(['abc', 'acme-support', 'a1-b2-c3', 'x'.repeat(63)])('I5: accepts the slug %s', async (slug) => {
    expect(await attempt((tx) => insertOrganization(tx, { name: 'Acme', slug }))).toBe('succeeded');
  });

  it.each([
    ['uppercase letters', 'Acme'],
    ['fewer than 3 characters', 'ab'],
    ['more than 63 characters', 'x'.repeat(64)],
    ['a leading hyphen', '-acme'],
    ['a trailing hyphen', 'acme-'],
    ['two hyphens in a row', 'ac--me'],
    ['a space', 'ac me'],
    ['an underscore', 'ac_me'],
  ])('I6: rejects a slug with %s (check violation, 23514)', async (_reason, slug) => {
    expect(await attempt((tx) => insertOrganization(tx, { name: 'Acme', slug }))).toBe('23514');
  });

  it('I7: rejects a blank organization name (23514)', async () => {
    expect(await attempt((tx) => insertOrganization(tx, { name: '   ', slug: freshSlug() }))).toBe('23514');
  });

  it('I8: rejects a duplicate slug (unique violation, 23505)', async () => {
    const slug = freshSlug();
    expect(
      await attempt(async (tx) => {
        await insertOrganization(tx, { name: 'Acme', slug });
        await insertOrganization(tx, { name: 'Acme again', slug });
      }),
    ).toBe('23505');
  });

  it('I9: rejects two users with the same auth_user_id (23505)', async () => {
    const authUserId = randomUUID();
    expect(
      await attempt(async (tx) => {
        await tx.insert(users).values({ authUserId });
        await tx.insert(users).values({ authUserId });
      }),
    ).toBe('23505');
  });

  it('I10: rejects a second membership for the same user in the same organization (23505)', async () => {
    expect(
      await attempt(async (tx) => {
        const { userId, organizationId } = await seed(tx);
        await tx.insert(memberships).values({ organizationId, userId, role: 'agent' });
        await tx.insert(memberships).values({ organizationId, userId, role: 'customer' });
      }),
    ).toBe('23505');
  });

  it('I11: rejects a membership for an organization that does not exist (foreign key, 23503)', async () => {
    expect(
      await attempt(async (tx) => {
        const { userId } = await seed(tx);
        // The missing organization must be the context, or RLS rejects the row before the
        // foreign key is checked.
        const missingOrganizationId = randomUUID();
        await setTestContext(tx, { organizationId: missingOrganizationId });
        await tx.insert(memberships).values({ organizationId: missingOrganizationId, userId, role: 'agent' });
      }),
    ).toBe('23503');
  });

  it('I12: rejects a membership for a user that does not exist (23503)', async () => {
    expect(
      await attempt(async (tx) => {
        const { organizationId } = await seed(tx);
        await tx.insert(memberships).values({ organizationId, userId: randomUUID(), role: 'agent' });
      }),
    ).toBe('23503');
  });

  it.each([
    ['role', sql`'owner'::text`, sql`'active'`],
    ['status', sql`'agent'`, sql`'suspended'::text`],
  ])('I13: rejects an unknown membership %s (invalid enum value, 22P02)', async (_column, role, status) => {
    expect(
      await attempt(async (tx) => {
        const { userId, organizationId } = await seed(tx);
        await tx.execute(sql`
          insert into resolveai.memberships (organization_id, user_id, role, status)
          values (${organizationId}, ${userId}, (${role})::resolveai.membership_role,
                  (${status})::resolveai.membership_status)`);
      }),
    ).toBe('22P02');
  });

  it.each([
    ['delete from', 'users'],
    ['delete from', 'organizations'],
    ['delete from', 'memberships'],
    ['truncate', 'memberships'],
  ])('I14: resolveai_app cannot %s resolveai.%s (insufficient privilege, 42501)', async (verb, table) => {
    expect(await attempt((tx) => tx.execute(sql.raw(`${verb} resolveai.${table}`)))).toBe('42501');
  });
});
