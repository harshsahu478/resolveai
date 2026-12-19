// Staff public replies and internal notes through HTTP (M3-5b): POST .../tickets/:ticketId/replies
// and /notes. PRD §3.3 (permission matrix), §4.1 (L2, L3), TKT-2, INV-4, CUS-3, TEN-7, TEN-11,
// AUTH-1, AUD-1; ARCHITECTURE §7.3. The InMemoryAuthProvider stands in for Supabase Auth; sessions,
// cookies, CSRF, the guards, the domain rules, the repositories and the database are production code.
//
// resolveai_app has no DELETE and these requests commit, so the tests leave rows behind. They
// never write into the shared fixture organizations: every organization is created through the
// API, customers register through the API, and Managers and Agents (no invitation endpoint yet,
// TEN-10) come from `addMemberForTest`, which refuses the fixture organizations. Fixture users V
// (an agent in B), W (a deactivated agent in A) and X (a customer in A) are only used to be turned
// away, before anything is read or written. Escalation has no endpoint yet (ESC-1 is M5), so a
// test sets the flag with a statement, as the M3-2 tests do.
//
// DATABASE_URL (as resolveai_app) comes from the environment or apps/api/.env. Locally the suite
// skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  createDatabase,
  type Database,
  findActiveMembershipBySlug,
  getTicketById,
  getTicketForUpdate,
  saveTicketChange,
  type TenantTransaction,
  type TicketRecord,
  withOrganizationContext,
  withUserContext,
} from '@resolveai/database';
import { addMemberForTest, ensureTenancyFixtures, ORG_A_SLUG, USER_X_AUTH_ID } from '@resolveai/database/testing';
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
const authConfig: AuthConfig = { webOrigin: WEB_ORIGIN, csrfSecret: Buffer.from('4f'.repeat(32), 'hex') };
const PASSWORD = 'correct horse battery staple';
const USER_V_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d2'; // fixture V: an agent in B
const USER_W_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d3'; // fixture W: a deactivated agent in A

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND = { statusCode: 404, message: 'Not Found' };
const NOTE_MARKER = 'INTERNAL-NOTE-MARKER-2d6f81'; // written into internal notes; it must never reach a customer
const REPLY_MARKER = 'PUBLIC-REPLY-MARKER-77a3c0'; // written into public replies
const DETAIL_TICKET_KEYS = [
  'assignee',
  'assignment',
  'category',
  'createdAt',
  'escalated',
  'firstResponseAt',
  'id',
  'reference',
  'requester',
  'resolvedAt',
  'status',
  'subject',
  'updatedAt',
];
const MESSAGE_KEYS = ['author', 'body', 'createdAt', 'id', 'isYou', 'visibility'];

type Route = 'replies' | 'notes';
type Status = 'open' | 'in_progress' | 'pending_customer' | 'resolved';

interface Session {
  readonly userId: string;
  readonly email: string;
  readonly cookie: string;
  readonly csrfToken: string;
}
interface Member extends Session {
  readonly membershipId: string;
}
interface Org {
  readonly id: string;
  readonly slug: string;
  readonly admin: Member;
}
interface Overrides {
  /** `null` sends no Origin header. */
  origin?: string | null;
  /** `null` sends no CSRF token. */
  csrf?: string | null;
  /** `null` sends no cookie. */
  cookie?: string | null;
}
interface TicketView {
  id: string;
  status: string;
  escalated: boolean;
  assignment: string;
  firstResponseAt: string | null;
  updatedAt: string;
}
interface MessageView {
  id: string;
  body: string;
  visibility: string;
  author: string;
  isYou: boolean;
}
interface AuditRow {
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string;
}

describe.skipIf(!databaseUrl && !inCi)('staff replies and notes API (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  const provider = new InMemoryAuthProvider();

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    // The race tests hold several requests open at once, each with its own transaction.
    database = createDatabase(databaseUrl!, { maxConnections: 12 });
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
    return { userId: response.body.user.id, email, cookie, csrfToken: response.body.csrfToken };
  }

  const freshUser = () => signIn(`m3-5b-${randomUUID()}@example.test`);

  function get(path: string, session: Session | null) {
    const req = http().get(path);
    if (session) req.set('Cookie', session.cookie);
    return req;
  }

  /** A POST with the cookie, Origin and CSRF token of `session`, unless an override says otherwise. */
  function post(path: string, session: Session | null, body?: unknown, overrides: Overrides = {}) {
    const req = http().post(path);
    const cookie = overrides.cookie === undefined ? session?.cookie : overrides.cookie;
    if (cookie) req.set('Cookie', cookie);
    const origin = overrides.origin === undefined ? WEB_ORIGIN : overrides.origin;
    if (origin) req.set('Origin', origin);
    const csrf = overrides.csrf === undefined ? session?.csrfToken : overrides.csrf;
    if (csrf) req.set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body as object);
  }

  const staffPath = (slug: string) => `/api/v1/app/${slug}/tickets`;
  const portalPath = (slug: string) => `/api/v1/portal/${slug}/tickets`;

  function send(
    route: Route,
    org: { slug: string },
    who: Session | null,
    ticketId: string,
    body: unknown = { body: 'text' },
    overrides?: Overrides,
  ) {
    return post(`${staffPath(org.slug)}/${ticketId}/${route}`, who, body, overrides);
  }
  const reply = (org: Org, who: Session, ticketId: string, body: unknown = { body: 'A reply' }) =>
    send('replies', org, who, ticketId, body);
  const note = (org: Org, who: Session, ticketId: string, body: unknown = { body: 'A note' }) =>
    send('notes', org, who, ticketId, body);
  const resolveTicket = (org: Org, who: Session, ticketId: string) => post(`${staffPath(org.slug)}/${ticketId}/resolve`, who);
  const assign = (org: Org, who: Session, ticketId: string, assigneeId: string) =>
    post(`${staffPath(org.slug)}/${ticketId}/assign`, who, { assigneeId });

  async function createOrg(): Promise<Org> {
    const admin = await freshUser();
    const slug = `m3-5b-${randomUUID().slice(0, 8)}`;
    const response = await post('/api/v1/organizations', admin, { name: 'Messages test', slug }).expect(201);
    const found = await withUserContext(database!, { userId: admin.userId }, (tx) => findActiveMembershipBySlug(tx, slug));
    return { id: response.body.organization.id as string, slug, admin: { ...admin, membershipId: found!.membership.id } };
  }

  async function addStaff(org: Org, role: 'manager' | 'agent'): Promise<Member> {
    const session = await freshUser();
    const membershipId = await addMemberForTest(database!, {
      organizationId: org.id,
      userId: session.userId,
      role,
      email: session.email,
    });
    return { ...session, membershipId };
  }

  async function addCustomer(org: Org): Promise<Member> {
    const session = await freshUser();
    await post(`/api/v1/portal/${org.slug}/registration`, session).expect(201);
    const found = await withUserContext(database!, { userId: session.userId }, (tx) => findActiveMembershipBySlug(tx, org.slug));
    return { ...session, membershipId: found!.membership.id };
  }

  /** A cast of one organization: an admin, a manager, two agents and a customer who owns the tickets. */
  interface Cast {
    readonly org: Org;
    readonly admin: Member;
    readonly manager: Member;
    readonly agent: Member;
    readonly agent2: Member;
    readonly customer: Member;
  }
  async function createCast(): Promise<Cast> {
    const org = await createOrg();
    const [manager, agent, agent2, customer] = await Promise.all([
      addStaff(org, 'manager'),
      addStaff(org, 'agent'),
      addStaff(org, 'agent'),
      addCustomer(org),
    ]);
    return { org, admin: org.admin, manager, agent, agent2, customer };
  }

  async function newTicket(
    org: Org,
    customer: Session,
    subject = 'Printer on fire',
    body = 'It is on fire.',
  ): Promise<TicketView> {
    const response = await post(portalPath(org.slug), customer, { subject, body }).expect(201);
    return response.body.ticket as TicketView;
  }

  const asAdmin = <T>(org: Org, work: (tx: TenantTransaction) => Promise<T>) =>
    withOrganizationContext(database!, { organizationId: org.id, userId: org.admin.userId }, (tx) => work(tx));
  const adminActor = (org: Org) => ({ type: 'user' as const, userId: org.admin.userId });

  /** Puts a ticket in a state the lifecycle would reach through earlier staff actions. */
  async function setState(org: Org, ticketId: string, status: Status, assigneeId: string | null): Promise<void> {
    await asAdmin(org, async (tx) => {
      const ticket = (await getTicketForUpdate(tx, ticketId))!;
      const result = await saveTicketChange(tx, ticket, { status, assigneeId, escalated: false }, { actor: adminActor(org) });
      expect(result.outcome).toBe('saved');
    });
  }

  async function escalate(org: Org, ticketId: string): Promise<void> {
    expect(ticketId).toMatch(UUID); // interpolated below: only a UUID may get this far
    await asAdmin(org, async (tx) => {
      await tx.execute(`update resolveai.tickets set escalated = true where id = '${ticketId}'`);
    });
  }

  const row = (org: Org, ticketId: string): Promise<TicketRecord> =>
    asAdmin(org, async (tx) => (await getTicketById(tx, ticketId))!);

  async function trail(org: Org, ticketId: string): Promise<AuditRow[]> {
    expect(ticketId).toMatch(UUID); // interpolated below: only a UUID may get this far
    return asAdmin(org, async (tx) => {
      const result = await tx.execute(
        `select action, "before"::text as before_text, "after"::text as after_text, coalesce(ip::text, '') as ip
           from resolveai.audit_events where target_id = '${ticketId}' order by occurred_at, id`,
      );
      return (result.rows as Record<string, string | null>[]).map((r) => ({
        action: r.action!,
        before: r.before_text ? (JSON.parse(r.before_text) as Record<string, unknown>) : null,
        after: r.after_text ? (JSON.parse(r.after_text) as Record<string, unknown>) : null,
        ip: r.ip ?? '',
      }));
    });
  }
  const trailLength = async (org: Org, ticketId: string) => (await trail(org, ticketId)).length;
  const actionsOf = (events: AuditRow[]) => events.map((event) => event.action).sort((a, b) => a.localeCompare(b));

  /** The whole thread as staff see it. */
  async function thread(org: Org, ticketId: string): Promise<MessageView[]> {
    return (await get(`${staffPath(org.slug)}/${ticketId}`, org.admin).expect(200)).body.messages as MessageView[];
  }

  /** Audit rows of the organization that contain a text (a row is cast to text whole). */
  async function auditRowsContaining(org: Org, text: string): Promise<number> {
    expect(text).toMatch(/^[A-Za-z0-9-]+$/); // interpolated below: only a plain marker may get this far
    return asAdmin(org, async (tx) => {
      const result = await tx.execute(`select count(*)::int as n from resolveai.audit_events a where a::text like '%${text}%'`);
      return (result.rows[0] as { n: number }).n;
    });
  }

  /** A ticket held by `holder`, owned by the cast's customer. */
  async function heldTicket(cast: Cast, holder: Member, status: Status = 'in_progress'): Promise<TicketView> {
    const ticket = await newTicket(cast.org, cast.customer);
    await setState(cast.org, ticket.id, status, holder.membershipId);
    return ticket;
  }

  // --- POST /replies ----------------------------------------------------------------------------

  describe('POST /tickets/:ticketId/replies (L3, INV-4)', () => {
    it('the assigned Agent replies: 201 with { message, ticket }, pending_customer, first response recorded', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      const response = await reply(cast.org, cast.agent, ticket.id, { body: 'On it, thanks.' }).expect(201);
      expect(Object.keys(response.body).sort()).toEqual(['message', 'ticket']);
      expect(Object.keys(response.body.message).sort()).toEqual(MESSAGE_KEYS);
      expect(Object.keys(response.body.ticket).sort()).toEqual(DETAIL_TICKET_KEYS);
      expect(response.body.message).toMatchObject({ body: 'On it, thanks.', visibility: 'public', author: 'staff', isYou: true });
      expect(response.body.ticket).toMatchObject({ id: ticket.id, status: 'pending_customer', assignment: 'you' });
      expect(response.body.ticket.firstResponseAt).not.toBeNull();
      expect(response.body.ticket.requester).toEqual({ email: cast.customer.email });
      const stored = await row(cast.org, ticket.id);
      expect(stored.status).toBe('pending_customer');
      expect(stored.firstResponseAt).not.toBeNull();
    });

    it("the thread shows the reply in order, public, written by staff and marked as the caller's", async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      await reply(cast.org, cast.agent, ticket.id, { body: 'First reply' }).expect(201);
      const messages = (await get(`${staffPath(cast.org.slug)}/${ticket.id}`, cast.agent).expect(200)).body
        .messages as MessageView[];
      expect(messages.map((m) => [m.visibility, m.author, m.isYou, m.body])).toEqual([
        ['public', 'customer', false, 'It is on fire.'],
        ['public', 'staff', true, 'First reply'],
      ]);
    });

    it('writes ticket.message_added (ID and visibility only) and ticket.status_changed, with an IP, and no text in any audit row', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      const before = await trailLength(cast.org, ticket.id);
      const response = await reply(cast.org, cast.agent, ticket.id, { body: `${REPLY_MARKER} reply text` }).expect(201);
      const events = (await trail(cast.org, ticket.id)).slice(before);
      expect(actionsOf(events)).toEqual(['ticket.message_added', 'ticket.status_changed']);
      expect(events.find((e) => e.action === 'ticket.message_added')).toMatchObject({
        before: null,
        after: { messageId: response.body.message.id, visibility: 'public' },
      });
      expect(events.find((e) => e.action === 'ticket.status_changed')).toMatchObject({
        before: { status: 'in_progress' },
        after: { status: 'pending_customer' },
      });
      for (const event of events) expect(event.ip).not.toBe('');
      expect(await auditRowsContaining(cast.org, REPLY_MARKER)).toBe(0);
    });

    it('keepInProgress: true keeps the ticket in progress, and the first response is still recorded', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      const before = await trailLength(cast.org, ticket.id);
      const response = await reply(cast.org, cast.agent, ticket.id, { body: 'Still working', keepInProgress: true }).expect(201);
      expect(response.body.ticket.status).toBe('in_progress');
      const stored = await row(cast.org, ticket.id);
      expect(stored.status).toBe('in_progress');
      expect(stored.firstResponseAt).not.toBeNull();
      expect(actionsOf((await trail(cast.org, ticket.id)).slice(before))).toEqual(['ticket.message_added']);
    });

    it('keepInProgress is ignored where it does not apply (a pending_customer ticket): 201, status unchanged', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent, 'pending_customer');
      const response = await reply(cast.org, cast.agent, ticket.id, { body: 'More', keepInProgress: true }).expect(201);
      expect(response.body.ticket.status).toBe('pending_customer');
    });

    it.each(['manager', 'admin'] as const)(
      'a %s reply on an unassigned open ticket assigns the replier, ending in pending_customer (L2 then L3, INV-4)',
      async (role) => {
        const cast = await createCast();
        const ticket = await newTicket(cast.org, cast.customer);
        const who = role === 'manager' ? cast.manager : cast.admin;
        const before = await trailLength(cast.org, ticket.id);
        const response = await reply(cast.org, who, ticket.id, { body: 'I will take this' }).expect(201);
        expect(response.body.ticket).toMatchObject({ status: 'pending_customer', assignment: 'you', assignee: { email: who.email } });
        expect((await row(cast.org, ticket.id)).assigneeId).toBe(who.membershipId);
        const events = (await trail(cast.org, ticket.id)).slice(before);
        expect(actionsOf(events)).toEqual(['ticket.assigned', 'ticket.message_added', 'ticket.status_changed']);
        expect(events.find((e) => e.action === 'ticket.status_changed')).toMatchObject({
          before: { status: 'open' },
          after: { status: 'pending_customer' },
        });
      },
    );

    it('a Manager reply on a resolved assigned ticket changes no status and records the first response', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent, 'resolved');
      const before = await trailLength(cast.org, ticket.id);
      const response = await reply(cast.org, cast.manager, ticket.id, { body: 'Late follow-up' }).expect(201);
      expect(response.body.ticket).toMatchObject({ status: 'resolved', assignment: 'other' });
      expect(response.body.ticket.firstResponseAt).not.toBeNull();
      expect(actionsOf((await trail(cast.org, ticket.id)).slice(before))).toEqual(['ticket.message_added']);
    });

    it('a Manager reply on a resolved unassigned ticket assigns the replier and the ticket stays resolved', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent, 'resolved');
      await setState(cast.org, ticket.id, 'resolved', null);
      const response = await reply(cast.org, cast.manager, ticket.id, { body: 'Picking this up' }).expect(201);
      expect(response.body.ticket).toMatchObject({ status: 'resolved', assignment: 'you' });
    });

    it('first_response_at is set by the first public reply only; later replies leave it alone', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      expect((await row(cast.org, ticket.id)).firstResponseAt).toBeNull();
      await reply(cast.org, cast.agent, ticket.id, { body: 'one' }).expect(201);
      const first = (await row(cast.org, ticket.id)).firstResponseAt;
      expect(first).not.toBeNull();
      await reply(cast.org, cast.agent, ticket.id, { body: 'two' }).expect(201);
      await reply(cast.org, cast.manager, ticket.id, { body: 'three' }).expect(201);
      expect((await row(cast.org, ticket.id)).firstResponseAt!.getTime()).toBe(first!.getTime());
    });

    it('an assigned Agent may reply on an escalated ticket, and the flag stays raised', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      await escalate(cast.org, ticket.id);
      const response = await reply(cast.org, cast.agent, ticket.id, { body: 'Working it' }).expect(201);
      expect(response.body.ticket).toMatchObject({ status: 'pending_customer', escalated: true });
      expect((await row(cast.org, ticket.id)).escalated).toBe(true);
    });

    describe.each([
      ['an unassigned open ticket', async (cast: Cast) => newTicket(cast.org, cast.customer)],
      ['a ticket held by another Agent', async (cast: Cast) => heldTicket(cast, cast.agent2)],
    ])('an Agent who is not assigned: %s', (_name, make) => {
      it('is refused with 403 (INV-4) and nothing is written', async () => {
        const cast = await createCast();
        const ticket = await make(cast);
        const before = await trailLength(cast.org, ticket.id);
        const stored = await row(cast.org, ticket.id);
        await reply(cast.org, cast.agent, ticket.id).expect(403);
        expect(await trailLength(cast.org, ticket.id)).toBe(before);
        expect(await thread(cast.org, ticket.id)).toHaveLength(1);
        expect(await row(cast.org, ticket.id)).toEqual(stored);
      });
    });

    it('a customer is 403, even for their own ticket, and an invalid body is still 403 (the guard comes first)', async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      await reply(cast.org, cast.customer, ticket.id).expect(403);
      await reply(cast.org, cast.customer, ticket.id, { body: '' }).expect(403);
      expect(await thread(cast.org, ticket.id)).toHaveLength(1);
    });

    it.each([
      ['a visibility', { body: 'hi', visibility: 'internal' }],
      ['a status', { body: 'hi', status: 'resolved' }],
      ['an author', { body: 'hi', authorId: randomUUID() }],
      ['a string keepInProgress', { body: 'hi', keepInProgress: 'true' }],
      ['an empty body', { body: '' }],
      ['a whitespace-only body', { body: '  \t\n ' }],
      ['a body over 20,000 characters', { body: 'a'.repeat(20_001) }],
      ['no body', { keepInProgress: true }],
    ])('rejects %s with 422 and writes nothing', async (_name, body) => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      const before = await trailLength(cast.org, ticket.id);
      await reply(cast.org, cast.agent, ticket.id, body).expect(422);
      expect(await trailLength(cast.org, ticket.id)).toBe(before);
      expect(await thread(cast.org, ticket.id)).toHaveLength(1);
    });
  });

  // --- POST /notes ------------------------------------------------------------------------------

  describe('POST /tickets/:ticketId/notes (TKT-2)', () => {
    it('an Agent who is not assigned adds a note to an unassigned ticket: 201, internal, and nothing else changes', async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      const stored = await row(cast.org, ticket.id);
      const before = await trailLength(cast.org, ticket.id);
      const response = await note(cast.org, cast.agent, ticket.id, { body: `${NOTE_MARKER} for the team` }).expect(201);
      expect(Object.keys(response.body).sort()).toEqual(['message', 'ticket']);
      expect(Object.keys(response.body.message).sort()).toEqual(MESSAGE_KEYS);
      expect(response.body.message).toMatchObject({ visibility: 'internal', author: 'staff', isYou: true });
      expect(Object.keys(response.body.ticket).sort()).toEqual(DETAIL_TICKET_KEYS);
      expect(response.body.ticket).toMatchObject({
        status: 'open',
        assignment: 'unassigned',
        assignee: null,
        firstResponseAt: null,
      });
      // The ticket row is untouched: status, assignee, first_response_at and updated_at.
      expect(await row(cast.org, ticket.id)).toEqual(stored);
      const events = (await trail(cast.org, ticket.id)).slice(before);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        action: 'ticket.message_added',
        before: null,
        after: { messageId: response.body.message.id, visibility: 'internal' },
      });
      expect(events[0]!.ip).not.toBe('');
      expect(await auditRowsContaining(cast.org, NOTE_MARKER)).toBe(0);
    });

    it.each(['admin', 'manager', 'agent', 'agent2'] as const)(
      '%s may note any ticket, including a resolved, escalated one held by someone else',
      async (who) => {
        const cast = await createCast();
        const ticket = await heldTicket(cast, who === 'agent2' ? cast.agent : cast.agent2, 'resolved');
        await escalate(cast.org, ticket.id);
        const stored = await row(cast.org, ticket.id);
        const response = await note(cast.org, cast[who], ticket.id, { body: 'Context for whoever picks this up' }).expect(201);
        expect(response.body.ticket).toMatchObject({ status: 'resolved', escalated: true });
        expect(await row(cast.org, ticket.id)).toEqual(stored);
      },
    );

    it('a note never sets first_response_at, moves the status or changes the assignee, however often it is added', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      const stored = await row(cast.org, ticket.id);
      for (const who of [cast.agent, cast.manager, cast.admin]) await note(cast.org, who, ticket.id).expect(201);
      expect(await row(cast.org, ticket.id)).toEqual(stored);
      expect(stored.firstResponseAt).toBeNull();
    });

    it('staff see the note in the thread, marked internal, between the public messages', async () => {
      const cast = await createCast();
      const ticket = await heldTicket(cast, cast.agent);
      await note(cast.org, cast.manager, ticket.id, { body: 'Private thought' }).expect(201);
      await reply(cast.org, cast.agent, ticket.id, { body: 'Public answer' }).expect(201);
      const messages = (await get(`${staffPath(cast.org.slug)}/${ticket.id}`, cast.agent).expect(200)).body
        .messages as MessageView[];
      expect(messages.map((m) => [m.visibility, m.author, m.isYou, m.body])).toEqual([
        ['public', 'customer', false, 'It is on fire.'],
        ['internal', 'staff', false, 'Private thought'],
        ['public', 'staff', true, 'Public answer'],
      ]);
    });

    it('a customer is 403', async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      await note(cast.org, cast.customer, ticket.id).expect(403);
      expect(await thread(cast.org, ticket.id)).toHaveLength(1);
    });

    it.each([
      ['a keepInProgress key', { body: 'hi', keepInProgress: true }],
      ['a visibility', { body: 'hi', visibility: 'public' }],
      ['an empty body', { body: '' }],
      ['a body over 20,000 characters', { body: 'a'.repeat(20_001) }],
      ['no body', {}],
    ])('rejects %s with 422 and writes nothing', async (_name, body) => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      await note(cast.org, cast.agent, ticket.id, body).expect(422);
      expect(await thread(cast.org, ticket.id)).toHaveLength(1);
    });
  });

  // --- TEN-7, TEN-11 and CSRF on both routes ----------------------------------------------------

  describe.each(['replies', 'notes'] as const)('POST /%s: tenancy, matrix cells and CSRF', (route) => {
    it('TEN-7: 401 without a session', async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      await send(route, cast.org, null, ticket.id).expect(401);
    });

    it('TEN-7: 404 for an unknown or malformed organization, and for a signed-in non-member', async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      const stranger = await freshUser();
      expect(
        (await send(route, { slug: `m3-5b-${randomUUID().slice(0, 8)}` }, stranger, ticket.id).expect(404)).body,
      ).toEqual(NOT_FOUND);
      expect((await send(route, { slug: 'Not_A_Slug!' }, stranger, ticket.id).expect(404)).body).toEqual(NOT_FOUND);
      expect((await send(route, cast.org, stranger, ticket.id).expect(404)).body).toEqual(NOT_FOUND);
    });

    it("TEN-7 and TEN-11: another organization's staff and its tickets are 404, and nothing is written", async () => {
      const cast = await createCast();
      const other = await createCast();
      const mine = await newTicket(cast.org, cast.customer);
      const theirs = await newTicket(other.org, other.customer);
      // Their admin on my organization's URL and ticket.
      expect((await send(route, cast.org, other.admin, mine.id).expect(404)).body).toEqual(NOT_FOUND);
      // My admin on my organization's URL with their ticket ID.
      expect((await send(route, cast.org, cast.admin, theirs.id).expect(404)).body).toEqual(NOT_FOUND);
      expect(await thread(cast.org, mine.id)).toHaveLength(1);
      expect(await thread(other.org, theirs.id)).toHaveLength(1);
    });

    it('TEN-11: fixtures V (agent in B) and W (deactivated in A) are 404 and X (customer in A) is 403, before any write', async () => {
      const someTicket = randomUUID();
      const v = await signIn(`m3-5b-v-${randomUUID()}@example.test`, USER_V_AUTH_ID);
      const w = await signIn(`m3-5b-w-${randomUUID()}@example.test`, USER_W_AUTH_ID);
      const x = await signIn(`m3-5b-x-${randomUUID()}@example.test`, USER_X_AUTH_ID);
      expect((await send(route, { slug: ORG_A_SLUG }, v, someTicket).expect(404)).body).toEqual(NOT_FOUND);
      expect((await send(route, { slug: ORG_A_SLUG }, w, someTicket).expect(404)).body).toEqual(NOT_FOUND);
      await send(route, { slug: ORG_A_SLUG }, x, someTicket).expect(403);
    });

    it('an unknown ticket ID is 404 for staff of the organization, and so is an ID that is not a UUID', async () => {
      const cast = await createCast();
      expect((await send(route, cast.org, cast.manager, randomUUID()).expect(404)).body).toEqual(NOT_FOUND);
      expect((await send(route, cast.org, cast.manager, 'RAI-1').expect(404)).body).toEqual(NOT_FOUND);
    });

    it('CSRF: a missing or wrong Origin, a missing or wrong token and a missing cookie are refused, and nothing is written', async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      await send(route, cast.org, cast.admin, ticket.id, { body: 'x' }, { origin: null }).expect(403);
      await send(route, cast.org, cast.admin, ticket.id, { body: 'x' }, { origin: 'http://evil.example' }).expect(403);
      await send(route, cast.org, cast.admin, ticket.id, { body: 'x' }, { csrf: null }).expect(403);
      await send(route, cast.org, cast.admin, ticket.id, { body: 'x' }, { csrf: 'not-the-token' }).expect(403);
      await send(route, cast.org, cast.admin, ticket.id, { body: 'x' }, { cookie: null }).expect(401);
      expect(await thread(cast.org, ticket.id)).toHaveLength(1);
    });

    it("CSRF: another session's token is refused", async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      await send(route, cast.org, cast.admin, ticket.id, { body: 'x' }, { csrf: cast.manager.csrfToken }).expect(403);
      expect(await thread(cast.org, ticket.id)).toHaveLength(1);
    });
  });

  // --- CUS-3: internal notes never reach a customer ---------------------------------------------

  describe('CUS-3: a note written through the real route never reaches a customer', () => {
    it('no customer route returns it, in any message list, ticket view or reply answer', async () => {
      const cast = await createCast();
      const created = await newTicket(cast.org, cast.customer, 'Where is my order', 'Please help.');
      await setState(cast.org, created.id, 'in_progress', cast.agent.membershipId);
      const beforeNote = (await get(`${portalPath(cast.org.slug)}/${created.id}`, cast.customer).expect(200)).body.ticket;

      const noted = await note(cast.org, cast.manager, created.id, { body: `${NOTE_MARKER} do not tell them` }).expect(201);
      await note(cast.org, cast.agent, created.id, { body: `${NOTE_MARKER} second note` }).expect(201);
      // A note moves nothing the customer can see: not the status and not the update time.
      const afterNote = (await get(`${portalPath(cast.org.slug)}/${created.id}`, cast.customer).expect(200)).body.ticket;
      expect(afterNote).toEqual(beforeNote);

      await reply(cast.org, cast.agent, created.id, { body: `${REPLY_MARKER} we are on it` }).expect(201);
      await note(cast.org, cast.manager, created.id, { body: `${NOTE_MARKER} third note` }).expect(201);

      const responses = [
        await get(portalPath(cast.org.slug), cast.customer).expect(200),
        await get(`${portalPath(cast.org.slug)}?limit=100`, cast.customer).expect(200),
        await get(`${portalPath(cast.org.slug)}/${created.id}`, cast.customer).expect(200),
        await post(`${portalPath(cast.org.slug)}/${created.id}/messages`, cast.customer, { body: 'Any news?' }).expect(201),
        await post(portalPath(cast.org.slug), cast.customer, { subject: 'Another', body: 'Second ticket' }).expect(201),
        await get(`${portalPath(cast.org.slug)}/${created.id}`, cast.customer).expect(200),
      ];
      for (const response of responses) {
        const text = JSON.stringify(response.body);
        expect(text).not.toContain(NOTE_MARKER);
        expect(text).not.toContain(noted.body.message.id);
      }

      // The customer detail has exactly the public thread: their ticket text, the staff reply as
      // `support`, and their own follow-up; never a note.
      const detail = responses[5]!.body;
      expect(detail.messages.map((m: { author: string; body: string }) => [m.author, m.body])).toEqual([
        ['you', 'Please help.'],
        ['support', `${REPLY_MARKER} we are on it`],
        ['you', 'Any news?'],
      ]);
      // Staff still see all of it: three notes and the public messages.
      const staffThread = await thread(cast.org, created.id);
      expect(staffThread.filter((m) => m.visibility === 'internal')).toHaveLength(3);
      expect(staffThread.filter((m) => m.visibility === 'public')).toHaveLength(3);
    });

    it('another customer of the organization sees neither the note nor the ticket (404)', async () => {
      const cast = await createCast();
      const second = await addCustomer(cast.org);
      const ticket = await newTicket(cast.org, cast.customer);
      await note(cast.org, cast.manager, ticket.id, { body: `${NOTE_MARKER} private` }).expect(201);
      await get(`${portalPath(cast.org.slug)}/${ticket.id}`, second).expect(404);
      expect(JSON.stringify((await get(portalPath(cast.org.slug), second).expect(200)).body)).not.toContain(NOTE_MARKER);
    });

    it('a customer cannot write a note through the staff route (403), and the customer reply route takes no visibility', async () => {
      const cast = await createCast();
      const ticket = await newTicket(cast.org, cast.customer);
      await note(cast.org, cast.customer, ticket.id, { body: NOTE_MARKER }).expect(403);
      await post(`${portalPath(cast.org.slug)}/${ticket.id}/messages`, cast.customer, {
        body: 'hi',
        visibility: 'internal',
      }).expect(422);
      expect(await thread(cast.org, ticket.id)).toHaveLength(1);
    });
  });

  // --- Concurrency ------------------------------------------------------------------------------

  describe('concurrency: the row lock serializes replies and commands, and the audit trail matches', () => {
    const ROUNDS = 5;

    it('two replies at once by the assigned Agent: both stored, one status change, one first response', async () => {
      const cast = await createCast();
      for (let round = 0; round < ROUNDS; round += 1) {
        const ticket = await heldTicket(cast, cast.agent);
        const before = await trailLength(cast.org, ticket.id);
        const results = await Promise.all([
          reply(cast.org, cast.agent, ticket.id, { body: 'first' }),
          reply(cast.org, cast.agent, ticket.id, { body: 'second' }),
        ]);
        expect(results.map((r) => r.status)).toEqual([201, 201]);
        const stored = await row(cast.org, ticket.id);
        expect(stored.status).toBe('pending_customer');
        expect(stored.firstResponseAt).not.toBeNull();
        expect((await thread(cast.org, ticket.id)).filter((m) => m.author === 'staff')).toHaveLength(2);
        expect(actionsOf((await trail(cast.org, ticket.id)).slice(before))).toEqual([
          'ticket.message_added',
          'ticket.message_added',
          'ticket.status_changed',
        ]);
      }
    });

    it('two Manager+ replies at once on an unassigned open ticket: one assignee, both stored, one assignment event', async () => {
      const cast = await createCast();
      for (let round = 0; round < ROUNDS; round += 1) {
        const ticket = await newTicket(cast.org, cast.customer);
        const before = await trailLength(cast.org, ticket.id);
        const results = await Promise.all([
          reply(cast.org, cast.manager, ticket.id, { body: 'manager' }),
          reply(cast.org, cast.admin, ticket.id, { body: 'admin' }),
        ]);
        expect(results.map((r) => r.status)).toEqual([201, 201]);
        const stored = await row(cast.org, ticket.id);
        expect([cast.manager.membershipId, cast.admin.membershipId]).toContain(stored.assigneeId);
        expect(stored.status).toBe('pending_customer');
        expect((await thread(cast.org, ticket.id)).filter((m) => m.author === 'staff')).toHaveLength(2);
        const events = (await trail(cast.org, ticket.id)).slice(before);
        expect(actionsOf(events)).toEqual([
          'ticket.assigned',
          'ticket.message_added',
          'ticket.message_added',
          'ticket.status_changed',
        ]);
        expect(events.find((e) => e.action === 'ticket.assigned')!.after).toEqual({ assigneeId: stored.assigneeId });
      }
    });

    it('a reply and a resolve at once: both succeed in either order and the ticket ends resolved with the reply stored', async () => {
      const cast = await createCast();
      for (let round = 0; round < ROUNDS; round += 1) {
        const ticket = await heldTicket(cast, cast.agent);
        const before = await trailLength(cast.org, ticket.id);
        const [replied, resolved] = await Promise.all([
          reply(cast.org, cast.agent, ticket.id, { body: 'answer' }),
          resolveTicket(cast.org, cast.manager, ticket.id),
        ]);
        expect(replied.status).toBe(201);
        expect(resolved.status).toBe(200);
        const stored = await row(cast.org, ticket.id);
        expect(stored.status).toBe('resolved');
        expect(stored.resolvedAt).not.toBeNull();
        expect(stored.firstResponseAt).not.toBeNull();
        expect((await thread(cast.org, ticket.id)).filter((m) => m.author === 'staff')).toHaveLength(1);
        const events = (await trail(cast.org, ticket.id)).slice(before);
        expect(events.filter((e) => e.action === 'ticket.message_added')).toHaveLength(1);
        // The status events form one chain that ends in resolved: reply first gives
        // in_progress -> pending_customer -> resolved, resolve first gives in_progress -> resolved.
        const statuses = events.filter((e) => e.action === 'ticket.status_changed');
        expect([1, 2]).toContain(statuses.length);
        expect(statuses[0]!.before).toEqual({ status: 'in_progress' });
        for (let i = 1; i < statuses.length; i += 1) expect(statuses[i]!.before).toEqual(statuses[i - 1]!.after);
        expect(statuses.at(-1)!.after).toEqual({ status: 'resolved' });
      }
    });

    it('a reply and a reassignment at once: the reply is stored exactly when the Agent still held the ticket', async () => {
      const cast = await createCast();
      for (let round = 0; round < ROUNDS; round += 1) {
        const ticket = await heldTicket(cast, cast.agent);
        const before = await trailLength(cast.org, ticket.id);
        const [replied, assigned] = await Promise.all([
          reply(cast.org, cast.agent, ticket.id, { body: 'my answer' }),
          assign(cast.org, cast.manager, ticket.id, cast.agent2.membershipId),
        ]);
        expect(assigned.status).toBe(200);
        expect([201, 403]).toContain(replied.status);
        const stored = await row(cast.org, ticket.id);
        expect(stored.assigneeId).toBe(cast.agent2.membershipId);
        const staffMessages = (await thread(cast.org, ticket.id)).filter((m) => m.author === 'staff');
        const events = (await trail(cast.org, ticket.id)).slice(before);
        const added = events.filter((e) => e.action === 'ticket.message_added');
        if (replied.status === 201) {
          // The reply won the lock: stored, with its status change, then the ticket moved on.
          expect(staffMessages).toHaveLength(1);
          expect(added).toHaveLength(1);
          expect(stored.status).toBe('pending_customer');
          expect(stored.firstResponseAt).not.toBeNull();
        } else {
          // The reassignment won: the Agent no longer holds it, so no message and no trace.
          expect(staffMessages).toHaveLength(0);
          expect(added).toHaveLength(0);
          expect(stored.status).toBe('in_progress');
          expect(stored.firstResponseAt).toBeNull();
        }
        expect(events.filter((e) => e.action === 'ticket.assigned')).toHaveLength(1);
      }
    });

    it('a note and a resolve at once: both succeed, the note is stored and the ticket ends resolved', async () => {
      const cast = await createCast();
      for (let round = 0; round < ROUNDS; round += 1) {
        const ticket = await heldTicket(cast, cast.agent);
        const before = await trailLength(cast.org, ticket.id);
        const [noted, resolved] = await Promise.all([
          note(cast.org, cast.agent2, ticket.id, { body: 'side note' }),
          resolveTicket(cast.org, cast.manager, ticket.id),
        ]);
        expect(noted.status).toBe(201);
        expect(resolved.status).toBe(200);
        const stored = await row(cast.org, ticket.id);
        expect(stored.status).toBe('resolved');
        expect(stored.firstResponseAt).toBeNull();
        expect((await thread(cast.org, ticket.id)).filter((m) => m.visibility === 'internal')).toHaveLength(1);
        const events = (await trail(cast.org, ticket.id)).slice(before);
        expect(actionsOf(events)).toEqual(['ticket.message_added', 'ticket.status_changed']);
        expect(events.find((e) => e.action === 'ticket.status_changed')).toMatchObject({
          before: { status: 'in_progress' },
          after: { status: 'resolved' },
        });
      }
    });

    it('a note and a reassignment at once: both succeed, the note is stored and the new assignee holds the ticket', async () => {
      const cast = await createCast();
      for (let round = 0; round < ROUNDS; round += 1) {
        const ticket = await heldTicket(cast, cast.agent);
        const before = await trailLength(cast.org, ticket.id);
        const [noted, assigned] = await Promise.all([
          note(cast.org, cast.agent, ticket.id, { body: 'side note' }),
          assign(cast.org, cast.manager, ticket.id, cast.agent2.membershipId),
        ]);
        expect(noted.status).toBe(201);
        expect(assigned.status).toBe(200);
        const stored = await row(cast.org, ticket.id);
        expect(stored.assigneeId).toBe(cast.agent2.membershipId);
        expect(stored.status).toBe('in_progress');
        expect((await thread(cast.org, ticket.id)).filter((m) => m.visibility === 'internal')).toHaveLength(1);
        expect(actionsOf((await trail(cast.org, ticket.id)).slice(before))).toEqual(['ticket.assigned', 'ticket.message_added']);
      }
    });
  });
});
