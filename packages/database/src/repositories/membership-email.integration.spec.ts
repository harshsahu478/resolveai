// The `memberships_email_format` check (migration 0010, M3-5a-2) and the email repository reads.
// Every write runs in a transaction that is rolled back, so the suite leaves no rows behind.
//
// DATABASE_URL (as resolveai_app) comes from the environment or packages/database/.env. Locally
// the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../client.js';
import { memberships, organizations, users } from '../schema/index.js';
import type { TenantTransaction } from '../tenant.js';
import { attempt as attemptIn, inCi, inRolledBackTransaction, readAppDatabaseUrl, setTestContext, type Transaction } from '../testing/integration.js';
import { getMembershipEmails, listActiveStaff, normalizeMembershipEmail } from './membership-email.js';

const databaseUrl = readAppDatabaseUrl();

async function seedOrganization(tx: Transaction): Promise<string> {
  const id = randomUUID();
  await setTestContext(tx, { organizationId: id });
  await tx.insert(organizations).values({ id, name: 'Email test', slug: `test-${randomUUID().slice(0, 8)}` });
  return id;
}

async function addMember(
  tx: Transaction,
  organizationId: string,
  values: { email?: string | null; role?: 'admin' | 'manager' | 'agent' | 'customer'; status?: 'active' | 'deactivated' },
): Promise<string> {
  const [user] = await tx.insert(users).values({ authUserId: randomUUID() }).returning({ id: users.id });
  const [membership] = await tx
    .insert(memberships)
    .values({
      organizationId,
      userId: user!.id,
      role: values.role ?? 'agent',
      status: values.status ?? 'active',
      email: values.email ?? null,
    })
    .returning({ id: memberships.id });
  return membership!.id;
}

describe.skipIf(!databaseUrl && !inCi)('memberships.email (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(() => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 2 });
  });

  afterAll(async () => {
    await database?.close();
  });

  const attempt = (work: (tx: Transaction) => Promise<unknown>) => attemptIn(database, work);
  const insertWithEmail = (email: string | null) =>
    attempt(async (tx) => addMember(tx, await seedOrganization(tx), { email }));

  describe('the memberships_email_format check', () => {
    it.each([
      ['a normal lowercase address (sam@mail.com)', 'sam@mail.com'],
      ['a plus tag and subdomains', 'sam+tag@mail.eu.example.com'],
      ['exactly 254 characters', `${'a'.repeat(254 - '@x.co'.length)}@x.co`],
      ['no email at all (null)', null],
    ])('accepts %s', async (_name, email) => {
      expect(await insertWithEmail(email)).toBe('succeeded');
    });

    it.each([
      ['an inner space ("a b@x.com")', 'a b@x.com'],
      ['an uppercase address', 'Sam@Mail.com'],
      ['a leading space', ' sam@mail.com'],
      ['a trailing space', 'sam@mail.com '],
      ['255 characters (too long)', `${'a'.repeat(255 - '@x.co'.length)}@x.co`],
      ['no @', 'sam.mail.com'],
      ['two @', 'a@@b.com'],
      ['nothing before the @', '@mail.com'],
      ['nothing after the @', 'sam@'],
      ['an empty string', ''],
      ['two characters', 'a@'],
    ])('rejects %s (check violation, 23514)', async (_name, email) => {
      expect(await insertWithEmail(email)).toBe('23514');
    });

    it('accepts every address the normalizer stores, and the letter s in the local part (the backslash is in the SQL)', async () => {
      for (const raw of ['Sam@Mail.COM', ' sass@s.example ', 'sam@mail.com']) {
        const email = normalizeMembershipEmail(raw);
        expect(email).not.toBeNull();
        expect(await insertWithEmail(email)).toBe('succeeded');
      }
    });
  });

  describe('getMembershipEmails and listActiveStaff', () => {
    it('returns emails by membership ID for this organization only, deactivated members included', async () => {
      await inRolledBackTransaction(database, async (tx) => {
        const first = await seedOrganization(tx);
        const a = await addMember(tx, first, { email: 'a@x.test', role: 'customer' });
        const b = await addMember(tx, first, { email: null, role: 'agent', status: 'deactivated' });
        const second = await seedOrganization(tx); // the context moves to the second organization
        const c = await addMember(tx, second, { email: 'c@x.test' });
        const tenantTx = tx as unknown as TenantTransaction;
        const found = await getMembershipEmails(tenantTx, [c, a, b, c]);
        expect([...found.entries()]).toEqual([[c, 'c@x.test']]); // a and b belong to the other organization
        await setTestContext(tx, { organizationId: first });
        const back = await getMembershipEmails(tenantTx, [a, b, c]);
        expect(Object.fromEntries(back)).toEqual({ [a]: 'a@x.test', [b]: null });
        expect(await getMembershipEmails(tenantTx, [])).toEqual(new Map());
      });
    });

    it('lists active staff only, by email with unknown emails last, then by ID', async () => {
      await inRolledBackTransaction(database, async (tx) => {
        const org = await seedOrganization(tx);
        const zed = await addMember(tx, org, { email: 'zed@x.test', role: 'admin' });
        const amy = await addMember(tx, org, { email: 'amy@x.test', role: 'agent' });
        const none1 = await addMember(tx, org, { email: null, role: 'manager' });
        const none2 = await addMember(tx, org, { email: null, role: 'agent' });
        await addMember(tx, org, { email: 'gone@x.test', role: 'agent', status: 'deactivated' });
        await addMember(tx, org, { email: 'cust@x.test', role: 'customer' });
        const list = await listActiveStaff(tx as unknown as TenantTransaction);
        const unknown = [none1, none2].sort();
        expect(list.map((member) => member.id)).toEqual([amy, zed, ...unknown]);
        expect(list.find((member) => member.id === zed)).toEqual({ id: zed, role: 'admin', email: 'zed@x.test' });
      });
    });
  });
});
