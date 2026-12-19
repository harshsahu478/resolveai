// Ticket repositories and tenant isolation of the ticket tables (M3-2): PRD TKT-1..5, TKT-2,
// INV-3, TEN-4, TEN-7, CUS-2..4; ARCHITECTURE §7.3, §13.2.
// Connects as the runtime role resolveai_app. Every write runs in a transaction that is rolled
// back (resolveai_app has no DELETE, so nothing may be committed): tests that assert an exact
// queue or page build their own organization inside the transaction, so rows other suites commit
// to the fixture organizations can't change the result.
//
// DATABASE_URL comes from the shell or packages/database/.env (see testing/integration.ts).
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditEvents, memberships, organizations, ticketCounters, ticketMessages, tickets, users } from '../schema/index.js';
import type { Database, Transaction } from '../client.js';
import { createDatabase } from '../client.js';
import { TenantContextError, type TenantTransaction, withOrganizationContext } from '../tenant.js';
import {
  MEMBERSHIP_UA,
  MEMBERSHIP_UB,
  MEMBERSHIP_VB,
  MEMBERSHIP_WA,
  MEMBERSHIP_XA,
  MEMBERSHIP_XB,
  MEMBERSHIP_YA,
  ORG_A,
  ORG_B,
  USER_U,
  USER_V,
  USER_X,
  USER_Y,
  ensureTenancyFixtures,
} from '../testing/fixtures.js';
import { attempt, inCi, inRolledBackTransaction, readAppDatabaseUrl, setTestContext } from '../testing/integration.js';
import {
  addTicketMessage,
  createTicket,
  getTicketById,
  getTicketForRequester,
  getTicketForUpdate,
  InvalidTicketCursorError,
  listMessagesForStaff,
  listPublicMessages,
  listTicketsForRequester,
  listTicketsForStaff,
  saveTicketChange,
  type TicketPage,
  type TicketRecord,
  unassignTicketsOfDeactivatedMember,
} from './tickets.js';

const databaseUrl = readAppDatabaseUrl();

// The rolled-back test transactions carry a context set by setTestContext, so they stand in for a
// TenantTransaction here; production code gets one only from the helpers in tenant.ts.
const asTenant = (tx: Transaction) => tx as TenantTransaction;
const userActor = (userId: string) => ({ type: 'user' as const, userId });

type Role = 'admin' | 'manager' | 'agent' | 'customer';

/** Creates an organization (after making it the context) and leaves the context on it. */
async function freshOrganization(tx: Transaction): Promise<string> {
  const id = randomUUID();
  await setTestContext(tx, { organizationId: id });
  await tx.insert(organizations).values({ id, name: 'Ticket test', slug: `test-${randomUUID().slice(0, 8)}` });
  return id;
}

/** A new user with a membership in `organizationId`; the context must be on that organization. */
async function addMember(
  tx: Transaction,
  organizationId: string,
  role: Role,
  status: 'active' | 'deactivated' = 'active',
): Promise<{ membershipId: string; userId: string }> {
  const [user] = await tx.insert(users).values({ authUserId: randomUUID() }).returning({ id: users.id });
  const [membership] = await tx
    .insert(memberships)
    .values({ organizationId, userId: user!.id, role, status })
    .returning({ id: memberships.id });
  return { membershipId: membership!.id, userId: user!.id };
}

async function eventsFor(tx: Transaction, ticketId: string) {
  return tx
    .select({
      action: auditEvents.action,
      actorType: auditEvents.actorType,
      actorUserId: auditEvents.actorUserId,
      before: auditEvents.before,
      after: auditEvents.after,
    })
    .from(auditEvents)
    .where(eq(auditEvents.targetId, ticketId))
    .orderBy(auditEvents.occurredAt);
}

const actions = (events: { action: string }[]) => events.map((event) => event.action);

/** Bulk-inserts tickets that need no messages, for paging and search tests. */
async function insertTickets(
  tx: Transaction,
  organizationId: string,
  requesterId: string,
  rows: { number: number; subject?: string; createdAt?: Date | ReturnType<typeof sql> }[],
): Promise<TicketRecord[]> {
  return tx
    .insert(tickets)
    .values(
      rows.map((row) => ({
        organizationId,
        number: row.number,
        subject: row.subject ?? `Ticket ${row.number}`,
        requesterId,
        ...(row.createdAt ? { createdAt: row.createdAt } : {}),
      })),
    )
    .returning();
}

/** Follows every cursor to the end. */
async function allPages(next: (cursor: string | undefined) => Promise<TicketPage>): Promise<TicketRecord[][]> {
  const pages: TicketRecord[][] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 50; guard += 1) {
    const page = await next(cursor);
    pages.push(page.items);
    if (page.nextCursor === null) return pages;
    cursor = page.nextCursor;
  }
  throw new Error('paging did not end');
}

describe.skipIf(!databaseUrl && !inCi)('tickets (integration, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    // Two or more connections: the concurrency test holds one transaction open while another waits.
    database = createDatabase(databaseUrl!, { maxConnections: 4 });
    await ensureTenancyFixtures(database);
  });

  afterAll(async () => {
    await database?.close();
  });

  const inTransaction = <T>(work: (tx: Transaction) => Promise<T>) => inRolledBackTransaction(database, work);

  describe('creating (TKT-1)', () => {
    it('numbers run on within an organization and are independent per organization', async () => {
      const result = await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const a1 = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 'one', body: 'text', actor: userActor(USER_X) });
        const a2 = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 'two', body: 'text', actor: userActor(USER_X) });
        await setTestContext(tx, { organizationId: ORG_B, userId: USER_X });
        const b1 = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XB, subject: 'one', body: 'text', actor: userActor(USER_X) });
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const a3 = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 'three', body: 'text', actor: userActor(USER_X) });
        return { a: [a1.ticket.number, a2.ticket.number, a3.ticket.number], b: b1.ticket.number };
      });
      // Relative on purpose: another suite may have committed tickets to the fixture organizations.
      expect(result.a).toEqual([result.a[0], result.a[0]! + 1, result.a[0]! + 2]);
      expect(result.b).toBeGreaterThan(0);
    });

    it('a new ticket is open, unassigned and not escalated, with the text as its first public message', async () => {
      await inTransaction(async (tx) => {
        const org = await freshOrganization(tx);
        const customer = await addMember(tx, org, 'customer');
        const { ticket, messageId } = await createTicket(asTenant(tx), {
          requesterMembershipId: customer.membershipId,
          subject: 'Printer on fire',
          body: 'It is really on fire.',
          category: 'hardware',
          actor: userActor(customer.userId),
        });
        expect(ticket).toMatchObject({
          organizationId: org,
          number: 1,
          subject: 'Printer on fire',
          category: 'hardware',
          status: 'open',
          requesterId: customer.membershipId,
          assigneeId: null,
          escalated: false,
          firstResponseAt: null,
          resolvedAt: null,
        });
        const messages = await listMessagesForStaff(asTenant(tx), ticket.id);
        expect(messages).toMatchObject([
          { id: messageId, authorId: customer.membershipId, visibility: 'public', body: 'It is really on fire.' },
        ]);
      });
    });

    it('category is null when omitted', async () => {
      await inTransaction(async (tx) => {
        const org = await freshOrganization(tx);
        const customer = await addMember(tx, org, 'customer');
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: customer.membershipId,
          subject: 's',
          body: 'b',
          actor: userActor(customer.userId),
        });
        expect(ticket.category).toBeNull();
      });
    });

    it('writes one ticket.created event with IDs and the status only, never the subject or the text', async () => {
      await inTransaction(async (tx) => {
        const org = await freshOrganization(tx);
        const customer = await addMember(tx, org, 'customer');
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: customer.membershipId,
          subject: 'SECRET-SUBJECT',
          body: 'SECRET-BODY',
          actor: userActor(customer.userId),
          ip: '203.0.113.9',
        });
        const events = await eventsFor(tx, ticket.id);
        expect(events).toEqual([
          {
            action: 'ticket.created',
            actorType: 'user',
            actorUserId: customer.userId,
            before: null,
            after: { number: 1, status: 'open', requesterId: customer.membershipId },
          },
        ]);
        expect(JSON.stringify(events)).not.toContain('SECRET');
      });
    });

    it('a rolled-back creation gives its number back', async () => {
      const numbers: number[] = [];
      for (let round = 0; round < 2; round += 1) {
        numbers.push(
          await inTransaction(async (tx) => {
            await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
            const { ticket } = await createTicket(asTenant(tx), {
              requesterMembershipId: MEMBERSHIP_XA,
              subject: 's',
              body: 'b',
              actor: userActor(USER_X),
            });
            return ticket.number;
          }),
        );
      }
      expect(numbers[1]).toBe(numbers[0]);
    });

    it('creations in one organization queue on the counter row, and a rollback gives the number back', async () => {
      // Nothing is committed: both transactions roll back, so this leaves no rows behind. It shows
      // the serialization (the second creation waits for the first) and the gap-free rollback. That
      // two committed creations get different numbers follows from PostgreSQL's row lock.
      class Abort extends Error {}
      const create = (tx: Transaction) =>
        createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 's', body: 'b', actor: userActor(USER_X) });

      let releaseFirst!: () => void;
      const firstMayEnd = new Promise<void>((resolve) => (releaseFirst = resolve));
      let firstHasNumber!: () => void;
      const firstReady = new Promise<void>((resolve) => (firstHasNumber = resolve));
      let firstNumber = 0;
      let secondNumber = 0;
      let secondDone = false;

      const first = database.db
        .transaction(async (tx) => {
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
          firstNumber = (await create(tx)).ticket.number;
          firstHasNumber();
          await firstMayEnd;
          throw new Abort();
        })
        .catch((error: unknown) => {
          if (!(error instanceof Abort)) throw error;
        });
      await firstReady;
      const second = database.db
        .transaction(async (tx) => {
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
          secondNumber = (await create(tx)).ticket.number;
          secondDone = true;
          throw new Abort();
        })
        .catch((error: unknown) => {
          if (!(error instanceof Abort)) throw error;
        });

      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(secondDone, 'the second creation must wait for the first').toBe(false);
      releaseFirst();
      await Promise.all([first, second]);
      expect(secondDone).toBe(true);
      expect(secondNumber).toBe(firstNumber);
    });

    it('a requester from another organization is rejected by the composite foreign key (23503)', async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        await createTicket(asTenant(tx), {
          requesterMembershipId: MEMBERSHIP_XB,
          subject: 's',
          body: 'b',
          actor: userActor(USER_X),
        });
      });
      expect(state).toBe('23503');
    });
  });

  describe('reading one ticket (TEN-7, CUS-2, CUS-3, CUS-4)', () => {
    it("another organization's ticket is not found, even with a valid id", async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: MEMBERSHIP_XA,
          subject: 's',
          body: 'b',
          actor: userActor(USER_X),
        });
        expect(await getTicketById(asTenant(tx), ticket.id)).toMatchObject({ id: ticket.id });
        await setTestContext(tx, { organizationId: ORG_B, userId: USER_V });
        expect(await getTicketById(asTenant(tx), ticket.id)).toBeUndefined();
        expect(await getTicketForUpdate(asTenant(tx), ticket.id)).toBeUndefined();
        expect(await getTicketForRequester(asTenant(tx), ticket.id, MEMBERSHIP_XB)).toBeUndefined();
        expect(await listMessagesForStaff(asTenant(tx), ticket.id)).toEqual([]);
        expect(await listPublicMessages(asTenant(tx), ticket.id)).toEqual([]);
      });
    });

    it.each(['', 'not-a-uuid', '1', 'RAI-1', 'RAI-1042', '00000000-0000-0000-0000-00000000000g'])(
      'a malformed id (%j) is not found and does not reach the database as a uuid',
      async (id) => {
        await inTransaction(async (tx) => {
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_U });
          expect(await getTicketById(asTenant(tx), id)).toBeUndefined();
          expect(await getTicketForUpdate(asTenant(tx), id)).toBeUndefined();
          expect(await getTicketForRequester(asTenant(tx), id, MEMBERSHIP_XA)).toBeUndefined();
        });
      },
    );

    it("a customer reads their own ticket, not another customer's in the same organization (CUS-3)", async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: MEMBERSHIP_XA,
          subject: 's',
          body: 'b',
          actor: userActor(USER_X),
        });
        expect(await getTicketForRequester(asTenant(tx), ticket.id, MEMBERSHIP_XA)).toMatchObject({ id: ticket.id });
        expect(await getTicketForRequester(asTenant(tx), ticket.id, MEMBERSHIP_YA)).toBeUndefined();
        expect(await getTicketForRequester(asTenant(tx), ticket.id, MEMBERSHIP_UA)).toBeUndefined();
      });
    });

    it('the lock option returns the requester\'s own ticket and still nothing else', async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: MEMBERSHIP_XA,
          subject: 's',
          body: 'b',
          actor: userActor(USER_X),
        });
        expect(await getTicketForRequester(asTenant(tx), ticket.id, MEMBERSHIP_XA, { lock: true })).toMatchObject({ id: ticket.id });
        expect(await getTicketForRequester(asTenant(tx), ticket.id, MEMBERSHIP_YA, { lock: true })).toBeUndefined();
        expect(await getTicketForRequester(asTenant(tx), 'RAI-1', MEMBERSHIP_XA, { lock: true })).toBeUndefined();
      });
    });

    it("X's memberships in A and B give no access across: another org's ticket id through this org is not found (CUS-2)", async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_B, userId: USER_X });
        const inB = await createTicket(asTenant(tx), {
          requesterMembershipId: MEMBERSHIP_XB,
          subject: 'b',
          body: 'b',
          actor: userActor(USER_X),
        });
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        // X's B membership id in A's context is not X's A membership: nothing matches.
        expect(await getTicketForRequester(asTenant(tx), inB.ticket.id, MEMBERSHIP_XB)).toBeUndefined();
        expect(await getTicketForRequester(asTenant(tx), inB.ticket.id, MEMBERSHIP_XA)).toBeUndefined();
      });
    });
  });

  describe('messages (TKT-2)', () => {
    it('public reads never return an internal note; staff reads return everything in order', async () => {
      await inTransaction(async (tx) => {
        const org = await freshOrganization(tx);
        const customer = await addMember(tx, org, 'customer');
        const agent = await addMember(tx, org, 'agent');
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: customer.membershipId,
          subject: 's',
          body: 'first',
          actor: userActor(customer.userId),
        });
        await addTicketMessage(asTenant(tx), {
          ticketId: ticket.id,
          authorMembershipId: agent.membershipId,
          visibility: 'internal',
          body: 'note: be careful',
          actor: userActor(agent.userId),
        });
        await addTicketMessage(asTenant(tx), {
          ticketId: ticket.id,
          authorMembershipId: agent.membershipId,
          visibility: 'public',
          body: 'reply',
          actor: userActor(agent.userId),
        });
        const staff = await listMessagesForStaff(asTenant(tx), ticket.id);
        expect(staff.map((message) => [message.visibility, message.body])).toEqual([
          ['public', 'first'],
          ['internal', 'note: be careful'],
          ['public', 'reply'],
        ]);
        const publicOnly = await listPublicMessages(asTenant(tx), ticket.id);
        expect(publicOnly.map((message) => message.body)).toEqual(['first', 'reply']);
        expect(JSON.stringify(publicOnly)).not.toContain('careful');
      });
    });

    it('writes ticket.message_added with the message id and visibility, never the text', async () => {
      await inTransaction(async (tx) => {
        const org = await freshOrganization(tx);
        const customer = await addMember(tx, org, 'customer');
        const agent = await addMember(tx, org, 'agent');
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: customer.membershipId,
          subject: 's',
          body: 'b',
          actor: userActor(customer.userId),
        });
        const message = await addTicketMessage(asTenant(tx), {
          ticketId: ticket.id,
          authorMembershipId: agent.membershipId,
          visibility: 'internal',
          body: 'SECRET-NOTE',
          actor: userActor(agent.userId),
        });
        const events = (await eventsFor(tx, ticket.id)).filter((event) => event.action === 'ticket.message_added');
        expect(events).toEqual([
          {
            action: 'ticket.message_added',
            actorType: 'user',
            actorUserId: agent.userId,
            before: null,
            after: { messageId: message.id, visibility: 'internal' },
          },
        ]);
        expect(JSON.stringify(events)).not.toContain('SECRET');
      });
    });

    it("a message on another organization's ticket is rejected by the composite foreign key (23503)", async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const { ticket } = await createTicket(asTenant(tx), {
          requesterMembershipId: MEMBERSHIP_XA,
          subject: 's',
          body: 'b',
          actor: userActor(USER_X),
        });
        await setTestContext(tx, { organizationId: ORG_B, userId: USER_V });
        await addTicketMessage(asTenant(tx), {
          ticketId: ticket.id,
          authorMembershipId: MEMBERSHIP_VB,
          visibility: 'public',
          body: 'hello',
          actor: userActor(USER_V),
        });
      });
      expect(state).toBe('23503');
    });
  });

  describe('staff queues and customer list (TKT-5)', () => {
    /** Six tickets in a new organization covering every queue; subjects name their state. */
    async function queueFixture(tx: Transaction) {
      const org = await freshOrganization(tx);
      const customer = await addMember(tx, org, 'customer');
      const admin = await addMember(tx, org, 'admin');
      const agent = await addMember(tx, org, 'agent');
      const make = async (subject: string) =>
        (
          await createTicket(asTenant(tx), {
            requesterMembershipId: customer.membershipId,
            subject,
            body: 'b',
            actor: userActor(customer.userId),
          })
        ).ticket;
      const set = (id: string, patch: Partial<typeof tickets.$inferInsert>) =>
        tx.update(tickets).set(patch).where(eq(tickets.id, id));
      const t1 = await make('t1 open');
      const t2 = await make('t2 open escalated');
      await set(t2.id, { escalated: true });
      const t3 = await make('t3 in progress admin');
      await set(t3.id, { status: 'in_progress', assigneeId: admin.membershipId });
      const t4 = await make('t4 pending agent');
      await set(t4.id, { status: 'pending_customer', assigneeId: agent.membershipId });
      const t5 = await make('t5 resolved admin');
      await set(t5.id, { status: 'resolved', assigneeId: admin.membershipId, resolvedAt: new Date() });
      const t6 = await make('t6 resolved unassigned');
      await set(t6.id, { status: 'resolved', resolvedAt: new Date() });
      return { org, customer, admin, agent, ids: { t1: t1.id, t2: t2.id, t3: t3.id, t4: t4.id, t5: t5.id, t6: t6.id } };
    }

    const subjects = (page: TicketPage) => page.items.map((ticket) => ticket.subject.split(' ')[0]);

    it('each queue returns exactly the tickets matching its definition, newest first', async () => {
      await inTransaction(async (tx) => {
        const f = await queueFixture(tx);
        const t = asTenant(tx);
        expect(subjects(await listTicketsForStaff(t, { queue: 'all' }))).toEqual(['t6', 't5', 't4', 't3', 't2', 't1']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'unassigned' }))).toEqual(['t6', 't2', 't1']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'escalated' }))).toEqual(['t2']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'mine', membershipId: f.admin.membershipId }))).toEqual(['t5', 't3']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'mine', membershipId: f.agent.membershipId }))).toEqual(['t4']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'mine', membershipId: f.customer.membershipId }))).toEqual([]);
      });
    });

    it('the status filter narrows a queue without changing its meaning', async () => {
      await inTransaction(async (tx) => {
        const f = await queueFixture(tx);
        const t = asTenant(tx);
        expect(subjects(await listTicketsForStaff(t, { queue: 'all', status: 'resolved' }))).toEqual(['t6', 't5']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'unassigned', status: 'open' }))).toEqual(['t2', 't1']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'unassigned', status: 'resolved' }))).toEqual(['t6']);
        expect(
          subjects(await listTicketsForStaff(t, { queue: 'mine', membershipId: f.admin.membershipId, status: 'in_progress' })),
        ).toEqual(['t3']);
        expect(subjects(await listTicketsForStaff(t, { queue: 'escalated', status: 'in_progress' }))).toEqual([]);
      });
    });

    it('the mine queue needs the membership id', async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_U });
        expect(() => listTicketsForStaff(asTenant(tx), { queue: 'mine' })).toThrow(/membershipId/);
      });
    });

    it("another organization's tickets never appear in a queue", async () => {
      await inTransaction(async (tx) => {
        const a = await queueFixture(tx);
        const b = await queueFixture(tx);
        // The context is now on b's organization.
        const inB = await listTicketsForStaff(asTenant(tx), { queue: 'all' });
        expect(inB.items.map((ticket) => ticket.organizationId)).toEqual(Array(6).fill(b.org));
        await setTestContext(tx, { organizationId: a.org });
        const inA = await listTicketsForStaff(asTenant(tx), { queue: 'all' });
        expect(inA.items.map((ticket) => ticket.organizationId)).toEqual(Array(6).fill(a.org));
        expect(inA.items.map((ticket) => ticket.id)).toEqual(
          [a.ids.t6, a.ids.t5, a.ids.t4, a.ids.t3, a.ids.t2, a.ids.t1],
        );
      });
    });

    it("a customer's list holds only their own tickets in the organization (CUS-2, CUS-3)", async () => {
      await inTransaction(async (tx) => {
        const org = await freshOrganization(tx);
        const one = await addMember(tx, org, 'customer');
        const two = await addMember(tx, org, 'customer');
        await insertTickets(tx, org, one.membershipId, [{ number: 1, subject: 'one-a' }, { number: 2, subject: 'one-b' }]);
        await insertTickets(tx, org, two.membershipId, [{ number: 3, subject: 'two-a' }]);
        const t = asTenant(tx);
        expect((await listTicketsForRequester(t, one.membershipId)).items.map((ticket) => ticket.subject).sort()).toEqual([
          'one-a',
          'one-b',
        ]);
        expect((await listTicketsForRequester(t, two.membershipId)).items.map((ticket) => ticket.subject)).toEqual(['two-a']);
        expect(
          (await listTicketsForRequester(t, one.membershipId, { status: 'resolved' })).items,
        ).toEqual([]);
      });
    });

    it('X sees only the tickets of the organization the context is on (CUS-2)', async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const a = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 'a', body: 'b', actor: userActor(USER_X) });
        await setTestContext(tx, { organizationId: ORG_B, userId: USER_X });
        const b = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XB, subject: 'b', body: 'b', actor: userActor(USER_X) });

        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const idsInA = (await listTicketsForRequester(asTenant(tx), MEMBERSHIP_XA, { limit: 100 })).items.map((ticket) => ticket.id);
        expect(idsInA).toContain(a.ticket.id);
        expect(idsInA).not.toContain(b.ticket.id);
        // X's membership in B, asked for through A: nothing.
        expect((await listTicketsForRequester(asTenant(tx), MEMBERSHIP_XB, { limit: 100 })).items).toEqual([]);

        await setTestContext(tx, { organizationId: ORG_B, userId: USER_X });
        const idsInB = (await listTicketsForRequester(asTenant(tx), MEMBERSHIP_XB, { limit: 100 })).items.map((ticket) => ticket.id);
        expect(idsInB).toContain(b.ticket.id);
        expect(idsInB).not.toContain(a.ticket.id);
      });
    });

    it('U is staff in A and a customer in B: each context shows the matching view only', async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_B, userId: USER_U });
        const own = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_UB, subject: 'u', body: 'b', actor: userActor(USER_U) });
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const x = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 'x', body: 'b', actor: userActor(USER_X) });

        await setTestContext(tx, { organizationId: ORG_A, userId: USER_U });
        const staffView = (await listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 100 })).items.map((ticket) => ticket.id);
        expect(staffView).toContain(x.ticket.id);
        expect(staffView).not.toContain(own.ticket.id);

        await setTestContext(tx, { organizationId: ORG_B, userId: USER_U });
        const customerView = (await listTicketsForRequester(asTenant(tx), MEMBERSHIP_UB, { limit: 100 })).items.map((ticket) => ticket.id);
        expect(customerView).toContain(own.ticket.id);
        expect(customerView).not.toContain(x.ticket.id);
      });
    });

    describe('paging', () => {
      /** An organization with one customer, ready for bulk inserts. */
      async function bulkOrganization(tx: Transaction) {
        const org = await freshOrganization(tx);
        const customer = await addMember(tx, org, 'customer');
        return { org, requester: customer.membershipId };
      }

      it('pages hold the limit, follow the newest-first order and neither repeat nor skip a ticket', async () => {
        await inTransaction(async (tx) => {
          const { org, requester } = await bulkOrganization(tx);
          const rows = await insertTickets(
            tx,
            org,
            requester,
            Array.from({ length: 7 }, (_, index) => ({
              number: index + 1,
              createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
            })),
          );
          const newestFirst = [...rows].reverse().map((ticket) => ticket.id);
          const pages = await allPages((cursor) =>
            listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 3, ...(cursor ? { cursor } : {}) }),
          );
          expect(pages.map((page) => page.length)).toEqual([3, 3, 1]);
          expect(pages.flat().map((ticket) => ticket.id)).toEqual(newestFirst);
        });
      });

      it('the last page has no cursor; an exact multiple of the limit ends cleanly', async () => {
        await inTransaction(async (tx) => {
          const { org, requester } = await bulkOrganization(tx);
          await insertTickets(tx, org, requester, [1, 2, 3, 4].map((number) => ({ number })));
          const first = await listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 2 });
          expect(first.nextCursor).not.toBeNull();
          const second = await listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 2, cursor: first.nextCursor! });
          expect(second.items).toHaveLength(2);
          expect(second.nextCursor).toBeNull();
        });
      });

      it('tickets created in the same instant are paged by id, none skipped or repeated', async () => {
        await inTransaction(async (tx) => {
          const { org, requester } = await bulkOrganization(tx);
          const same = new Date(Date.UTC(2026, 0, 1));
          const rows = await insertTickets(tx, org, requester, [1, 2, 3, 4, 5].map((number) => ({ number, createdAt: same })));
          const pages = await allPages((cursor) =>
            listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 2, ...(cursor ? { cursor } : {}) }),
          );
          const ids = pages.flat().map((ticket) => ticket.id);
          expect(new Set(ids).size).toBe(5);
          expect(ids).toEqual(rows.map((row) => row.id).sort().reverse());
        });
      });

      it('tickets that differ by microseconds are paged exactly (the cursor keeps the full timestamp)', async () => {
        await inTransaction(async (tx) => {
          const { org, requester } = await bulkOrganization(tx);
          await insertTickets(tx, org, requester, [
            { number: 1, subject: 'm1', createdAt: sql`'2026-01-01 00:00:00.000100+00'::timestamptz` },
            { number: 2, subject: 'm3', createdAt: sql`'2026-01-01 00:00:00.000300+00'::timestamptz` },
            { number: 3, subject: 'm2', createdAt: sql`'2026-01-01 00:00:00.000200+00'::timestamptz` },
          ]);
          const pages = await allPages((cursor) =>
            listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 1, ...(cursor ? { cursor } : {}) }),
          );
          expect(pages.flat().map((ticket) => ticket.subject)).toEqual(['m3', 'm2', 'm1']);
        });
      });

      it('the page size defaults to 25 and is capped at 100', async () => {
        await inTransaction(async (tx) => {
          const { org, requester } = await bulkOrganization(tx);
          await insertTickets(
            tx,
            org,
            requester,
            Array.from({ length: 101 }, (_, index) => ({ number: index + 1, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)) })),
          );
          const byDefault = await listTicketsForStaff(asTenant(tx), { queue: 'all' });
          expect(byDefault.items).toHaveLength(25);
          expect(byDefault.nextCursor).not.toBeNull();
          const capped = await listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 1000 });
          expect(capped.items).toHaveLength(100);
          const rest = await listTicketsForStaff(asTenant(tx), { queue: 'all', limit: 1000, cursor: capped.nextCursor! });
          expect(rest.items).toHaveLength(1);
          expect(rest.nextCursor).toBeNull();
        });
      });

      it.each([0, -1, 1.5, Number.NaN])('a limit of %s is rejected', async (limit) => {
        await inTransaction(async (tx) => {
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_U });
          await expect(listTicketsForStaff(asTenant(tx), { queue: 'all', limit })).rejects.toThrow(RangeError);
        });
      });

      it.each([
        'garbage',
        '',
        Buffer.from('{}').toString('base64url'),
        Buffer.from('["x","y"]').toString('base64url'),
        Buffer.from(JSON.stringify(['2026-01-01 00:00:00+00', 'not-a-uuid'])).toString('base64url'),
        Buffer.from(JSON.stringify(["2026-01-01'; drop table x; --", randomUUID()])).toString('base64url'),
      ])('a cursor this module did not produce (%j) is rejected', async (cursor) => {
        await inTransaction(async (tx) => {
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_U });
          await expect(listTicketsForStaff(asTenant(tx), { queue: 'all', cursor })).rejects.toBeInstanceOf(InvalidTicketCursorError);
        });
      });
    });

    describe('subject search', () => {
      async function searchFixture(tx: Transaction) {
        const org = await freshOrganization(tx);
        const customer = await addMember(tx, org, 'customer');
        await insertTickets(tx, org, customer.membershipId, [
          { number: 1, subject: 'Refund request' },
          { number: 2, subject: '100% broken' },
          { number: 3, subject: 'under_score' },
          { number: 4, subject: 'back\\slash' },
          { number: 5, subject: 'Invoice 50' },
        ]);
      }
      const search = async (tx: Transaction, subject: string) =>
        (await listTicketsForStaff(asTenant(tx), { queue: 'all', subject })).items.map((ticket) => ticket.subject).sort();

      it('matches anywhere in the subject, ignoring case', async () => {
        await inTransaction(async (tx) => {
          await searchFixture(tx);
          expect(await search(tx, 'refund')).toEqual(['Refund request']);
          expect(await search(tx, 'QUEST')).toEqual(['Refund request']);
          expect(await search(tx, 'voice 5')).toEqual(['Invoice 50']);
          expect(await search(tx, 'nothing like this')).toEqual([]);
        });
      });

      it.each([
        ['%', ['100% broken']],
        ['100%', ['100% broken']],
        ['_', ['under_score']],
        ['r_s', ['under_score']],
        ['u_der', []],
        ['100_ broken', []],
        ['\\', ['back\\slash']],
        ['k\\s', ['back\\slash']],
      ])('treats %j literally, not as a wildcard', async (term, expected) => {
        await inTransaction(async (tx) => {
          await searchFixture(tx);
          expect(await search(tx, term)).toEqual(expected);
        });
      });

      it('a blank search term applies no filter', async () => {
        await inTransaction(async (tx) => {
          await searchFixture(tx);
          expect(await search(tx, '   ')).toHaveLength(5);
        });
      });

      it('search combines with a queue and a status filter', async () => {
        await inTransaction(async (tx) => {
          await searchFixture(tx);
          const refunds = await listTicketsForStaff(asTenant(tx), { queue: 'unassigned', status: 'open', subject: 'refund' });
          expect(refunds.items).toHaveLength(1);
          const none = await listTicketsForStaff(asTenant(tx), { queue: 'unassigned', status: 'resolved', subject: 'refund' });
          expect(none.items).toEqual([]);
        });
      });
    });
  });

  describe('changing a ticket (TKT-3, TKT-4, INV-5)', () => {
    async function setup(tx: Transaction) {
      const org = await freshOrganization(tx);
      const customer = await addMember(tx, org, 'customer');
      const admin = await addMember(tx, org, 'admin');
      const agent = await addMember(tx, org, 'agent');
      const { ticket } = await createTicket(asTenant(tx), {
        requesterMembershipId: customer.membershipId,
        subject: 'SECRET-SUBJECT',
        body: 'b',
        actor: userActor(customer.userId),
      });
      return { org, customer, admin, agent, ticket };
    }
    const reload = async (tx: Transaction, id: string) => (await getTicketForUpdate(asTenant(tx), id))!;

    it('assigning stores the assignee and the status and writes ticket.assigned and ticket.status_changed', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        const result = await saveTicketChange(
          asTenant(tx),
          f.ticket,
          { status: 'in_progress', assigneeId: f.agent.membershipId, escalated: false },
          { actor: userActor(f.admin.userId), ip: '203.0.113.1' },
        );
        expect(result).toMatchObject({ outcome: 'saved', ticket: { status: 'in_progress', assigneeId: f.agent.membershipId } });
        const events = await eventsFor(tx, f.ticket.id);
        expect(actions(events)).toEqual(['ticket.created', 'ticket.assigned', 'ticket.status_changed']);
        expect(events[1]).toMatchObject({
          actorType: 'user',
          actorUserId: f.admin.userId,
          before: { assigneeId: null },
          after: { assigneeId: f.agent.membershipId },
        });
        expect(events[2]).toMatchObject({ before: { status: 'open' }, after: { status: 'in_progress' } });
        expect(JSON.stringify(events)).not.toContain('SECRET');
      });
    });

    it('unassigning writes ticket.unassigned', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await saveTicketChange(asTenant(tx), f.ticket, { status: 'in_progress', assigneeId: f.agent.membershipId, escalated: false }, { actor: userActor(f.admin.userId) });
        const assigned = await reload(tx, f.ticket.id);
        const result = await saveTicketChange(asTenant(tx), assigned, { status: 'open', assigneeId: null, escalated: false }, { actor: userActor(f.agent.userId) });
        expect(result).toMatchObject({ outcome: 'saved', ticket: { status: 'open', assigneeId: null } });
        const events = await eventsFor(tx, f.ticket.id);
        expect(actions(events).slice(3)).toEqual(['ticket.unassigned', 'ticket.status_changed']);
        expect(events[3]).toMatchObject({ before: { assigneeId: f.agent.membershipId }, after: { assigneeId: null } });
      });
    });

    it('resolving sets resolved_at, and a reopening clears it', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        const keep = { assigneeId: f.agent.membershipId, escalated: false };
        await saveTicketChange(asTenant(tx), f.ticket, { status: 'in_progress', ...keep }, { actor: userActor(f.admin.userId) });
        const resolved = await saveTicketChange(asTenant(tx), await reload(tx, f.ticket.id), { status: 'resolved', ...keep }, { actor: userActor(f.agent.userId) });
        expect(resolved).toMatchObject({ outcome: 'saved', ticket: { status: 'resolved' } });
        expect(resolved.outcome === 'saved' && resolved.ticket.resolvedAt).toBeInstanceOf(Date);
        const reopened = await saveTicketChange(asTenant(tx), await reload(tx, f.ticket.id), { status: 'in_progress', ...keep }, { actor: userActor(f.customer.userId) });
        expect(reopened).toMatchObject({ outcome: 'saved', ticket: { status: 'in_progress', resolvedAt: null } });
        const events = await eventsFor(tx, f.ticket.id);
        expect(events.filter((event) => event.action === 'ticket.status_changed').map((event) => event.after)).toEqual([
          { status: 'in_progress' },
          { status: 'resolved' },
          { status: 'in_progress' },
        ]);
      });
    });

    it('resolving an escalated ticket clears the flag and writes ticket.escalation_cleared with the resolver as actor (INV-5)', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await saveTicketChange(asTenant(tx), f.ticket, { status: 'in_progress', assigneeId: f.agent.membershipId, escalated: false }, { actor: userActor(f.admin.userId) });
        // No code raises the flag before ESC-1, so the test sets it directly.
        await tx.update(tickets).set({ escalated: true }).where(eq(tickets.id, f.ticket.id));
        const result = await saveTicketChange(
          asTenant(tx),
          await reload(tx, f.ticket.id),
          { status: 'resolved', assigneeId: f.agent.membershipId, escalated: false },
          { actor: userActor(f.admin.userId) },
        );
        expect(result).toMatchObject({ outcome: 'saved', ticket: { status: 'resolved', escalated: false } });
        const cleared = (await eventsFor(tx, f.ticket.id)).filter((event) => event.action === 'ticket.escalation_cleared');
        expect(cleared).toMatchObject([
          { actorType: 'user', actorUserId: f.admin.userId, before: { escalated: true }, after: { escalated: false } },
        ]);
      });
    });

    it('first_response_at is set once, by the first change that asks for it', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        const keep = { assigneeId: f.agent.membershipId, escalated: false };
        await saveTicketChange(asTenant(tx), f.ticket, { status: 'in_progress', ...keep }, { actor: userActor(f.admin.userId) });
        expect((await reload(tx, f.ticket.id)).firstResponseAt).toBeNull();
        await saveTicketChange(asTenant(tx), await reload(tx, f.ticket.id), { status: 'pending_customer', ...keep, recordFirstResponse: true }, { actor: userActor(f.agent.userId) });
        const first = (await reload(tx, f.ticket.id)).firstResponseAt;
        expect(first).toBeInstanceOf(Date);
        await saveTicketChange(asTenant(tx), await reload(tx, f.ticket.id), { status: 'in_progress', ...keep, recordFirstResponse: true }, { actor: userActor(f.customer.userId) });
        await saveTicketChange(asTenant(tx), await reload(tx, f.ticket.id), { status: 'pending_customer', ...keep, recordFirstResponse: true }, { actor: userActor(f.agent.userId) });
        expect((await reload(tx, f.ticket.id)).firstResponseAt?.getTime()).toBe(first?.getTime());
      });
    });

    it('a change that alters nothing writes nothing', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        const result = await saveTicketChange(asTenant(tx), f.ticket, { status: 'open', assigneeId: null, escalated: false }, { actor: userActor(f.admin.userId) });
        expect(result).toEqual({ outcome: 'saved', ticket: f.ticket });
        expect(actions(await eventsFor(tx, f.ticket.id))).toEqual(['ticket.created']);
      });
    });

    it('a stale snapshot is a conflict and writes nothing', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        const change = { status: 'in_progress' as const, assigneeId: f.agent.membershipId, escalated: false };
        await saveTicketChange(asTenant(tx), f.ticket, change, { actor: userActor(f.admin.userId) });
        const before = (await eventsFor(tx, f.ticket.id)).length;
        const stale = await saveTicketChange(asTenant(tx), f.ticket, { status: 'in_progress', assigneeId: f.admin.membershipId, escalated: false }, { actor: userActor(f.admin.userId) });
        expect(stale).toEqual({ outcome: 'conflict' });
        expect((await eventsFor(tx, f.ticket.id)).length).toBe(before);
        expect((await reload(tx, f.ticket.id)).assigneeId).toBe(f.agent.membershipId);
      });
    });

    it('raising the escalation flag is not supported yet', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await expect(
          saveTicketChange(asTenant(tx), f.ticket, { status: 'open', assigneeId: null, escalated: true }, { actor: userActor(f.admin.userId) }),
        ).rejects.toThrow(/escalation/);
      });
    });

    it('a state the database finds inconsistent is rejected (23514)', async () => {
      const state = await attempt(database, async (tx) => {
        const f = await setup(tx);
        await saveTicketChange(asTenant(tx), f.ticket, { status: 'in_progress', assigneeId: null, escalated: false }, { actor: userActor(f.admin.userId) });
      });
      expect(state).toBe('23514');
    });

    it("an assignee from another organization is rejected by the composite foreign key (23503)", async () => {
      const state = await attempt(database, async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
        const { ticket } = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 's', body: 'b', actor: userActor(USER_X) });
        await saveTicketChange(asTenant(tx), ticket, { status: 'in_progress', assigneeId: MEMBERSHIP_VB, escalated: false }, { actor: userActor(USER_U) });
      });
      expect(state).toBe('23503');
    });
  });

  describe('INV-3: unassign on deactivation', () => {
    async function setup(tx: Transaction) {
      const org = await freshOrganization(tx);
      const customer = await addMember(tx, org, 'customer');
      const departing = await addMember(tx, org, 'agent');
      const staying = await addMember(tx, org, 'agent');
      const make = async (subject: string) =>
        (
          await createTicket(asTenant(tx), {
            requesterMembershipId: customer.membershipId,
            subject,
            body: 'b',
            actor: userActor(customer.userId),
          })
        ).ticket;
      const assign = (id: string, assigneeId: string, status: 'in_progress' | 'pending_customer' | 'resolved') =>
        tx
          .update(tickets)
          .set({ assigneeId, status, ...(status === 'resolved' ? { resolvedAt: sql`clock_timestamp()` } : {}) })
          .where(eq(tickets.id, id));
      const progress = await make('SECRET-A in progress');
      await assign(progress.id, departing.membershipId, 'in_progress');
      const pending = await make('SECRET-B pending');
      await assign(pending.id, departing.membershipId, 'pending_customer');
      const resolved = await make('SECRET-C resolved');
      await assign(resolved.id, departing.membershipId, 'resolved');
      const others = await make('SECRET-D other member');
      await assign(others.id, staying.membershipId, 'in_progress');
      const unassigned = await make('SECRET-E unassigned');
      const deactivate = (membershipId: string) =>
        tx.update(memberships).set({ status: 'deactivated' }).where(eq(memberships.id, membershipId));
      return { org, customer, departing, staying, progress, pending, resolved, others, unassigned, deactivate };
    }
    const row = async (tx: Transaction, id: string) =>
      (await tx.select().from(tickets).where(eq(tickets.id, id)))[0]!;

    it("unassigns a deactivated member's tickets: open work reopens (L8), a resolved ticket stays resolved", async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await f.deactivate(f.departing.membershipId);
        const result = await unassignTicketsOfDeactivatedMember(asTenant(tx), f.departing.membershipId, { actor: { type: 'system' } });
        expect(result).toEqual({ outcome: 'unassigned', ticketIds: [f.progress.id, f.pending.id, f.resolved.id] });
        expect(await row(tx, f.progress.id)).toMatchObject({ status: 'open', assigneeId: null });
        expect(await row(tx, f.pending.id)).toMatchObject({ status: 'open', assigneeId: null });
        const resolved = await row(tx, f.resolved.id);
        expect(resolved).toMatchObject({ status: 'resolved', assigneeId: null });
        expect(resolved.resolvedAt).toBeInstanceOf(Date);
      });
    });

    it('leaves other members and unassigned tickets alone', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await f.deactivate(f.departing.membershipId);
        await unassignTicketsOfDeactivatedMember(asTenant(tx), f.departing.membershipId, { actor: { type: 'system' } });
        expect(await row(tx, f.others.id)).toMatchObject({ status: 'in_progress', assigneeId: f.staying.membershipId });
        expect(await row(tx, f.unassigned.id)).toMatchObject({ status: 'open', assigneeId: null });
        expect(actions(await eventsFor(tx, f.others.id))).toEqual(['ticket.created']);
      });
    });

    it('writes ticket.unassigned for each ticket and ticket.status_changed where the status changed, as the actor given', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await f.deactivate(f.departing.membershipId);
        await unassignTicketsOfDeactivatedMember(asTenant(tx), f.departing.membershipId, { actor: { type: 'system' } });
        const reason = 'assignee_deactivated';
        expect((await eventsFor(tx, f.progress.id)).slice(1)).toEqual([
          { action: 'ticket.unassigned', actorType: 'system', actorUserId: null, before: { assigneeId: f.departing.membershipId, status: 'in_progress' }, after: { assigneeId: null, status: 'open', reason } },
          { action: 'ticket.status_changed', actorType: 'system', actorUserId: null, before: { status: 'in_progress' }, after: { status: 'open', reason } },
        ]);
        expect((await eventsFor(tx, f.resolved.id)).slice(1)).toEqual([
          { action: 'ticket.unassigned', actorType: 'system', actorUserId: null, before: { assigneeId: f.departing.membershipId, status: 'resolved' }, after: { assigneeId: null, status: 'resolved', reason } },
        ]);
        const all = [f.progress, f.pending, f.resolved].map((ticket) => ticket.id);
        const written = await tx.select().from(auditEvents).where(inArray(auditEvents.targetId, all));
        expect(JSON.stringify(written)).not.toContain('SECRET');
      });
    });

    it('records a user as the actor when one is given', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await f.deactivate(f.departing.membershipId);
        await unassignTicketsOfDeactivatedMember(asTenant(tx), f.departing.membershipId, { actor: userActor(f.staying.userId), ip: '203.0.113.5' });
        expect((await eventsFor(tx, f.progress.id))[1]).toMatchObject({ actorType: 'user', actorUserId: f.staying.userId });
      });
    });

    it('running it again finds nothing to do', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        await f.deactivate(f.departing.membershipId);
        await unassignTicketsOfDeactivatedMember(asTenant(tx), f.departing.membershipId, { actor: { type: 'system' } });
        const again = await unassignTicketsOfDeactivatedMember(asTenant(tx), f.departing.membershipId, { actor: { type: 'system' } });
        expect(again).toEqual({ outcome: 'unassigned', ticketIds: [] });
        expect((await eventsFor(tx, f.progress.id)).length).toBe(3);
      });
    });

    it('refuses a membership that is still active, and changes nothing', async () => {
      await inTransaction(async (tx) => {
        const f = await setup(tx);
        const result = await unassignTicketsOfDeactivatedMember(asTenant(tx), f.departing.membershipId, { actor: { type: 'system' } });
        expect(result).toEqual({ outcome: 'not_deactivated' });
        expect(await row(tx, f.progress.id)).toMatchObject({ status: 'in_progress', assigneeId: f.departing.membershipId });
        expect(actions(await eventsFor(tx, f.progress.id))).toEqual(['ticket.created']);
      });
    });

    it('an unknown membership, a malformed id and a membership of another organization are not found', async () => {
      await inTransaction(async (tx) => {
        const a = await setup(tx);
        const b = await setup(tx);
        // The context is on b's organization; deactivate b's member there, then ask from a's context.
        await b.deactivate(b.departing.membershipId);
        await setTestContext(tx, { organizationId: a.org });
        const system = { actor: { type: 'system' as const } };
        expect(await unassignTicketsOfDeactivatedMember(asTenant(tx), randomUUID(), system)).toEqual({ outcome: 'membership_not_found' });
        expect(await unassignTicketsOfDeactivatedMember(asTenant(tx), 'not-a-uuid', system)).toEqual({ outcome: 'membership_not_found' });
        expect(await unassignTicketsOfDeactivatedMember(asTenant(tx), b.departing.membershipId, system)).toEqual({ outcome: 'membership_not_found' });
        await setTestContext(tx, { organizationId: b.org });
        expect(await row(tx, b.progress.id)).toMatchObject({ status: 'in_progress', assigneeId: b.departing.membershipId });
      });
    });

    it('works on the deactivated fixture member W in organization A', async () => {
      await inTransaction(async (tx) => {
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_U });
        const { ticket } = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 's', body: 'b', actor: userActor(USER_X) });
        await tx.update(tickets).set({ status: 'in_progress', assigneeId: MEMBERSHIP_WA }).where(eq(tickets.id, ticket.id));
        const result = await unassignTicketsOfDeactivatedMember(asTenant(tx), MEMBERSHIP_WA, { actor: userActor(USER_U) });
        expect(result).toMatchObject({ outcome: 'unassigned' });
        expect(result.outcome === 'unassigned' && result.ticketIds).toContain(ticket.id);
        expect(await row(tx, ticket.id)).toMatchObject({ status: 'open', assigneeId: null });
      });
    });
  });

  describe('isolation of the ticket tables (TEN-2, TEN-4, TEN-7, TEN-8)', () => {
    async function twoTickets(tx: Transaction) {
      await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
      const a = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XA, subject: 'a', body: 'b', actor: userActor(USER_X) });
      await setTestContext(tx, { organizationId: ORG_B, userId: USER_X });
      const b = await createTicket(asTenant(tx), { requesterMembershipId: MEMBERSHIP_XB, subject: 'b', body: 'b', actor: userActor(USER_X) });
      return { a: a.ticket, b: b.ticket };
    }

    it('R1: with an organization context, tickets, messages and counters of the other organization are invisible', async () => {
      await inTransaction(async (tx) => {
        const { a, b } = await twoTickets(tx);
        for (const [context, mine, theirs] of [
          [ORG_A, a, b],
          [ORG_B, b, a],
        ] as const) {
          await setTestContext(tx, { organizationId: context, userId: USER_X });
          // No organization filter in these queries: only RLS limits them.
          const ticketRows = await tx.select({ id: tickets.id }).from(tickets).where(inArray(tickets.id, [a.id, b.id]));
          expect(ticketRows).toEqual([{ id: mine.id }]);
          const messageRows = await tx.select({ ticketId: ticketMessages.ticketId }).from(ticketMessages).where(inArray(ticketMessages.ticketId, [a.id, b.id]));
          expect(messageRows).toEqual([{ ticketId: mine.id }]);
          const counterRows = await tx.select({ organizationId: ticketCounters.organizationId }).from(ticketCounters).where(inArray(ticketCounters.organizationId, [ORG_A, ORG_B]));
          expect(counterRows).toEqual([{ organizationId: context }]);
          expect(theirs.organizationId).not.toBe(context);
        }
      });
    });

    it('R2: with no organization context the tables show nothing', async () => {
      await inTransaction(async (tx) => {
        await twoTickets(tx);
        await setTestContext(tx, {});
        expect(await tx.select({ id: tickets.id }).from(tickets)).toEqual([]);
        expect(await tx.select({ id: ticketMessages.id }).from(ticketMessages)).toEqual([]);
        expect(await tx.select({ id: ticketCounters.organizationId }).from(ticketCounters)).toEqual([]);
        await setTestContext(tx, { userId: USER_X });
        expect(await tx.select({ id: tickets.id }).from(tickets)).toEqual([]);
      });
    });

    it('R3: a row for another organization can neither be inserted nor moved there (42501)', async () => {
      expect(
        await attempt(database, async (tx) => {
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
          await tx.insert(tickets).values({ organizationId: ORG_B, number: 1, subject: 's', requesterId: MEMBERSHIP_XB });
        }),
      ).toBe('42501');
      expect(
        await attempt(database, async (tx) => {
          const { a } = await twoTickets(tx);
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
          await tx.update(tickets).set({ organizationId: ORG_B }).where(eq(tickets.id, a.id));
        }),
      ).toBe('42501');
      expect(
        await attempt(database, async (tx) => {
          const { b } = await twoTickets(tx);
          await setTestContext(tx, { organizationId: ORG_A, userId: USER_X });
          await tx.insert(ticketMessages).values({ organizationId: ORG_B, ticketId: b.id, authorId: MEMBERSHIP_XB, visibility: 'public', body: 'b' });
        }),
      ).toBe('42501');
    });

    it("R3b: an update in one organization's context does not touch the other organization's ticket", async () => {
      await inTransaction(async (tx) => {
        const { b } = await twoTickets(tx);
        await setTestContext(tx, { organizationId: ORG_A, userId: USER_U });
        const touched = await tx.update(tickets).set({ escalated: true }).where(eq(tickets.id, b.id)).returning({ id: tickets.id });
        expect(touched).toEqual([]);
        await setTestContext(tx, { organizationId: ORG_B, userId: USER_V });
        expect((await tx.select().from(tickets).where(and(eq(tickets.id, b.id))))[0]?.escalated).toBe(false);
      });
    });

    it('R4: an agent of B cannot open organization A (no active membership)', async () => {
      const work = async () => 'ran';
      const failure = await withOrganizationContext(database, { organizationId: ORG_A, userId: USER_V }, work).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(TenantContextError);
      expect(failure).toMatchObject({ reason: 'no_active_membership' });
    });

    it('R6: Y, a deactivated customer in B, cannot open organization B', async () => {
      await expect(
        withOrganizationContext(database, { organizationId: ORG_B, userId: USER_Y }, async () => 'ran'),
      ).rejects.toMatchObject({ reason: 'no_active_membership' });
    });

    it('R8: the active membership of a user opens the context, so the tickets are readable there', async () => {
      const seen = await withOrganizationContext(database, { organizationId: ORG_A, userId: USER_U }, async (tx) =>
        (await listTicketsForStaff(tx, { queue: 'all', limit: 1 })).items.every((ticket) => ticket.organizationId === ORG_A),
      );
      expect(seen).toBe(true);
    });
  });
});
