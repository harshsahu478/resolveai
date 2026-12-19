// Tenant isolation at the database layer (M1-3): RLS, context helpers and pool safety.
// ARCHITECTURE §7.3, §11.2, §13.2, §13.3 S1–S5; PRD TEN-1, TEN-2, TEN-3, TEN-4, TEN-8.
// M2-4 adds the slug lookup for non-members (CUS-1, migration 0007).
// The API half of S1/S2 (404 for another org's resources) arrives with the first endpoints.
//
// Fixtures: TEN-4 needs data that survives across separate transactions, and resolveai_app has
// no DELETE, so the shared fixtures in testing/fixtures.ts are created once and kept (ON CONFLICT
// DO NOTHING makes reruns harmless). Locally they stay in the development database; CI starts
// from an empty database every run. Writes made by individual tests are always rolled back.
//
// DATABASE_URL comes from the shell or packages/database/.env (see testing/integration.ts).
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { eq, type SQL, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { auditEvents, memberships, organizations, users } from './schema/index.js';
import {
  TenantContextError,
  type TenantTransaction,
  withOrganizationContext,
  withOrganizationSlugLookup,
  withSystemOrganizationContext,
  withUserContext,
} from './tenant.js';
import {
  ensureTenancyFixtures,
  MEMBERSHIP_UA,
  MEMBERSHIP_UB,
  MEMBERSHIP_VB,
  MEMBERSHIP_XA,
  MEMBERSHIP_XB,
  MEMBERSHIP_YA,
  MEMBERSHIP_YB,
  ORG_A,
  ORG_B,
  USER_U,
  USER_V,
  USER_X,
  USER_Y,
} from './testing/fixtures.js';
import {
  attempt,
  inCi,
  inRolledBackTransaction,
  readAppDatabaseUrl,
  setTestContext,
  sqlState,
} from './testing/integration.js';

const databaseUrl = readAppDatabaseUrl();

class RollBack extends Error {
  readonly value: unknown;
  constructor(value: unknown) {
    super('rolled back on purpose');
    this.value = value;
  }
}

/** Runs `work` as user U in organization A, then rolls everything back. Returns the result or the SQLSTATE. */
async function asUserUInOrgARolledBack<T>(
  database: Database,
  work: (tx: TenantTransaction) => Promise<T>,
): Promise<{ value?: T; sqlState?: string }> {
  try {
    await withOrganizationContext(database, { organizationId: ORG_A, userId: USER_U }, async (tx) => {
      throw new RollBack(await work(tx));
    });
  } catch (error) {
    if (error instanceof RollBack) return { value: error.value as T };
    return { sqlState: sqlState(error) };
  }
  throw new Error('unreachable: the transaction always rolls back');
}

const sorted = (values: string[]) => [...values].sort();

describe.skipIf(!databaseUrl && !inCi)('tenant isolation (integration, TEN-2–4, TEN-8, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    // One connection, so every test also exercises connection reuse (TEN-4).
    database = createDatabase(databaseUrl!, { maxConnections: 1 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  async function rows(query: SQL): Promise<Record<string, unknown>[]> {
    return (await database.db.execute(query)).rows;
  }

  /** What the runtime role sees with no context set at all. */
  const visibleWithoutContext = (db: Database) =>
    db.db.execute(sql`
      select (select count(*) from resolveai.organizations)::int as organizations,
             (select count(*) from resolveai.memberships)::int as memberships,
             resolveai.current_org_id() as org,
             resolveai.current_user_id() as "user"`);

  describe('S1: cross-organization reads', () => {
    it('org A context never returns org B rows, even for a user who is a member of both', async () => {
      const seen = await withOrganizationContext(database, { organizationId: ORG_A, userId: USER_U }, async (tx) => ({
        organizations: await tx.select({ id: organizations.id }).from(organizations),
        memberships: await tx
          .select({ id: memberships.id, organizationId: memberships.organizationId })
          .from(memberships),
        orgBById: await tx.select().from(organizations).where(eq(organizations.id, ORG_B)),
        ownMembershipInB: await tx.select().from(memberships).where(eq(memberships.id, MEMBERSHIP_UB)),
        orgBMembershipsByOrg: await tx.select().from(memberships).where(eq(memberships.organizationId, ORG_B)),
      }));
      expect(seen.organizations).toEqual([{ id: ORG_A }]);
      expect(seen.memberships.map((row) => row.id)).toContain(MEMBERSHIP_UA);
      expect(seen.memberships.every((row) => row.organizationId === ORG_A)).toBe(true);
      expect(seen.orgBById).toEqual([]);
      expect(seen.ownMembershipInB).toEqual([]);
      expect(seen.orgBMembershipsByOrg).toEqual([]);
    });
  });

  describe('S2: cross-organization writes', () => {
    it('updates of org B rows affect 0 rows, and B is unchanged afterwards', async () => {
      const result = await asUserUInOrgARolledBack(database, async (tx) => ({
        organizations: await tx
          .update(organizations)
          .set({ name: 'hijacked' })
          .where(eq(organizations.id, ORG_B))
          .returning({ id: organizations.id }),
        memberships: await tx
          .update(memberships)
          .set({ role: 'admin' })
          .where(eq(memberships.id, MEMBERSHIP_VB))
          .returning({ id: memberships.id }),
      }));
      expect(result.value).toEqual({ organizations: [], memberships: [] });

      const orgB = await withSystemOrganizationContext(database, { organizationId: ORG_B }, async (tx) => ({
        name: (await tx.select({ name: organizations.name }).from(organizations))[0]?.name,
        roleOfV: (await tx.select({ role: memberships.role }).from(memberships).where(eq(memberships.id, MEMBERSHIP_VB)))[0]
          ?.role,
      }));
      expect(orgB).toEqual({ name: 'Isolation test B', roleOfV: 'agent' });
    });

    it('inserting a membership with org B as organization_id fails the WITH CHECK (42501)', async () => {
      const result = await asUserUInOrgARolledBack(database, async (tx) => {
        const [newUser] = await tx.insert(users).values({ authUserId: randomUUID() }).returning();
        await tx.insert(memberships).values({ organizationId: ORG_B, userId: newUser!.id, role: 'admin' });
      });
      expect(result.sqlState).toBe('42501');
    });

    it('inserting an organization whose id is not the context fails the WITH CHECK (42501)', async () => {
      const result = await asUserUInOrgARolledBack(database, (tx) =>
        tx.insert(organizations).values({ name: 'Rogue', slug: `test-${randomUUID().slice(0, 8)}` }),
      );
      expect(result.sqlState).toBe('42501');
    });
  });

  describe('S3: no context', () => {
    it('a fresh connection with no context sees 0 rows', async () => {
      const fresh = createDatabase(databaseUrl!, { maxConnections: 1 });
      try {
        expect((await visibleWithoutContext(fresh)).rows).toEqual([
          { organizations: 0, memberships: 0, org: null, user: null },
        ]);
      } finally {
        await fresh.close();
      }
    });

    it("a reused connection after a context transaction sees 0 rows, not a uuid error from ''", async () => {
      await withOrganizationContext(database, { organizationId: ORG_A, userId: USER_U }, async () => undefined);
      expect((await visibleWithoutContext(database)).rows).toEqual([
        { organizations: 0, memberships: 0, org: null, user: null },
      ]);
    });
  });

  describe('S4: the runtime role cannot bypass RLS', () => {
    it('RLS is enabled and forced on organizations and memberships, which resolveai_app does not own', async () => {
      expect(
        await rows(sql`
          select c.relname as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                 pg_catalog.pg_get_userbyid(c.relowner) as owner
          from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'resolveai' and c.relname in ('organizations', 'memberships')
          order by c.relname`),
      ).toEqual([
        { table: 'memberships', enabled: true, forced: true, owner: 'resolveai_owner' },
        { table: 'organizations', enabled: true, forced: true, owner: 'resolveai_owner' },
      ]);
    });

    it('the expected policies exist, all for resolveai_app only, and none for DELETE', async () => {
      expect(
        await rows(sql`
          select tablename as table, policyname as policy, cmd, roles::text as roles
          from pg_catalog.pg_policies where schemaname = 'resolveai' order by tablename, policyname`),
      ).toEqual([
        { table: 'audit_events', policy: 'audit_events_insert', cmd: 'INSERT', roles: '{resolveai_app}' },
        { table: 'audit_events', policy: 'audit_events_select', cmd: 'SELECT', roles: '{resolveai_app}' },
        { table: 'memberships', policy: 'memberships_insert', cmd: 'INSERT', roles: '{resolveai_app}' },
        { table: 'memberships', policy: 'memberships_select', cmd: 'SELECT', roles: '{resolveai_app}' },
        { table: 'memberships', policy: 'memberships_update', cmd: 'UPDATE', roles: '{resolveai_app}' },
        { table: 'organizations', policy: 'organizations_insert', cmd: 'INSERT', roles: '{resolveai_app}' },
        { table: 'organizations', policy: 'organizations_select', cmd: 'SELECT', roles: '{resolveai_app}' },
        { table: 'organizations', policy: 'organizations_select_by_slug', cmd: 'SELECT', roles: '{resolveai_app}' },
        { table: 'organizations', policy: 'organizations_update', cmd: 'UPDATE', roles: '{resolveai_app}' },
        { table: 'ticket_counters', policy: 'ticket_counters_insert', cmd: 'INSERT', roles: '{resolveai_app}' },
        { table: 'ticket_counters', policy: 'ticket_counters_select', cmd: 'SELECT', roles: '{resolveai_app}' },
        { table: 'ticket_counters', policy: 'ticket_counters_update', cmd: 'UPDATE', roles: '{resolveai_app}' },
        { table: 'ticket_messages', policy: 'ticket_messages_insert', cmd: 'INSERT', roles: '{resolveai_app}' },
        { table: 'ticket_messages', policy: 'ticket_messages_select', cmd: 'SELECT', roles: '{resolveai_app}' },
        { table: 'tickets', policy: 'tickets_insert', cmd: 'INSERT', roles: '{resolveai_app}' },
        { table: 'tickets', policy: 'tickets_select', cmd: 'SELECT', roles: '{resolveai_app}' },
        { table: 'tickets', policy: 'tickets_update', cmd: 'UPDATE', roles: '{resolveai_app}' },
      ]);
    });

    it.each(['organizations', 'memberships'])(
      'with row_security = off, a query on resolveai.%s raises an error instead of returning unfiltered rows (42501)',
      async (table) => {
        expect(
          await attempt(database, async (tx) => {
            await tx.execute(sql`set local row_security = off`);
            await tx.execute(sql.raw(`select count(*) from resolveai.${table}`));
          }),
        ).toBe('42501');
      },
    );
  });

  describe('S5: pooled connections do not leak context (TEN-4)', () => {
    async function slugsVisibleIn(organizationId: string): Promise<string[]> {
      return withSystemOrganizationContext(database, { organizationId }, async (tx) =>
        (await tx.select({ slug: organizations.slug }).from(organizations)).map((row) => row.slug),
      );
    }

    it('on one connection: org A, then no context, then org B', async () => {
      expect(await slugsVisibleIn(ORG_A)).toEqual(['isolation-test-a']);
      expect((await visibleWithoutContext(database)).rows).toEqual([
        { organizations: 0, memberships: 0, org: null, user: null },
      ]);
      expect(await slugsVisibleIn(ORG_B)).toEqual(['isolation-test-b']);
    });

    it('a transaction that throws mid-way leaves no context for the next one', async () => {
      await expect(
        withOrganizationContext(database, { organizationId: ORG_A, userId: USER_U }, async () => {
          throw new Error('request failed mid-transaction');
        }),
      ).rejects.toThrow('request failed mid-transaction');
      expect((await visibleWithoutContext(database)).rows).toEqual([
        { organizations: 0, memberships: 0, org: null, user: null },
      ]);
    });
  });

  describe('slug lookup for non-members (CUS-1, ARCHITECTURE §11.2, migration 0007)', () => {
    const SLUG_A = 'isolation-test-a';
    const SLUG_B = 'isolation-test-b';

    /** Everything the runtime role can see in a lookup transaction for `slug`. */
    function seenInLookup(slug: string) {
      return withOrganizationSlugLookup(database, { slug }, async (tx) => ({
        organizations: (await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id),
        memberships: (await tx.select({ id: memberships.id }).from(memberships)).length,
        auditEvents: (await tx.select({ id: auditEvents.id }).from(auditEvents)).length,
      }));
    }

    it('shows exactly the organization with that slug, and no memberships or audit events', async () => {
      expect(await seenInLookup(SLUG_A)).toEqual({ organizations: [ORG_A], memberships: 0, auditEvents: 0 });
      expect(await seenInLookup(SLUG_B)).toEqual({ organizations: [ORG_B], memberships: 0, auditEvents: 0 });
    });

    it('shows nothing for an unknown slug', async () => {
      expect(await seenInLookup(`unknown-${randomUUID().slice(0, 8)}`)).toEqual({
        organizations: [],
        memberships: 0,
        auditEvents: 0,
      });
    });

    it.each(['', 'ab', 'a'.repeat(64), 'Isolation-Test-A', 'isolation--test-a', "x' or '1'='1", undefined, 42])(
      'rejects slug %j before opening a transaction',
      async (slug) => {
        const work = vi.fn(async () => 'ran');
        const error: unknown = await withOrganizationSlugLookup(database, { slug: slug as string }, work).then(
          () => undefined,
          (rejected: unknown) => rejected,
        );
        expect(error).toBeInstanceOf(TenantContextError);
        expect((error as TenantContextError).reason).toBe('invalid_slug');
        expect(work).not.toHaveBeenCalled();
      },
    );

    it('has no effect while an organization is in the context', async () => {
      const visible = await inRolledBackTransaction(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        await tx.execute(sql`select set_config('app.lookup_org_slug', ${SLUG_B}, true)`);
        return (await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id);
      });
      expect(visible).toEqual([ORG_A]);
    });

    it('has no effect while a user is in the context', async () => {
      // V is a member of B only: with V in the context, the lookup slug of A must not show A.
      const visible = await inRolledBackTransaction(database, async (tx) => {
        await setTestContext(tx, { userId: USER_V });
        await tx.execute(sql`select set_config('app.lookup_org_slug', ${SLUG_A}, true)`);
        return (await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id);
      });
      expect(visible).toEqual([ORG_B]);
    });

    it('cannot be used to write: updating the looked-up organization affects 0 rows (TEN-2)', async () => {
      const updated = await inRolledBackTransaction(database, async (tx) => {
        await tx.execute(sql`select set_config('app.lookup_org_slug', ${SLUG_A}, true)`);
        return tx
          .update(organizations)
          .set({ name: 'hijacked' })
          .where(eq(organizations.id, ORG_A))
          .returning({ id: organizations.id });
      });
      expect(updated).toEqual([]);
    });

    it('leaves no lookup slug on the pooled connection for the next transaction (TEN-4)', async () => {
      expect((await seenInLookup(SLUG_A)).organizations).toEqual([ORG_A]);
      // The suite uses one connection, so this runs on the same one.
      expect(
        (
          await database.db.execute(sql`
            select (select count(*) from resolveai.organizations)::int as organizations,
                   resolveai.current_lookup_slug() as slug`)
        ).rows,
      ).toEqual([{ organizations: 0, slug: null }]);
    });
  });

  describe('TEN-8: user-only context (membership resolution, organization chooser)', () => {
    async function seenBy(userId: string) {
      return withUserContext(database, { userId }, async (tx) => ({
        memberships: sorted((await tx.select({ id: memberships.id }).from(memberships)).map((row) => row.id)),
        organizations: sorted((await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id)),
      }));
    }

    it('a user sees exactly their own memberships and the organizations they are active in', async () => {
      expect(await seenBy(USER_U)).toEqual({
        memberships: sorted([MEMBERSHIP_UA, MEMBERSHIP_UB]),
        organizations: sorted([ORG_A, ORG_B]),
      });
      expect(await seenBy(USER_V)).toEqual({ memberships: [MEMBERSHIP_VB], organizations: [ORG_B] });
    });

    it('an organization disappears once the membership in it is deactivated', async () => {
      const visible = await inRolledBackTransaction(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_B });
        await tx.update(memberships).set({ status: 'deactivated' }).where(eq(memberships.id, MEMBERSHIP_UB));
        await setTestContext(tx, { userId: USER_U });
        return sorted((await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id));
      });
      expect(visible).toEqual([ORG_A]);
    });
  });

  // M2-6, CUS-2 / INV-7: one user who is a customer of both organizations. RLS must still show only
  // the active organization's rows, however many memberships the user has.
  describe('a customer of two organizations (X) and one with a deactivated membership (Y)', () => {
    const seenInOrg = (organizationId: string, userId: string) =>
      withOrganizationContext(database, { organizationId, userId }, async (tx) => ({
        organizations: sorted((await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id)),
        memberships: sorted((await tx.select({ id: memberships.id }).from(memberships)).map((row) => row.id)),
      }));

    it('in org A context X sees only A rows, in B context only B rows: the other membership is invisible', async () => {
      const inA = await seenInOrg(ORG_A, USER_X);
      expect(inA.organizations).toEqual([ORG_A]);
      expect(inA.memberships).toContain(MEMBERSHIP_XA);
      expect(inA.memberships).not.toContain(MEMBERSHIP_XB);

      const inB = await seenInOrg(ORG_B, USER_X);
      expect(inB.organizations).toEqual([ORG_B]);
      expect(inB.memberships).toContain(MEMBERSHIP_XB);
      expect(inB.memberships).not.toContain(MEMBERSHIP_XA);
    });

    it("X cannot update or read the other organization's membership from either context", async () => {
      const result = await withOrganizationContext(database, { organizationId: ORG_A, userId: USER_X }, async (tx) => ({
        updated: await tx
          .update(memberships)
          .set({ role: 'admin' })
          .where(eq(memberships.id, MEMBERSHIP_XB))
          .returning({ id: memberships.id }),
        read: await tx.select({ id: memberships.id }).from(memberships).where(eq(memberships.id, MEMBERSHIP_XB)),
      }));
      expect(result).toEqual({ updated: [], read: [] });
      const roleInB = await withSystemOrganizationContext(database, { organizationId: ORG_B }, async (tx) =>
        (await tx.select({ role: memberships.role }).from(memberships).where(eq(memberships.id, MEMBERSHIP_XB)))[0]?.role,
      );
      expect(roleInB).toBe('customer');
    });

    it('with no organization set, X sees both of their own memberships and both organizations, and no one else’s', async () => {
      const seen = await withUserContext(database, { userId: USER_X }, async (tx) => ({
        memberships: sorted((await tx.select({ id: memberships.id }).from(memberships)).map((row) => row.id)),
        organizations: sorted((await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id)),
      }));
      expect(seen).toEqual({
        memberships: sorted([MEMBERSHIP_XA, MEMBERSHIP_XB]),
        organizations: sorted([ORG_A, ORG_B]),
      });
    });

    it('Y: the deactivated membership grants no organization, though the user may still read their own row', async () => {
      const seen = await withUserContext(database, { userId: USER_Y }, async (tx) => ({
        memberships: sorted((await tx.select({ id: memberships.id }).from(memberships)).map((row) => row.id)),
        organizations: sorted((await tx.select({ id: organizations.id }).from(organizations)).map((row) => row.id)),
      }));
      expect(seen).toEqual({ memberships: sorted([MEMBERSHIP_YA, MEMBERSHIP_YB]), organizations: [ORG_A] });
    });

    it('Y cannot open an organization context for the deactivated membership', async () => {
      const error: unknown = await withOrganizationContext(database, { organizationId: ORG_B, userId: USER_Y }, async () => 'ran').catch(
        (rejected: unknown) => rejected,
      );
      expect(error).toBeInstanceOf(TenantContextError);
      expect((error as TenantContextError).reason).toBe('no_active_membership');
      await expect(
        withOrganizationContext(database, { organizationId: ORG_A, userId: USER_Y }, async (_tx, active) => active),
      ).resolves.toEqual({ id: MEMBERSHIP_YA, role: 'customer' });
    });
  });

  describe('withOrganizationContext: active membership check', () => {
    it('runs the work with the caller’s active membership', async () => {
      const membership = await withOrganizationContext(
        database,
        { organizationId: ORG_A, userId: USER_U },
        async (_tx, active) => active,
      );
      expect(membership).toEqual({ id: MEMBERSHIP_UA, role: 'admin' });
    });

    it('throws no_active_membership for a user who is not a member, without running the work', async () => {
      const work = vi.fn(async () => 'ran');
      const error: unknown = await withOrganizationContext(database, { organizationId: ORG_A, userId: USER_V }, work).then(
        () => undefined,
        (rejected: unknown) => rejected,
      );
      expect(error).toBeInstanceOf(TenantContextError);
      expect((error as TenantContextError).reason).toBe('no_active_membership');
      expect(work).not.toHaveBeenCalled();
    });
  });

  describe('TEN-1: schema check', () => {
    // Global tables with no organization_id and no RLS. Adding one is a review decision.
    const globalTables = ['users'];

    it('every resolveai table is global, or has RLS enabled and forced, a policy and an organization key', async () => {
      const tables = await rows(sql`
        select c.relname as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
               (select count(*) from pg_catalog.pg_policy p where p.polrelid = c.oid)::int as policies,
               exists (select 1 from pg_catalog.pg_attribute a
                       where a.attrelid = c.oid and a.attname = 'organization_id'
                         and a.attnotnull and not a.attisdropped) as has_organization_id
        from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'resolveai' and c.relkind in ('r', 'p') order by c.relname`);
      const problems = tables
        .filter((table) => !globalTables.includes(table.table as string))
        .filter(
          (table) =>
            !table.enabled ||
            !table.forced ||
            (table.policies as number) === 0 ||
            // organizations is the tenant root: its id is its organization key.
            (!table.has_organization_id && table.table !== 'organizations'),
        );
      expect(problems).toEqual([]);
      expect(tables.map((table) => table.table)).toEqual([
        'audit_events',
        'memberships',
        'organizations',
        'ticket_counters',
        'ticket_messages',
        'tickets',
        'users',
      ]);
    });

    it('users has exactly the columns reviewed for running without RLS', async () => {
      // A new column (email, name, ...) fails this test on purpose: review whether users then needs RLS.
      expect(
        await rows(sql`
          select column_name as column from information_schema.columns
          where table_schema = 'resolveai' and table_name = 'users' order by ordinal_position`),
      ).toEqual([{ column: 'id' }, { column: 'auth_user_id' }, { column: 'created_at' }, { column: 'updated_at' }]);
    });

    it('organizations has exactly the columns reviewed for the non-member slug lookup', async () => {
      // RLS exposes whole rows: a non-member's slug lookup (migration 0007) can see every column
      // at the database level. A new column fails this test on purpose: review what non-members
      // can then see (ARCHITECTURE §11.2).
      expect(
        await rows(sql`
          select column_name as column from information_schema.columns
          where table_schema = 'resolveai' and table_name = 'organizations' order by ordinal_position`),
      ).toEqual([
        { column: 'id' },
        { column: 'name' },
        { column: 'slug' },
        { column: 'created_at' },
        { column: 'updated_at' },
      ]);
    });
  });

  describe('privileges on the context functions and enum types', () => {
    it('PUBLIC can neither execute the context functions nor use the enum types', async () => {
      expect(
        await rows(sql`
          select
            (select count(*) from pg_catalog.pg_proc p
             join pg_catalog.pg_namespace n on n.oid = p.pronamespace,
             lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
             where n.nspname = 'resolveai' and a.grantee = 0)::int as public_function_grants,
            (select count(*) from pg_catalog.pg_type t
             join pg_catalog.pg_namespace n on n.oid = t.typnamespace,
             lateral pg_catalog.aclexplode(coalesce(t.typacl, pg_catalog.acldefault('T', t.typowner))) a
             where n.nspname = 'resolveai' and t.typtype = 'e' and a.grantee = 0)::int as public_type_grants`),
      ).toEqual([{ public_function_grants: 0, public_type_grants: 0 }]);
    });

    it('resolveai_app can execute the context functions but has no USAGE on the enum types', async () => {
      expect(
        await rows(sql`
          select
            has_function_privilege('resolveai.current_org_id()', 'EXECUTE') as org_function,
            has_function_privilege('resolveai.current_user_id()', 'EXECUTE') as user_function,
            has_function_privilege('resolveai.current_lookup_slug()', 'EXECUTE') as lookup_function,
            has_type_privilege('resolveai.membership_role', 'USAGE') as role_type,
            has_type_privilege('resolveai.membership_status', 'USAGE') as status_type`),
      ).toEqual([{ org_function: true, user_function: true, lookup_function: true, role_type: false, status_type: false }]);
    });
  });
});
