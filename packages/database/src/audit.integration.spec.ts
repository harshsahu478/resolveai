// The append-only organization audit log (M1-4): PRD AUD-1, AUD-2; ARCHITECTURE §7.3, §11.2.
// Connects as the runtime role resolveai_app. Every write runs in a transaction that is rolled
// back, so no audit rows (or organizations) are left behind; the organizations the events need
// are created inside the same transaction, with setTestContext switching between them.
//
// DATABASE_URL comes from the shell or packages/database/.env (see testing/integration.ts).
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { eq, type SQL, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordAuditEvent } from './audit.js';
import { createDatabase, type Database, type Transaction } from './client.js';
import { auditEvents, organizations } from './schema/index.js';
import type { TenantTransaction } from './tenant.js';
import {
  attempt,
  inCi,
  inRolledBackTransaction,
  readAppDatabaseUrl,
  setTestContext,
} from './testing/integration.js';

const databaseUrl = readAppDatabaseUrl();

/** Creates an organization (after making it the context) and leaves the context on it. */
async function createOrganization(tx: Transaction): Promise<string> {
  const id = randomUUID();
  await setTestContext(tx, { organizationId: id });
  await tx.insert(organizations).values({ id, name: 'Audit test', slug: `test-${randomUUID().slice(0, 8)}` });
  return id;
}

// The rolled-back test transactions carry a context set by setTestContext, so they stand in for a
// TenantTransaction here; production code gets one only from the helpers in tenant.ts.
const asTenant = (tx: Transaction) => tx as TenantTransaction;

/** Inserts one event row directly with SQL, for values the typed writer cannot express. */
function rawEvent(tx: Transaction, columns: { actorType?: string; actorUserId?: string | null; action?: string; targetType?: string; before?: string | null; after?: string | null }) {
  return tx.execute(sql`
    insert into resolveai.audit_events (actor_type, actor_user_id, action, target_type, "before", "after")
    values ((${columns.actorType ?? 'system'})::text::resolveai.audit_actor_type, ${columns.actorUserId ?? null}::uuid,
            ${columns.action ?? 'ticket.created'}, ${columns.targetType ?? 'ticket'},
            ${columns.before ?? null}::jsonb, ${columns.after ?? null}::jsonb)`);
}

describe.skipIf(!databaseUrl && !inCi)('audit log (integration, AUD-1, needs DATABASE_URL)', () => {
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

  describe('AUD-1: append-only for resolveai_app', () => {
    it('A1: resolveai_app has exactly SELECT and INSERT on resolveai.audit_events', async () => {
      expect(
        await rows(sql`
          select
            has_table_privilege('resolveai.audit_events', 'SELECT') as select,
            has_table_privilege('resolveai.audit_events', 'INSERT') as insert,
            has_table_privilege('resolveai.audit_events', 'UPDATE') as update,
            has_table_privilege('resolveai.audit_events', 'DELETE') as delete,
            has_table_privilege('resolveai.audit_events', 'TRUNCATE') as truncate,
            has_table_privilege('resolveai.audit_events', 'REFERENCES') as references,
            has_table_privilege('resolveai.audit_events', 'TRIGGER') as trigger`),
      ).toEqual([
        { select: true, insert: true, update: false, delete: false, truncate: false, references: false, trigger: false },
      ]);
    });

    it.each([
      ['UPDATE', `update resolveai.audit_events set action = 'ticket.tampered'`],
      ['DELETE', 'delete from resolveai.audit_events'],
      ['TRUNCATE', 'truncate resolveai.audit_events'],
    ])('A2: %s is refused (insufficient privilege, 42501), even on a row in the context org', async (_verb, statement) => {
      expect(
        await attempt(database, async (tx) => {
          await createOrganization(tx);
          await recordAuditEvent(asTenant(tx), { actor: { type: 'system' }, action: 'ticket.created', target: { type: 'ticket' } });
          await tx.execute(sql.raw(statement));
        }),
      ).toBe('42501');
    });
  });

  describe('RLS', () => {
    it('A3: RLS is enabled and forced, with exactly a SELECT and an INSERT policy for resolveai_app', async () => {
      expect(
        await rows(sql`
          select c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
                 pg_catalog.pg_get_userbyid(c.relowner) as owner
          from pg_catalog.pg_class c where c.oid = 'resolveai.audit_events'::regclass`),
      ).toEqual([{ enabled: true, forced: true, owner: 'resolveai_owner' }]);
      expect(
        await rows(sql`
          select policyname as policy, cmd, roles::text as roles from pg_catalog.pg_policies
          where schemaname = 'resolveai' and tablename = 'audit_events' order by policyname`),
      ).toEqual([
        { policy: 'audit_events_insert', cmd: 'INSERT', roles: '{resolveai_app}' },
        { policy: 'audit_events_select', cmd: 'SELECT', roles: '{resolveai_app}' },
      ]);
    });

    it('A4: an event written in org A takes A from the context and is invisible in org B and with no context', async () => {
      const seen = await inRolledBackTransaction(database, async (tx) => {
        const orgB = await createOrganization(tx);
        const orgA = await createOrganization(tx);
        const actorId = randomUUID();
        const { id } = await recordAuditEvent(asTenant(tx), {
          actor: { type: 'user', userId: actorId },
          action: 'ticket.status_changed',
          target: { type: 'ticket', id: randomUUID() },
          ip: '203.0.113.7',
          before: { status: 'open' },
          after: { status: 'in_progress' },
        });
        const inA = await tx.select().from(auditEvents).where(eq(auditEvents.id, id));
        await setTestContext(tx, { organizationId: orgB });
        const inB = await tx.select().from(auditEvents).where(eq(auditEvents.id, id));
        await setTestContext(tx, {});
        const noContext = await tx.select().from(auditEvents);
        return { orgA, actorId, inA, inB, noContext };
      });
      expect(seen.inA).toHaveLength(1);
      expect(seen.inA[0]).toMatchObject({
        organizationId: seen.orgA,
        actorType: 'user',
        actorUserId: seen.actorId,
        action: 'ticket.status_changed',
        targetType: 'ticket',
        ip: '203.0.113.7',
        before: { status: 'open' },
        after: { status: 'in_progress' },
      });
      expect(seen.inB).toEqual([]);
      expect(seen.noContext).toEqual([]);
    });

    it("A5: an insert naming another org than the context fails the WITH CHECK (42501)", async () => {
      expect(
        await attempt(database, async (tx) => {
          const orgB = await createOrganization(tx);
          await createOrganization(tx); // context is now org A
          await tx.insert(auditEvents).values({ organizationId: orgB, actorType: 'system', action: 'ticket.created', targetType: 'ticket' });
        }),
      ).toBe('42501');
    });

    it('A6: an insert with no org context fails: RLS WITH CHECK runs before NOT NULL (42501)', async () => {
      // organization_id defaults to current_org_id(), which is NULL here. PostgreSQL checks RLS
      // WITH CHECK before the NOT NULL constraint, so this is 42501 and not 23502.
      expect(
        await attempt(database, async (tx) => {
          await setTestContext(tx, {});
          await rawEvent(tx, {});
        }),
      ).toBe('42501');
    });
  });

  describe('constraints', () => {
    async function inOrganization(work: (tx: Transaction) => Promise<unknown>): Promise<string> {
      return attempt(database, async (tx) => {
        await createOrganization(tx);
        await work(tx);
      });
    }

    it.each([
      ['a user actor without a user ID', { actorType: 'user', actorUserId: null }],
      ['a system actor with a user ID', { actorType: 'system', actorUserId: randomUUID() }],
    ])('A7: rejects %s (23514)', async (_case, columns) => {
      expect(await inOrganization((tx) => rawEvent(tx, columns))).toBe('23514');
    });

    it.each(['ticket.created', 'ticket.status_changed', 'knowledge_document.replaced', `a.${'b'.repeat(98)}`])(
      'A8: accepts the action %s',
      async (action) => {
        expect(await inOrganization((tx) => rawEvent(tx, { action }))).toBe('succeeded');
      },
    );

    it.each([
      ['no dot', 'ticket'],
      ['uppercase letters', 'Ticket.created'],
      ['an empty event', 'ticket.'],
      ['an empty domain', '.created'],
      ['two dots', 'ticket.status.changed'],
      ['a hyphen', 'ticket.status-changed'],
      ['a double underscore', 'ticket.status__changed'],
      ['a digit', 'ticket2.created'],
      ['more than 100 characters', `a.${'b'.repeat(99)}`],
    ])('A8: rejects an action with %s (23514)', async (_case, action) => {
      expect(await inOrganization((tx) => rawEvent(tx, { action }))).toBe('23514');
    });

    it.each(['ticket', 'knowledge_document', 'a'.repeat(100)])('A9: accepts the target type %s', async (targetType) => {
      expect(await inOrganization((tx) => rawEvent(tx, { targetType }))).toBe('succeeded');
    });

    it.each([
      ['a dot', 'ticket.message'],
      ['uppercase letters', 'Ticket'],
      ['a leading underscore', '_ticket'],
      ['an empty value', ''],
      ['more than 100 characters', 'a'.repeat(101)],
    ])('A9: rejects a target type with %s (23514)', async (_case, targetType) => {
      expect(await inOrganization((tx) => rawEvent(tx, { targetType }))).toBe('23514');
    });

    it.each([
      ['a JSON array', '[]'],
      ['a JSON string', '"text"'],
      ['a JSON number', '1'],
      ['JSON null', 'null'],
    ])('A10: rejects %s as before or after (23514)', async (_case, value) => {
      expect(await inOrganization((tx) => rawEvent(tx, { before: value }))).toBe('23514');
      expect(await inOrganization((tx) => rawEvent(tx, { after: value }))).toBe('23514');
    });

    it('A10: accepts a JSON object, and SQL NULL, as before and after', async () => {
      expect(await inOrganization((tx) => rawEvent(tx, { before: '{"status":"open"}', after: null }))).toBe('succeeded');
    });
  });

  describe('writer behaviour', () => {
    it('A11: events written in one transaction have non-decreasing occurred_at', async () => {
      const times = await inRolledBackTransaction(database, async (tx) => {
        await createOrganization(tx);
        const ids: string[] = [];
        for (const action of ['ticket.created', 'ticket.assigned', 'ticket.status_changed']) {
          ids.push((await recordAuditEvent(asTenant(tx), { actor: { type: 'system' }, action, target: { type: 'ticket' } })).id);
        }
        const found = await tx.select({ id: auditEvents.id, occurredAt: auditEvents.occurredAt }).from(auditEvents);
        return ids.map((id) => found.find((row) => row.id === id)!.occurredAt.getTime());
      });
      expect(times).toHaveLength(3);
      expect(times[1]!).toBeGreaterThanOrEqual(times[0]!);
      expect(times[2]!).toBeGreaterThanOrEqual(times[1]!);
    });

    it('A12: an event written in a transaction that rolls back is gone with it', async () => {
      let written: { organizationId: string; eventId: string } | undefined;
      await expect(
        database.db.transaction(async (tx) => {
          const organizationId = await createOrganization(tx);
          const { id } = await recordAuditEvent(asTenant(tx), { actor: { type: 'system' }, action: 'ticket.created', target: { type: 'ticket' } });
          written = { organizationId, eventId: id };
          throw new Error('business change failed');
        }),
      ).rejects.toThrow('business change failed');
      const afterwards = await inRolledBackTransaction(database, async (tx) => {
        await setTestContext(tx, { organizationId: written!.organizationId });
        return tx.select().from(auditEvents).where(eq(auditEvents.id, written!.eventId));
      });
      expect(afterwards).toEqual([]);
    });
  });
});
