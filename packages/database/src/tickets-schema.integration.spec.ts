// The ticket tables' privileges, RLS, constraints and indexes (M3-2, migrations 0008 and 0009):
// PRD TKT-1, TKT-2, TEN-2, TEN-5, INV-2; ARCHITECTURE §7.2, §11.2.
// Connects as the runtime role resolveai_app. Every write runs in a rolled-back transaction.
//
// DATABASE_URL comes from the shell or packages/database/.env (see testing/integration.ts).
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { type SQL, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database, type Transaction } from './client.js';
import { tickets } from './schema/index.js';
import {
  ensureTenancyFixtures,
  MEMBERSHIP_UA,
  MEMBERSHIP_VB,
  MEMBERSHIP_XA,
  MEMBERSHIP_XB,
  ORG_A,
  ORG_B,
} from './testing/fixtures.js';
import { attempt, inCi, readAppDatabaseUrl, setTestContext } from './testing/integration.js';

const databaseUrl = readAppDatabaseUrl();

const MUTABLE_TICKET_COLUMNS = ['status', 'assignee_id', 'escalated', 'first_response_at', 'resolved_at', 'updated_at'];

describe.skipIf(!databaseUrl && !inCi)('ticket tables (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 1 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  async function rows(query: SQL): Promise<Record<string, unknown>[]> {
    return (await database.db.execute(query)).rows;
  }

  describe('S1: privileges of resolveai_app', () => {
    const tablePrivileges = (table: string) =>
      rows(sql`
        select
          has_table_privilege(${table}, 'SELECT') as "select",
          has_table_privilege(${table}, 'INSERT') as "insert",
          has_table_privilege(${table}, 'UPDATE') as "update",
          has_table_privilege(${table}, 'DELETE') as "delete",
          has_table_privilege(${table}, 'TRUNCATE') as "truncate",
          has_table_privilege(${table}, 'REFERENCES') as "references",
          has_table_privilege(${table}, 'TRIGGER') as "trigger"`);

    it('tickets: SELECT and INSERT, no table-level UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER', async () => {
      expect(await tablePrivileges('resolveai.tickets')).toEqual([
        { select: true, insert: true, update: false, delete: false, truncate: false, references: false, trigger: false },
      ]);
    });

    it('tickets: UPDATE only on the columns that change over a ticket’s life', async () => {
      const columns = await rows(sql`
        select a.attname as column, has_column_privilege('resolveai.tickets', a.attname, 'UPDATE') as can_update
        from pg_catalog.pg_attribute a
        where a.attrelid = 'resolveai.tickets'::regclass and a.attnum > 0 and not a.attisdropped
        order by a.attnum`);
      expect(columns.filter((column) => column.can_update).map((column) => column.column)).toEqual(
        MUTABLE_TICKET_COLUMNS.slice().sort((a, b) => columnOrder.indexOf(a) - columnOrder.indexOf(b)),
      );
      // The immutable ones, spelled out: the organization, the number, the requester, the text, the age.
      for (const column of ['id', 'organization_id', 'number', 'subject', 'category', 'requester_id', 'created_at']) {
        expect(columns.find((entry) => entry.column === column)?.can_update, column).toBe(false);
      }
    });

    it('ticket_messages: SELECT and INSERT only, and no UPDATE on any column (append-only)', async () => {
      expect(await tablePrivileges('resolveai.ticket_messages')).toEqual([
        { select: true, insert: true, update: false, delete: false, truncate: false, references: false, trigger: false },
      ]);
      expect(await rows(sql`select has_any_column_privilege('resolveai.ticket_messages', 'UPDATE') as any_update`)).toEqual([
        { any_update: false },
      ]);
    });

    it('ticket_counters: SELECT, INSERT and UPDATE (the counter bump), nothing else', async () => {
      expect(await tablePrivileges('resolveai.ticket_counters')).toEqual([
        { select: true, insert: true, update: true, delete: false, truncate: false, references: false, trigger: false },
      ]);
    });
  });

  describe('S2: row-level security and ownership', () => {
    it('RLS is enabled and forced on all three tables, owned by resolveai_owner', async () => {
      expect(
        await rows(sql`
          select c.relname as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                 pg_catalog.pg_get_userbyid(c.relowner) as owner
          from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'resolveai' and c.relname in ('tickets', 'ticket_messages', 'ticket_counters')
          order by c.relname`),
      ).toEqual([
        { table: 'ticket_counters', enabled: true, forced: true, owner: 'resolveai_owner' },
        { table: 'ticket_messages', enabled: true, forced: true, owner: 'resolveai_owner' },
        { table: 'tickets', enabled: true, forced: true, owner: 'resolveai_owner' },
      ]);
    });

    it('every policy is for resolveai_app only, and none is for DELETE', async () => {
      const policies = await rows(sql`
        select tablename as table, policyname as policy, cmd, roles::text as roles
        from pg_catalog.pg_policies
        where schemaname = 'resolveai' and tablename in ('tickets', 'ticket_messages', 'ticket_counters')
        order by tablename, policyname`);
      expect(policies.map((policy) => policy.roles)).toEqual(Array(8).fill('{resolveai_app}'));
      expect(policies.map((policy) => `${String(policy.table)}:${String(policy.cmd)}`)).toEqual([
        'ticket_counters:INSERT',
        'ticket_counters:SELECT',
        'ticket_counters:UPDATE',
        'ticket_messages:INSERT',
        'ticket_messages:SELECT',
        'tickets:INSERT',
        'tickets:SELECT',
        'tickets:UPDATE',
      ]);
    });
  });

  describe('S3: enum types', () => {
    it('are owned by resolveai_owner, and neither PUBLIC nor resolveai_app has USAGE', async () => {
      expect(
        await rows(sql`
          select t.typname as name, pg_catalog.pg_get_userbyid(t.typowner) as owner,
                 has_type_privilege('resolveai_app', t.oid, 'USAGE') as app_usage,
                 (select count(*) from pg_catalog.aclexplode(coalesce(t.typacl, pg_catalog.acldefault('T', t.typowner))) a
                  where a.grantee = 0)::int as public_grants
          from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace
          where n.nspname = 'resolveai' and t.typname in ('ticket_status', 'ticket_message_visibility')
          order by t.typname`),
      ).toEqual([
        { name: 'ticket_message_visibility', owner: 'resolveai_owner', app_usage: false, public_grants: 0 },
        { name: 'ticket_status', owner: 'resolveai_owner', app_usage: false, public_grants: 0 },
      ]);
    });
  });

  describe('S4: the app role cannot delete, truncate or rewrite fixed columns', () => {
    const run = (statement: SQL) => attempt(database, (tx) => tx.execute(statement));

    it.each([
      ['DELETE on tickets', sql`delete from resolveai.tickets`],
      ['TRUNCATE on tickets', sql`truncate resolveai.tickets`],
      ['DELETE on ticket_messages', sql`delete from resolveai.ticket_messages`],
      ['UPDATE on ticket_messages', sql`update resolveai.ticket_messages set body = body where false`],
      ['DELETE on ticket_counters', sql`delete from resolveai.ticket_counters`],
      ['UPDATE of tickets.number', sql`update resolveai.tickets set number = number where false`],
      ['UPDATE of tickets.organization_id', sql`update resolveai.tickets set organization_id = organization_id where false`],
      ['UPDATE of tickets.requester_id', sql`update resolveai.tickets set requester_id = requester_id where false`],
      ['UPDATE of tickets.subject', sql`update resolveai.tickets set subject = subject where false`],
      ['UPDATE of tickets.category', sql`update resolveai.tickets set category = category where false`],
      ['UPDATE of tickets.created_at', sql`update resolveai.tickets set created_at = created_at where false`],
    ])('%s is denied (42501)', async (_name, statement) => {
      expect(await run(statement)).toBe('42501');
    });

    it.each(MUTABLE_TICKET_COLUMNS)('UPDATE of tickets.%s is allowed', async (column) => {
      expect(await run(sql`update resolveai.tickets set ${sql.identifier(column)} = ${sql.identifier(column)} where false`)).toBe(
        'succeeded',
      );
    });
  });

  describe('S5: constraints reject bad rows', () => {
    /** Inserts one ticket in organization A and applies the overrides on top of a valid row. */
    const insertTicket = (overrides: Record<string, unknown>) =>
      attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        await tx.insert(tickets).values({
          organizationId: ORG_A,
          number: 1,
          subject: 'A subject',
          requesterId: MEMBERSHIP_XA,
          ...overrides,
        } as typeof tickets.$inferInsert);
      });

    it('accepts a valid row, and the longest allowed subject and category', async () => {
      expect(await insertTicket({})).toBe('succeeded');
      expect(await insertTicket({ subject: 'x'.repeat(200), category: 'c'.repeat(100) })).toBe('succeeded');
      expect(await insertTicket({ status: 'in_progress', assigneeId: MEMBERSHIP_UA })).toBe('succeeded');
      expect(await insertTicket({ status: 'resolved', resolvedAt: new Date() })).toBe('succeeded');
      expect(await insertTicket({ status: 'resolved', resolvedAt: new Date(), assigneeId: MEMBERSHIP_UA })).toBe('succeeded');
    });

    it.each([
      ['a blank subject', { subject: '   ' }],
      ['an empty subject', { subject: '' }],
      ['a 201-character subject', { subject: 'x'.repeat(201) }],
      ['a category with a leading space', { category: ' hardware' }],
      ['an empty category', { category: '' }],
      ['a 101-character category', { category: 'c'.repeat(101) }],
      ['number 0', { number: 0 }],
      ['an open ticket with an assignee', { status: 'open', assigneeId: MEMBERSHIP_UA }],
      ['an in-progress ticket without an assignee', { status: 'in_progress' }],
      ['a pending ticket without an assignee', { status: 'pending_customer' }],
      ['a resolved ticket without resolved_at', { status: 'resolved' }],
      ['resolved_at on an open ticket', { resolvedAt: new Date() }],
    ])('rejects %s (23514)', async (_name, overrides) => {
      expect(await insertTicket(overrides)).toBe('23514');
    });

    it('rejects a second ticket with the same number in an organization (23505)', async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        const row = { organizationId: ORG_A, number: 7, subject: 's', requesterId: MEMBERSHIP_XA };
        await tx.insert(tickets).values(row);
        await tx.insert(tickets).values(row);
      });
      expect(state).toBe('23505');
    });

    it('allows the same number in two organizations', async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        await tx.insert(tickets).values({ organizationId: ORG_A, number: 7, subject: 's', requesterId: MEMBERSHIP_XA });
        await setTestContext(tx, { organizationId: ORG_B });
        await tx.insert(tickets).values({ organizationId: ORG_B, number: 7, subject: 's', requesterId: MEMBERSHIP_XB });
      });
      expect(state).toBe('succeeded');
    });

    describe('message bodies (TKT-1: 1–20,000 characters)', () => {
      const insertMessage = (body: string) =>
        attempt(database, async (tx: Transaction) => {
          await setTestContext(tx, { organizationId: ORG_A });
          const [ticket] = await tx
            .insert(tickets)
            .values({ organizationId: ORG_A, number: 1, subject: 's', requesterId: MEMBERSHIP_XA })
            .returning({ id: tickets.id });
          await tx.execute(sql`
            insert into resolveai.ticket_messages (organization_id, ticket_id, author_id, visibility, body)
            values (${ORG_A}, ${ticket!.id}, ${MEMBERSHIP_XA}, 'public', ${body})`);
        });

      it('accepts 1 and 20,000 characters', async () => {
        expect(await insertMessage('x')).toBe('succeeded');
        expect(await insertMessage('x'.repeat(20_000))).toBe('succeeded');
      });

      it.each([
        ['an empty body', ''],
        ['a blank body', '   '],
        ['a 20,001-character body', 'x'.repeat(20_001)],
      ])('rejects %s (23514)', async (_name, body) => {
        expect(await insertMessage(body)).toBe('23514');
      });
    });
  });

  describe('S6: composite foreign keys keep every reference inside the ticket’s organization (INV-2, ARCHITECTURE §7.2)', () => {
    it('rejects a requester membership of another organization (23503)', async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        await tx.insert(tickets).values({ organizationId: ORG_A, number: 1, subject: 's', requesterId: MEMBERSHIP_XB });
      });
      expect(state).toBe('23503');
    });

    it('rejects an assignee membership of another organization (23503)', async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        await tx.insert(tickets).values({
          organizationId: ORG_A,
          number: 1,
          subject: 's',
          requesterId: MEMBERSHIP_XA,
          status: 'in_progress',
          assigneeId: MEMBERSHIP_VB,
        });
      });
      expect(state).toBe('23503');
    });

    it('rejects a message author of another organization (23503)', async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        const [ticket] = await tx
          .insert(tickets)
          .values({ organizationId: ORG_A, number: 1, subject: 's', requesterId: MEMBERSHIP_XA })
          .returning({ id: tickets.id });
        await tx.execute(sql`
          insert into resolveai.ticket_messages (organization_id, ticket_id, author_id, visibility, body)
          values (${ORG_A}, ${ticket!.id}, ${MEMBERSHIP_VB}, 'public', 'hello')`);
      });
      expect(state).toBe('23503');
    });

    it('rejects a message on a ticket that does not exist in the organization (23503)', async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        await tx.execute(sql`
          insert into resolveai.ticket_messages (organization_id, ticket_id, author_id, visibility, body)
          values (${ORG_A}, gen_random_uuid(), ${MEMBERSHIP_XA}, 'public', 'hello')`);
      });
      expect(state).toBe('23503');
    });

    it('a referenced membership cannot be deleted by the app role either (no DELETE privilege, 42501)', async () => {
      expect(await attempt(database, (tx) => tx.execute(sql`delete from resolveai.memberships`))).toBe('42501');
    });
  });

  describe('S7: indexes', () => {
    it('has the primary keys, the unique keys and one index per queue', async () => {
      const names = (
        await rows(sql`
          select indexname as name from pg_catalog.pg_indexes
          where schemaname = 'resolveai' and tablename in ('tickets', 'ticket_messages', 'ticket_counters')`)
      ).map((row) => row.name as string);
      expect(names.sort()).toEqual(
        [
          'ticket_counters_pkey',
          'ticket_messages_pkey',
          'ticket_messages_ticket_idx',
          'tickets_all_idx',
          'tickets_escalated_idx',
          'tickets_mine_idx',
          'tickets_organization_id_id_key',
          'tickets_organization_id_number_key',
          'tickets_pkey',
          'tickets_requester_idx',
          'tickets_unassigned_idx',
        ].sort(),
      );
    });

    it('the queue indexes sort newest first with NULLS LAST, the order the repository asks for', async () => {
      const defs = await rows(sql`
        select indexname as name, indexdef as def from pg_catalog.pg_indexes
        where schemaname = 'resolveai' and indexname in ('tickets_all_idx', 'tickets_mine_idx', 'tickets_unassigned_idx', 'tickets_escalated_idx', 'tickets_requester_idx')`);
      expect(defs).toHaveLength(5);
      for (const { name, def } of defs) {
        expect(String(def), String(name)).toContain('created_at DESC NULLS LAST, id DESC NULLS LAST');
      }
    });
  });
});

// The table's column order, to compare the privileges query (which follows attnum) with a set.
const columnOrder = [
  'id',
  'organization_id',
  'number',
  'subject',
  'category',
  'status',
  'requester_id',
  'assignee_id',
  'escalated',
  'first_response_at',
  'resolved_at',
  'created_at',
  'updated_at',
];
