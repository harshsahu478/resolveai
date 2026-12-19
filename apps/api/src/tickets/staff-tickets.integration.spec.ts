// The staff ticket read routes through HTTP (M3-4; PRD §3.3 "View all org tickets and threads,
// including internal notes", TKT-2, TKT-5, TEN-7, TEN-11 read cells, CUS-3; ARCHITECTURE §7.3).
// The InMemoryAuthProvider stands in for Supabase Auth; sessions, cookies, the guards, the domain
// check, the repositories and the database are the production code.
//
// resolveai_app has no DELETE and customers' tickets are committed, so the tests leave rows
// behind. They never write into the shared fixture organizations: every organization is created
// through the API, customers register through the API, and the Manager and Agent memberships (no
// invitation endpoint yet, TEN-10) come from `addMemberForTest`, which refuses the fixture
// organizations. Fixture users V (an agent in B) and W (a deactivated agent in A) are only used to
// be turned away (404, before anything is read). Reads write nothing, which a test checks.
//
// Internal notes, staff replies, assignments and escalation have no endpoint yet (M3-5), so those
// are set up through the repositories as the organization's admin.
//
// DATABASE_URL (as resolveai_app) comes from the environment or apps/api/.env. Locally the suite
// skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  addTicketMessage,
  createDatabase,
  type Database,
  findActiveMembershipBySlug,
  getTicketForUpdate,
  saveTicketChange,
  type TenantTransaction,
  withOrganizationContext,
  withUserContext,
} from '@resolveai/database';
import { addMemberForTest, ensureTenancyFixtures, ORG_A_SLUG, ORG_B_SLUG, USER_X_AUTH_ID } from '@resolveai/database/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from '../app-setup.js';
import { AppModule } from '../app.module.js';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth-config.js';
import { AUTH_PROVIDER } from '../auth/auth-provider.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '../auth/session-cookies.js';
import { InMemoryAuthProvider } from '../auth/testing/in-memory-auth-provider.js';
import { loadEnvFileIfPresent } from '../config.js';
import { DATABASE } from '../database/database.constants.js';

loadEnvFileIfPresent(resolve(import.meta.dirname, '../../.env'));
const databaseUrl = process.env.DATABASE_URL;
const inCi = process.env.CI === 'true';

const WEB_ORIGIN = 'http://localhost:5173';
const authConfig: AuthConfig = { webOrigin: WEB_ORIGIN, csrfSecret: Buffer.from('4d'.repeat(32), 'hex') };
const PASSWORD = 'correct horse battery staple';
const USER_V_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d2'; // fixture V: an agent in B
const USER_W_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d3'; // fixture W: a deactivated agent in A

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND = { statusCode: 404, message: 'Not Found' };
const MARKER = 'INTERNAL-NOTE-MARKER-4b8e1d'; // written into internal notes
const BODY_WORD = 'BODYONLYWORD93'; // written into ticket bodies, never into subjects
const SUMMARY_KEYS = [
  'assignee',
  'assignment',
  'category',
  'createdAt',
  'escalated',
  'id',
  'reference',
  'requester',
  'status',
  'subject',
  'updatedAt',
];
const DETAIL_TICKET_KEYS = [...SUMMARY_KEYS, 'firstResponseAt', 'resolvedAt'].sort();
const MESSAGE_KEYS = ['author', 'body', 'createdAt', 'id', 'isYou', 'visibility'];

interface Session {
  readonly userId: string;
  readonly cookie: string;
  readonly csrfToken: string;
}
interface Member extends Session {
  readonly membershipId: string;
}
interface StaffTicketView {
  id: string;
  reference: string;
  subject: string;
  category: string | null;
  status: string;
  escalated: boolean;
  assignment: string;
  createdAt: string;
  updatedAt: string;
}
interface MessageView {
  id: string;
  body: string;
  visibility: string;
  author: string;
  isYou: boolean;
  createdAt: string;
}

describe.skipIf(!databaseUrl && !inCi)('staff ticket reads API (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  const provider = new InMemoryAuthProvider();

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 6 });
    await ensureTenancyFixtures(database);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AUTH_PROVIDER)
      .useValue(provider)
      .overrideProvider(AUTH_CONFIG)
      .useValue(authConfig)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>({ logger: false });
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    else await database?.close();
  });

  const http = () => request(app!.getHttpServer());

  // --- Setup helpers ------------------------------------------------------------------------

  async function signIn(email: string, authUserId?: string): Promise<Session> {
    provider.seedVerifiedAccount(email, PASSWORD, authUserId);
    const response = await http()
      .post('/api/v1/auth/sign-in')
      .set('Origin', WEB_ORIGIN)
      .send({ email, password: PASSWORD })
      .expect(200);
    const cookies = (response.headers['set-cookie'] as unknown as string[]).map((line) => line.split(';')[0]);
    const cookie = cookies.filter((pair) => pair.startsWith(ACCESS_COOKIE) || pair.startsWith(REFRESH_COOKIE)).join('; ');
    return { userId: response.body.user.id, cookie, csrfToken: response.body.csrfToken };
  }

  const freshUser = () => signIn(`m3-4-${randomUUID()}@example.test`);

  function get(path: string, session: Session | null) {
    const req = http().get(path);
    if (session) req.set('Cookie', session.cookie);
    return req;
  }
  function post(path: string, session: Session, body?: object) {
    const req = http().post(path).set('Origin', WEB_ORIGIN).set('Cookie', session.cookie).set('X-CSRF-Token', session.csrfToken);
    return body === undefined ? req : req.send(body);
  }

  const staffPath = (slug: string) => `/api/v1/app/${slug}/tickets`;
  const portalPath = (slug: string) => `/api/v1/portal/${slug}/tickets`;

  interface Org {
    readonly id: string;
    readonly slug: string;
    readonly admin: Member;
  }

  async function createOrg(): Promise<Org> {
    const admin = await freshUser();
    const slug = `m3-4-${randomUUID().slice(0, 8)}`;
    const response = await post('/api/v1/organizations', admin, { name: 'Staff reads test', slug }).expect(201);
    const org = { id: response.body.organization.id as string, slug };
    const found = await withUserContext(database!, { userId: admin.userId }, (tx) => findActiveMembershipBySlug(tx, slug));
    return { ...org, admin: { ...admin, membershipId: found!.membership.id } };
  }

  /** A fresh user with an active membership of `role`, added directly (no invitation endpoint yet). */
  async function addStaff(org: Org, role: 'manager' | 'agent'): Promise<Member> {
    const session = await freshUser();
    const membershipId = await addMemberForTest(database!, { organizationId: org.id, userId: session.userId, role });
    return { ...session, membershipId };
  }

  async function addCustomer(org: Org, session?: Session): Promise<Member> {
    const signedIn = session ?? (await freshUser());
    await post(`/api/v1/portal/${org.slug}/registration`, signedIn).expect(201);
    const found = await withUserContext(database!, { userId: signedIn.userId }, (tx) => findActiveMembershipBySlug(tx, org.slug));
    return { ...signedIn, membershipId: found!.membership.id };
  }

  async function newTicket(org: Org, customer: Session, subject: string, body = `Please help. ${BODY_WORD}`): Promise<StaffTicketView> {
    const response = await post(portalPath(org.slug), customer, { subject, body }).expect(201);
    return response.body.ticket as StaffTicketView;
  }

  const asAdmin = <T>(org: Org, work: (tx: TenantTransaction, adminMembershipId: string) => Promise<T>) =>
    withOrganizationContext(database!, { organizationId: org.id, userId: org.admin.userId }, (tx, membership) =>
      work(tx, membership.id),
    );
  const adminActor = (org: Org) => ({ type: 'user' as const, userId: org.admin.userId });

  async function staffMessage(org: Org, ticketId: string, authorMembershipId: string, visibility: 'public' | 'internal', body: string) {
    await asAdmin(org, async (tx) => {
      await addTicketMessage(tx, { ticketId, authorMembershipId, visibility, body, actor: adminActor(org) });
    });
  }

  async function setState(
    org: Org,
    ticketId: string,
    status: 'open' | 'in_progress' | 'pending_customer' | 'resolved',
    assigneeId: string | null,
  ): Promise<void> {
    await asAdmin(org, async (tx) => {
      const ticket = (await getTicketForUpdate(tx, ticketId))!;
      const result = await saveTicketChange(tx, ticket, { status, assigneeId, escalated: false }, { actor: adminActor(org) });
      expect(result.outcome).toBe('saved');
    });
  }

  /** No endpoint raises the flag yet (ESC-1 is M5), so a test sets the column, as the M3-2 tests do. */
  async function escalate(org: Org, ticketId: string): Promise<void> {
    expect(ticketId).toMatch(UUID); // interpolated below: only a UUID may get this far
    await asAdmin(org, async (tx) => {
      await tx.execute(`update resolveai.tickets set escalated = true where id = '${ticketId}'`);
    });
  }

  async function auditCount(org: Org): Promise<number> {
    return asAdmin(org, async (tx) => {
      const result = await tx.execute('select count(*)::int as n from resolveai.audit_events');
      return (result.rows[0] as { n: number }).n;
    });
  }

  const subjects = (body: { items: StaffTicketView[] }) => body.items.map((item) => item.subject);

  async function listSubjects(org: Org, who: Session, query: Record<string, string>): Promise<string[]> {
    const response = await get(staffPath(org.slug), who).query(query).expect(200);
    return subjects(response.body);
  }

  // --- A fixed set of tickets, read by every role ---------------------------------------------

  describe('queues and detail in one organization with a fixed set of tickets', () => {
    let org: Org;
    let manager: Member;
    let agent1: Member;
    let agent2: Member;
    let owner: Member; // the customer who opened every ticket
    let other: Member; // a customer with no tickets
    const ticket: Record<string, StaffTicketView> = {};

    // In creation order, so newest first is the reverse. See the expectations below.
    const SUBJECTS = {
      t1: 'Alpha login',
      t2: 'Bravo billing',
      t3: 'Charlie 100% sure',
      t4: 'Delta printer',
      t5: 'Echo a_c',
      t6: 'Foxtrot resolved',
      t7: 'Golf abc',
      t8: 'Hotel 100 percent',
      t9: 'India back\\slash',
    } as const;

    beforeAll(async () => {
      org = await createOrg();
      manager = await addStaff(org, 'manager');
      agent1 = await addStaff(org, 'agent');
      agent2 = await addStaff(org, 'agent');
      owner = await addCustomer(org);
      other = await addCustomer(org);
      for (const [key, subject] of Object.entries(SUBJECTS)) ticket[key] = await newTicket(org, owner, subject);

      await setState(org, ticket.t2!.id, 'in_progress', agent1.membershipId);
      await setState(org, ticket.t3!.id, 'in_progress', agent2.membershipId);
      await escalate(org, ticket.t3!.id);
      await escalate(org, ticket.t4!.id);
      await setState(org, ticket.t5!.id, 'pending_customer', agent1.membershipId);
      await setState(org, ticket.t6!.id, 'resolved', null);

      // A thread on t3: an internal note, a public staff reply, and a customer reply.
      await staffMessage(org, ticket.t3!.id, org.admin.membershipId, 'internal', `${MARKER} first note`);
      await staffMessage(org, ticket.t3!.id, agent2.membershipId, 'public', 'We are looking into it.');
      await staffMessage(org, ticket.t3!.id, agent1.membershipId, 'internal', `${MARKER} second note`);
      await post(`${portalPath(org.slug)}/${ticket.t3!.id}/messages`, owner, { body: 'Thank you.' }).expect(201);
    });

    // Newest first.
    const ALL = ['t9', 't8', 't7', 't6', 't5', 't4', 't3', 't2', 't1'].map((key) => SUBJECTS[key as keyof typeof SUBJECTS]);
    const UNASSIGNED = ['t9', 't8', 't7', 't6', 't4', 't1'].map((key) => SUBJECTS[key as keyof typeof SUBJECTS]);

    describe('queue definitions (TKT-5)', () => {
      it('All: every ticket of the organization', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all' })).toEqual(ALL);
      });

      it('Unassigned: exactly the tickets with no assignee, resolved ones included', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'unassigned' })).toEqual(UNASSIGNED);
      });

      it('Escalated: exactly the tickets with escalated = true', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'escalated' })).toEqual([SUBJECTS.t4, SUBJECTS.t3]);
      });

      it("Mine: the caller's assigned tickets, so each caller sees a different queue", async () => {
        expect(await listSubjects(org, agent1, { queue: 'mine' })).toEqual([SUBJECTS.t5, SUBJECTS.t2]);
        expect(await listSubjects(org, agent2, { queue: 'mine' })).toEqual([SUBJECTS.t3]);
        expect(await listSubjects(org, org.admin, { queue: 'mine' })).toEqual([]);
        expect(await listSubjects(org, manager, { queue: 'mine' })).toEqual([]);
      });

      it('shows each ticket as `unassigned`, `you` or `other` depending on who asks', async () => {
        const forAgent1 = (await get(staffPath(org.slug), agent1).query({ queue: 'all' }).expect(200)).body.items as StaffTicketView[];
        const forAgent2 = (await get(staffPath(org.slug), agent2).query({ queue: 'all' }).expect(200)).body.items as StaffTicketView[];
        const assignment = (items: StaffTicketView[], subject: string) => items.find((item) => item.subject === subject)?.assignment;
        expect(assignment(forAgent1, SUBJECTS.t2)).toBe('you');
        expect(assignment(forAgent2, SUBJECTS.t2)).toBe('other');
        expect(assignment(forAgent1, SUBJECTS.t3)).toBe('other');
        expect(assignment(forAgent2, SUBJECTS.t3)).toBe('you');
        expect(assignment(forAgent1, SUBJECTS.t1)).toBe('unassigned');
      });

      it('the status filter narrows every queue without changing what the queue means', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all', status: 'open' })).toEqual(
          [SUBJECTS.t9, SUBJECTS.t8, SUBJECTS.t7, SUBJECTS.t4, SUBJECTS.t1],
        );
        expect(await listSubjects(org, org.admin, { queue: 'all', status: 'in_progress' })).toEqual([SUBJECTS.t3, SUBJECTS.t2]);
        expect(await listSubjects(org, org.admin, { queue: 'all', status: 'pending_customer' })).toEqual([SUBJECTS.t5]);
        expect(await listSubjects(org, org.admin, { queue: 'all', status: 'resolved' })).toEqual([SUBJECTS.t6]);
        expect(await listSubjects(org, org.admin, { queue: 'unassigned', status: 'open' })).toEqual(
          [SUBJECTS.t9, SUBJECTS.t8, SUBJECTS.t7, SUBJECTS.t4, SUBJECTS.t1],
        );
        expect(await listSubjects(org, org.admin, { queue: 'unassigned', status: 'resolved' })).toEqual([SUBJECTS.t6]);
        expect(await listSubjects(org, org.admin, { queue: 'escalated', status: 'in_progress' })).toEqual([SUBJECTS.t3]);
        expect(await listSubjects(org, org.admin, { queue: 'escalated', status: 'open' })).toEqual([SUBJECTS.t4]);
        expect(await listSubjects(org, agent1, { queue: 'mine', status: 'pending_customer' })).toEqual([SUBJECTS.t5]);
        expect(await listSubjects(org, agent1, { queue: 'mine', status: 'open' })).toEqual([]);
      });
    });

    describe('subject search (TKT-5)', () => {
      it('is case-insensitive and matches anywhere in the subject', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all', q: 'ALPHA' })).toEqual([SUBJECTS.t1]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: 'lph' })).toEqual([SUBJECTS.t1]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: 'print' })).toEqual([SUBJECTS.t4]);
      });

      it('searches the subject only, never the message body', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all', q: BODY_WORD })).toEqual([]);
      });

      it('matches % literally: 100% finds "100% sure" and not "100 percent"', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '100%' })).toEqual([SUBJECTS.t3]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '%' })).toEqual([SUBJECTS.t3]);
      });

      it('matches _ literally: a_c finds "a_c" and not "abc"', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all', q: 'a_c' })).toEqual([SUBJECTS.t5]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '_' })).toEqual([SUBJECTS.t5]);
      });

      it('matches a backslash literally, and an escape sequence is no wildcard', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '\\' })).toEqual([SUBJECTS.t9]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: 'back\\slash' })).toEqual([SUBJECTS.t9]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '\\%' })).toEqual([]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '\\_' })).toEqual([]);
      });

      it('treats SQL punctuation as plain text and returns nothing, not an error', async () => {
        for (const q of ["' OR 1=1 --", "x'; drop table resolveai.tickets; --", '%\' or \'%']) {
          expect(await listSubjects(org, org.admin, { queue: 'all', q })).toEqual([]);
        }
        expect(await listSubjects(org, org.admin, { queue: 'all' })).toEqual(ALL); // nothing was harmed
      });

      it('trims the term, and a blank term means no search', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '  alpha  ' })).toEqual([SUBJECTS.t1]);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '   ' })).toEqual(ALL);
        expect(await listSubjects(org, org.admin, { queue: 'all', q: '' })).toEqual(ALL);
      });

      it('combines with a queue, a status and paging', async () => {
        expect(await listSubjects(org, org.admin, { queue: 'unassigned', q: 'o', status: 'open' })).toEqual(
          [SUBJECTS.t8, SUBJECTS.t7, SUBJECTS.t1], // the unassigned open tickets whose subject contains an "o"
        );
        const first = await get(staffPath(org.slug), org.admin).query({ queue: 'all', q: 'o', limit: '2' }).expect(200);
        const second = await get(staffPath(org.slug), org.admin)
          .query({ queue: 'all', q: 'o', limit: '2', cursor: first.body.nextCursor })
          .expect(200);
        const everything = await listSubjects(org, org.admin, { queue: 'all', q: 'o', limit: '100' });
        expect([...subjects(first.body), ...subjects(second.body)]).toEqual(everything.slice(0, 4));
      });
    });

    describe('paging (default 25, at most 100, keyset cursor)', () => {
      it('pages without repeating or skipping, and the last page has no cursor', async () => {
        const seen: string[] = [];
        const sizes: number[] = [];
        let cursor: string | null = null;
        for (let page = 0; page < 6; page += 1) {
          const query: Record<string, string> = { queue: 'all', limit: '4' };
          if (cursor) query.cursor = cursor;
          const response = await get(staffPath(org.slug), org.admin).query(query).expect(200);
          sizes.push(response.body.items.length);
          seen.push(...subjects(response.body));
          cursor = response.body.nextCursor;
          if (cursor === null) break;
        }
        expect(sizes).toEqual([4, 4, 1]);
        expect(seen).toEqual(ALL);
      });

      it('pages inside a queue and a status filter', async () => {
        const first = await get(staffPath(org.slug), org.admin).query({ queue: 'unassigned', status: 'open', limit: '2' }).expect(200);
        expect(subjects(first.body)).toEqual([SUBJECTS.t9, SUBJECTS.t8]);
        const second = await get(staffPath(org.slug), org.admin)
          .query({ queue: 'unassigned', status: 'open', limit: '2', cursor: first.body.nextCursor })
          .expect(200);
        expect(subjects(second.body)).toEqual([SUBJECTS.t7, SUBJECTS.t4]);
        const third = await get(staffPath(org.slug), org.admin)
          .query({ queue: 'unassigned', status: 'open', limit: '2', cursor: second.body.nextCursor })
          .expect(200);
        expect(subjects(third.body)).toEqual([SUBJECTS.t1]);
        expect(third.body.nextCursor).toBeNull();
      });

      it('accepts the largest page size, and the default page holds everything here', async () => {
        const response = await get(staffPath(org.slug), org.admin).query({ queue: 'all', limit: '100' }).expect(200);
        expect(response.body.items).toHaveLength(9);
        expect(response.body.nextCursor).toBeNull();
      });

      it('a cursor from another organization only positions the list: it shows nothing of that organization', async () => {
        const first = await get(staffPath(org.slug), org.admin).query({ queue: 'all', limit: '2' }).expect(200);
        const elsewhere = await createOrg();
        const customer = await addCustomer(elsewhere);
        await newTicket(elsewhere, customer, 'Only here');
        const response = await get(staffPath(elsewhere.slug), elsewhere.admin)
          .query({ queue: 'all', cursor: first.body.nextCursor })
          .expect(200);
        for (const subject of subjects(response.body)) expect(Object.values(SUBJECTS)).not.toContain(subject);
      });
    });

    describe('what a list item and the detail contain', () => {
      it('a list item has exactly the staff fields, with the reference, and no IDs of people', async () => {
        const response = await get(staffPath(org.slug), org.admin).query({ queue: 'all' }).expect(200);
        expect(Object.keys(response.body).sort()).toEqual(['items', 'nextCursor']);
        for (const item of response.body.items) expect(Object.keys(item).sort()).toEqual(SUMMARY_KEYS);
        const t1 = response.body.items.find((item: StaffTicketView) => item.subject === SUBJECTS.t1);
        expect(t1).toMatchObject({ reference: 'RAI-1', status: 'open', escalated: false, assignment: 'unassigned', category: null });
        const t3 = response.body.items.find((item: StaffTicketView) => item.subject === SUBJECTS.t3);
        expect(t3).toMatchObject({ reference: 'RAI-3', status: 'in_progress', escalated: true });
        const text = response.text;
        for (const id of [org.id, org.admin.membershipId, manager.membershipId, agent1.membershipId, agent2.membershipId, owner.membershipId, owner.userId]) {
          expect(text).not.toContain(id);
        }
        expect(text).not.toContain(BODY_WORD); // a list carries no message bodies
        expect(text).not.toContain(MARKER);
      });

      it('the detail has exactly the staff fields, and no IDs of people', async () => {
        const response = await get(`${staffPath(org.slug)}/${ticket.t3!.id}`, org.admin).expect(200);
        expect(Object.keys(response.body).sort()).toEqual(['messages', 'ticket']);
        expect(Object.keys(response.body.ticket).sort()).toEqual(DETAIL_TICKET_KEYS);
        expect(response.body.ticket).toMatchObject({ id: ticket.t3!.id, reference: 'RAI-3', escalated: true, assignment: 'other' });
        for (const message of response.body.messages) expect(Object.keys(message).sort()).toEqual(MESSAGE_KEYS);
        for (const id of [org.id, org.admin.membershipId, manager.membershipId, agent1.membershipId, agent2.membershipId, owner.membershipId, owner.userId]) {
          expect(response.text).not.toContain(id);
        }
      });

      it('a ticket nobody has answered has no first-response time', async () => {
        const response = await get(`${staffPath(org.slug)}/${ticket.t1!.id}`, org.admin).expect(200);
        expect(response.body.ticket).toMatchObject({ firstResponseAt: null, resolvedAt: null });
        const resolved = await get(`${staffPath(org.slug)}/${ticket.t6!.id}`, org.admin).expect(200);
        expect(resolved.body.ticket.resolvedAt).toEqual(expect.any(String));
      });
    });

    describe('TKT-2 and CUS-3 reversed: staff see internal notes, customers never do', () => {
      it('the staff detail has the whole thread in order, notes marked internal, authors as customer or staff', async () => {
        const response = await get(`${staffPath(org.slug)}/${ticket.t3!.id}`, org.admin).expect(200);
        const thread = (response.body.messages as MessageView[]).map((m) => [m.visibility, m.author, m.isYou, m.body]);
        expect(thread).toEqual([
          ['public', 'customer', false, `Please help. ${BODY_WORD}`],
          ['internal', 'staff', true, `${MARKER} first note`],
          ['public', 'staff', false, 'We are looking into it.'],
          ['internal', 'staff', false, `${MARKER} second note`],
          ['public', 'customer', false, 'Thank you.'],
        ]);
      });

      it('`isYou` follows the caller', async () => {
        const asAgent1 = await get(`${staffPath(org.slug)}/${ticket.t3!.id}`, agent1).expect(200);
        expect((asAgent1.body.messages as MessageView[]).map((m) => m.isYou)).toEqual([false, false, false, true, false]);
        const asAgent2 = await get(`${staffPath(org.slug)}/${ticket.t3!.id}`, agent2).expect(200);
        expect((asAgent2.body.messages as MessageView[]).map((m) => m.isYou)).toEqual([false, false, true, false, false]);
      });

      it('every staff role reads the notes of a ticket assigned to someone else (D5)', async () => {
        for (const who of [org.admin, manager, agent1]) {
          const response = await get(`${staffPath(org.slug)}/${ticket.t3!.id}`, who).expect(200);
          expect(response.text).toContain(`${MARKER} first note`);
          expect(response.text).toContain(`${MARKER} second note`);
        }
      });

      it("the customer's own routes never return the marker, for the same ticket", async () => {
        const detail = await get(`${portalPath(org.slug)}/${ticket.t3!.id}`, owner).expect(200);
        const list = await get(portalPath(org.slug), owner).expect(200);
        const reply = await post(`${portalPath(org.slug)}/${ticket.t3!.id}/messages`, owner, { body: 'One more thing.' }).expect(201);
        for (const response of [detail, list, reply]) {
          expect(response.text).not.toContain(MARKER);
          expect(response.text).not.toContain('first note');
        }
        expect((detail.body.messages as { body: string }[]).map((m) => m.body)).toEqual([
          `Please help. ${BODY_WORD}`,
          'We are looking into it.',
          'Thank you.',
        ]);
      });
    });

    describe('TEN-11 read cells: every staff role reads everything, a customer reads nothing here', () => {
      describe.each([
        ['an Admin', () => org.admin],
        ['a Manager', () => manager],
        ['an Agent', () => agent1],
      ])('%s', (_name, who) => {
        it('reads all four queues and any ticket of the organization, assigned to them or not', async () => {
          expect(await listSubjects(org, who(), { queue: 'all' })).toEqual(ALL);
          expect(await listSubjects(org, who(), { queue: 'unassigned' })).toEqual(UNASSIGNED);
          expect(await listSubjects(org, who(), { queue: 'escalated' })).toEqual([SUBJECTS.t4, SUBJECTS.t3]);
          await get(`${staffPath(org.slug)}/${ticket.t1!.id}`, who()).expect(200); // unassigned
          await get(`${staffPath(org.slug)}/${ticket.t3!.id}`, who()).expect(200); // assigned to another agent
          await get(`${staffPath(org.slug)}/${ticket.t6!.id}`, who()).expect(200); // resolved
        });
      });

      it('a Customer is 403 on the list, on every queue, and on the detail, even for their own ticket', async () => {
        for (const queue of ['mine', 'unassigned', 'escalated', 'all']) {
          const response = await get(staffPath(org.slug), owner).query({ queue });
          expect(response.status, queue).toBe(403);
        }
        const detail = await get(`${staffPath(org.slug)}/${ticket.t1!.id}`, owner);
        expect(detail.status).toBe(403);
        expect((await get(`${staffPath(org.slug)}/${ticket.t1!.id}`, other)).status).toBe(403);
        expect(detail.text).not.toContain('Alpha');
      });
    });

    describe('input rules', () => {
      it.each([
        ['no queue', {}],
        ['an empty queue', { queue: '' }],
        ['an unknown queue', { queue: 'everything' }],
        ['a queue in capitals', { queue: 'ALL' }],
        ['an unknown status', { queue: 'all', status: 'closed' }],
        ['status in capitals', { queue: 'all', status: 'OPEN' }],
        ['limit 0', { queue: 'all', limit: '0' }],
        ['limit -1', { queue: 'all', limit: '-1' }],
        ['limit 101', { queue: 'all', limit: '101' }],
        ['limit 1.5', { queue: 'all', limit: '1.5' }],
        ['limit abc', { queue: 'all', limit: 'abc' }],
        ['an empty limit', { queue: 'all', limit: '' }],
        ['a cursor that is not ours', { queue: 'all', cursor: 'junk' }],
        ['a cursor of the wrong shape', { queue: 'all', cursor: Buffer.from('{"a":1}').toString('base64url') }],
        ['an empty cursor', { queue: 'all', cursor: '' }],
        ['a 301-character cursor', { queue: 'all', cursor: 'x'.repeat(301) }],
        ['a 201-character search', { queue: 'all', q: 'x'.repeat(201) }],
        ['a NUL in the search', { queue: 'all', q: 'a\u0000b' }],
        ['a newline in the search', { queue: 'all', q: 'a\nb' }],
        // A lone surrogate can't be sent in a URL (it is not valid UTF-8); the validation spec covers it.
      ])('rejects %s with 422', async (_name, query) => {
        const response = await get(staffPath(org.slug), org.admin).query(query);
        expect(response.status).toBe(422);
      });

      it('ignores keys it does not know, even ones naming another organization or a person', async () => {
        const response = await get(staffPath(org.slug), org.admin)
          .query({ queue: 'all', orgSlug: ORG_B_SLUG, organizationId: randomUUID(), assigneeId: agent1.membershipId, requesterId: owner.membershipId })
          .expect(200);
        expect(subjects(response.body)).toEqual(ALL);
      });

      it('a ticket ID that is not a UUID is 404, like an unknown one, and the same body', async () => {
        for (const id of ['RAI-1', 'rai-1', '1', '0', '-1', 'junk', 'x'.repeat(200), randomUUID()]) {
          const response = await get(`${staffPath(org.slug)}/${id}`, org.admin);
          expect(response.status, id).toBe(404);
          expect(response.body, id).toEqual(NOT_FOUND);
        }
      });
    });

    describe('reads leave nothing behind', () => {
      it('listing and reading write no audit event, and change no ticket', async () => {
        const before = await auditCount(org);
        const list = await get(staffPath(org.slug), org.admin).query({ queue: 'all' }).expect(200);
        await get(`${staffPath(org.slug)}/${ticket.t3!.id}`, org.admin).expect(200);
        await get(`${staffPath(org.slug)}/${ticket.t2!.id}`, agent1).expect(200);
        expect(await auditCount(org)).toBe(before);
        const again = await get(staffPath(org.slug), org.admin).query({ queue: 'all' }).expect(200);
        expect(again.body).toEqual(list.body);
      });
    });
  });

  // --- TEN-7: every route, every kind of caller ------------------------------------------------

  describe('TEN-7: the routes turn away everyone who is not active staff of the organization in the URL', () => {
    let home: Org;
    let elsewhere: Org;
    let homeAgent: Member;
    let homeCustomer: Member;
    let homeTicket: StaffTicketView;
    let elsewhereTicket: StaffTicketView;

    beforeAll(async () => {
      home = await createOrg();
      elsewhere = await createOrg();
      homeAgent = await addStaff(home, 'agent');
      homeCustomer = await addCustomer(home);
      homeTicket = await newTicket(home, homeCustomer, 'Home ticket', `Home body ${BODY_WORD}`);
      const elsewhereCustomer = await addCustomer(elsewhere);
      elsewhereTicket = await newTicket(elsewhere, elsewhereCustomer, 'Elsewhere ticket', 'Elsewhere body');
    });

    const routes: [string, (slug: string, ticketId: string, session: Session | null) => ReturnType<typeof get>][] = [
      ['GET /tickets', (slug, _id, session) => get(staffPath(slug), session).query({ queue: 'all' })],
      ['GET /tickets/:ticketId', (slug, id, session) => get(`${staffPath(slug)}/${id}`, session)],
    ];

    describe.each(routes)('%s', (_name, send) => {
      it('is 401 without a session', async () => {
        await send(home.slug, homeTicket.id, null).expect(401);
      });

      it('is 404 for an organization that does not exist, and for a malformed slug', async () => {
        for (const slug of ['no-such-org-zz', 'Bad_Slug', 'x', '-bad-', 'UPPER']) {
          const response = await send(slug, homeTicket.id, homeAgent);
          expect(response.status, slug).toBe(404);
          expect(response.body, slug).toEqual(NOT_FOUND);
        }
      });

      it('is 404 for a signed-in user with no membership there', async () => {
        const stranger = await freshUser();
        const response = await send(home.slug, homeTicket.id, stranger);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });

      it("is 404 on another organization's URL for staff of this one only, the same as for a missing organization", async () => {
        for (const who of [home.admin, homeAgent]) {
          const response = await send(elsewhere.slug, elsewhereTicket.id, who);
          expect(response.status).toBe(404);
          expect(response.body).toEqual(NOT_FOUND);
        }
      });

      it('is 404 for a deactivated staff membership (fixture W in A), the same as an unknown organization', async () => {
        const w = await signIn(`m3-4-${randomUUID()}@example.test`, USER_W_AUTH_ID);
        const response = await send(ORG_A_SLUG, homeTicket.id, w);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });

      it('is 404 for staff of another organization (fixture V, an agent in B) on this one', async () => {
        const v = await signIn(`m3-4-${randomUUID()}@example.test`, USER_V_AUTH_ID);
        const response = await send(home.slug, homeTicket.id, v);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });

      it('is 403 for a customer: one of this organization, and a fixture customer (X) of A', async () => {
        expect((await send(home.slug, homeTicket.id, homeCustomer)).status).toBe(403);
        const x = await signIn(`m3-4-${randomUUID()}@example.test`, USER_X_AUTH_ID);
        expect((await send(ORG_A_SLUG, homeTicket.id, x)).status).toBe(403);
      });
    });

    it("another organization's ticket ID through this organization is 404 for staff, the same as an unknown ID", async () => {
      const wrong = await get(`${staffPath(home.slug)}/${elsewhereTicket.id}`, home.admin).expect(404);
      const unknown = await get(`${staffPath(home.slug)}/${randomUUID()}`, home.admin).expect(404);
      expect(wrong.body).toEqual(NOT_FOUND);
      expect(unknown.body).toEqual(NOT_FOUND);
      expect(wrong.text).not.toContain('Elsewhere');
      await get(`${staffPath(elsewhere.slug)}/${elsewhereTicket.id}`, elsewhere.admin).expect(200);
    });

    it("a queue never lists another organization's tickets, whatever the request names", async () => {
      const response = await get(staffPath(home.slug), home.admin)
        .set('X-Organization-Slug', elsewhere.slug)
        .set('X-Org-Id', elsewhere.id)
        .query({ queue: 'all', orgSlug: elsewhere.slug, organizationId: elsewhere.id })
        .expect(200);
      expect(subjects(response.body)).toEqual(['Home ticket']);
      const search = await get(staffPath(home.slug), home.admin).query({ queue: 'all', q: 'Elsewhere' }).expect(200);
      expect(search.body.items).toEqual([]);
    });

    it('a customer of two organizations is a customer on each /app URL: 403, never staff access', async () => {
      const both = await addCustomer(home);
      await addCustomer(elsewhere, both);
      expect((await get(staffPath(home.slug), both).query({ queue: 'all' })).status).toBe(403);
      expect((await get(staffPath(elsewhere.slug), both).query({ queue: 'all' })).status).toBe(403);
    });

    it('a person who is staff in one organization and a customer in another gets staff access only where they are staff', async () => {
      const mixed = await addStaff(home, 'agent');
      await addCustomer(elsewhere, mixed);
      await get(staffPath(home.slug), mixed).query({ queue: 'all' }).expect(200);
      expect((await get(staffPath(elsewhere.slug), mixed).query({ queue: 'all' })).status).toBe(403);
    });
  });
});
