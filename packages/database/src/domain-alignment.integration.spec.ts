// The database and @resolveai/domain must agree on the words they share (M3-2): the membership
// roles, the ticket statuses, and which status/assignee pairs are consistent (PRD D10, §4.1,
// INV-2; ARCHITECTURE §4.2, which lets the database package depend on the domain).
//
// @resolveai/domain is read from its built dist/ (a workspace dependency of this package for
// tests only). `pnpm install` builds it through its `prepare` script; after changing the domain
// locally, run `pnpm --filter @resolveai/domain build`, or this suite sees the old values.
//
// DATABASE_URL comes from the shell or packages/database/.env (see testing/integration.ts).
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { isConsistent, MEMBER_ROLES, TICKET_STATUSES } from '@resolveai/domain';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';
import { membershipRole, ticketMessageVisibility, ticketStatus, tickets } from './schema/index.js';
import { ensureTenancyFixtures, MEMBERSHIP_UA, MEMBERSHIP_XA, ORG_A } from './testing/fixtures.js';
import { attempt, inCi, readAppDatabaseUrl, setTestContext } from './testing/integration.js';

const databaseUrl = readAppDatabaseUrl();

describe('the domain and the Drizzle schema use the same literals', () => {
  it('E1: MEMBER_ROLES equals the membership_role enum, in order', () => {
    expect([...MEMBER_ROLES]).toEqual([...membershipRole.enumValues]);
  });

  it('E2: TICKET_STATUSES equals the ticket_status enum, in order', () => {
    expect([...TICKET_STATUSES]).toEqual([...ticketStatus.enumValues]);
  });

  it('E4: the message visibilities are public and internal', () => {
    expect([...ticketMessageVisibility.enumValues]).toEqual(['public', 'internal']);
  });
});

describe.skipIf(!databaseUrl && !inCi)('the domain and the live database agree (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 1 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  const labels = async (type: string): Promise<string[]> =>
    (
      await database.db.execute(sql`
        select e.enumlabel as label from pg_catalog.pg_enum e
        where e.enumtypid = ${type}::regtype order by e.enumsortorder`)
    ).rows.map((row) => row.label as string);

  it('E1: the membership_role labels in the database equal MEMBER_ROLES, in order', async () => {
    expect(await labels('resolveai.membership_role')).toEqual([...MEMBER_ROLES]);
  });

  it('E2: the ticket_status labels in the database equal TICKET_STATUSES, in order', async () => {
    expect(await labels('resolveai.ticket_status')).toEqual([...TICKET_STATUSES]);
  });

  it('E4: the ticket_message_visibility labels in the database are public and internal', async () => {
    expect(await labels('resolveai.ticket_message_visibility')).toEqual(['public', 'internal']);
  });

  describe('E3: the database accepts a status/assignee pair exactly when isConsistent does', () => {
    const pairs = TICKET_STATUSES.flatMap((status) =>
      [null, MEMBERSHIP_UA].map((assigneeId) => ({ status, assigneeId })),
    );

    it.each(pairs)('status $status with assignee $assigneeId', async ({ status, assigneeId }) => {
      const domainSays = isConsistent({
        organizationId: ORG_A,
        status,
        requesterId: MEMBERSHIP_XA,
        assigneeId,
        escalated: false,
      });
      const databaseSays = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A });
        await tx.insert(tickets).values({
          organizationId: ORG_A,
          number: 1,
          subject: 's',
          requesterId: MEMBERSHIP_XA,
          status,
          assigneeId,
          // resolved_at must match the status, a separate rule from the one under test.
          ...(status === 'resolved' ? { resolvedAt: new Date() } : {}),
        });
      });
      expect(databaseSays).toBe(domainSays ? 'succeeded' : '23514');
    });
  });
});
