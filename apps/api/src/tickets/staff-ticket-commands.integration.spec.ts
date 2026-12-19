// The staff ticket commands through HTTP (M3-5a): claim, assign, unassign, resolve.
// PRD §3.3 (permission matrix), §4.1 (L2, L5, L8), TKT-3, TKT-4, INV-2, INV-5, TEN-7, TEN-11,
// AUTH-1; ARCHITECTURE §7.3. The InMemoryAuthProvider stands in for Supabase Auth; sessions,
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
const ALREADY_ASSIGNED = 'This ticket is already assigned';
const ALREADY_ASSIGNED_BODY = { statusCode: 403, message: ALREADY_ASSIGNED, error: 'Forbidden' };
const BAD_ASSIGNEE = 'That member cannot be assigned';
const SUBJECT_MARKER = 'SUBJECT-MARKER-5c2e7a';
const BODY_MARKER = 'BODY-MARKER-91d4b8';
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

type Command = 'claim' | 'assign' | 'unassign' | 'resolve';
type Status = 'open' | 'in_progress' | 'pending_customer' | 'resolved';

interface Session {
  readonly userId: string;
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
  reference: string;
  status: string;
  escalated: boolean;
  assignment: string;
  resolvedAt: string | null;
  updatedAt: string;
}
interface AuditRow {
  action: string;
  actor: string | null;
  actorType: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string;
}

describe.skipIf(!databaseUrl && !inCi)('staff ticket commands API (integration, needs DATABASE_URL)', () => {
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
    return { userId: response.body.user.id, cookie, csrfToken: response.body.csrfToken };
  }

  const freshUser = () => signIn(`m3-5a-${randomUUID()}@example.test`);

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

  function command(org: Org, who: Session | null, ticketId: string, name: Command, body?: unknown, overrides?: Overrides) {
    return post(`${staffPath(org.slug)}/${ticketId}/${name}`, who, body, overrides);
  }
  const claim = (org: Org, who: Session, ticketId: string) => command(org, who, ticketId, 'claim');
  const assign = (org: Org, who: Session, ticketId: string, assigneeId: string) =>
    command(org, who, ticketId, 'assign', { assigneeId });
  const unassign = (org: Org, who: Session, ticketId: string) => command(org, who, ticketId, 'unassign');
  const resolveTicket = (org: Org, who: Session, ticketId: string) => command(org, who, ticketId, 'resolve');

  async function createOrg(): Promise<Org> {
    const admin = await freshUser();
    const slug = `m3-5a-${randomUUID().slice(0, 8)}`;
    const response = await post('/api/v1/organizations', admin, { name: 'Commands test', slug }).expect(201);
    const found = await withUserContext(database!, { userId: admin.userId }, (tx) => findActiveMembershipBySlug(tx, slug));
    return { id: response.body.organization.id as string, slug, admin: { ...admin, membershipId: found!.membership.id } };
  }

  async function addStaff(org: Org, role: 'manager' | 'agent', status?: 'deactivated'): Promise<Member> {
    const session = await freshUser();
    const membershipId = await addMemberForTest(database!, {
      organizationId: org.id,
      userId: session.userId,
      role,
      ...(status ? { status } : {}),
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

  async function newTicket(org: Org, customer: Session, subject = 'Printer on fire', body = 'It is on fire.'): Promise<TicketView> {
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
        `select action, actor_user_id::text as actor, actor_type::text as actor_type, "before"::text as before_text,
                "after"::text as after_text, coalesce(ip::text, '') as ip
           from resolveai.audit_events where target_id = '${ticketId}' order by occurred_at, id`,
      );
      return (result.rows as Record<string, string | null>[]).map((r) => ({
        action: r.action!,
        actor: r.actor ?? null,
        actorType: r.actor_type!,
        before: r.before_text ? (JSON.parse(r.before_text) as Record<string, unknown>) : null,
        after: r.after_text ? (JSON.parse(r.after_text) as Record<string, unknown>) : null,
        ip: r.ip ?? '',
      }));
    });
  }
  const actionsSince = async (org: Org, ticketId: string, count: number) =>
    (await trail(org, ticketId))
      .slice(count)
      .map((event) => event.action)
      .sort();
  const trailLength = async (org: Org, ticketId: string) => (await trail(org, ticketId)).length;

  async function detail(org: Org, who: Session, ticketId: string): Promise<TicketView> {
    return (await get(`${staffPath(org.slug)}/${ticketId}`, who).expect(200)).body.ticket as TicketView;
  }

  // --- claim (self-assign) --------------------------------------------------------------------

  describe('POST /tickets/:ticketId/claim (TKT-4, L2)', () => {
    it('an Agent takes an open ticket: 200 with exactly the detail ticket, in_progress, assigned to them', async () => {
      const { org, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const response = await claim(org, agent, ticket.id).expect(200);
      expect(Object.keys(response.body)).toEqual(['ticket']);
      expect(Object.keys(response.body.ticket).sort()).toEqual(DETAIL_TICKET_KEYS);
      expect(response.body.ticket).toMatchObject({ id: ticket.id, status: 'in_progress', assignment: 'you', escalated: false });
      expect((await row(org, ticket.id)).assigneeId).toBe(agent.membershipId);
      expect((await row(org, ticket.id)).status).toBe('in_progress');
    });

    it('writes ticket.assigned and ticket.status_changed (open to in_progress) with the caller as actor and an IP', async () => {
      const { org, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await claim(org, agent, ticket.id).expect(200);
      const events = (await trail(org, ticket.id)).slice(1); // the first one is ticket.created
      expect(events.map((event) => event.action).sort()).toEqual(['ticket.assigned', 'ticket.status_changed']);
      const assigned = events.find((event) => event.action === 'ticket.assigned')!;
      expect(assigned).toMatchObject({
        actor: agent.userId,
        actorType: 'user',
        before: { assigneeId: null },
        after: { assigneeId: agent.membershipId },
      });
      expect(events.find((event) => event.action === 'ticket.status_changed')).toMatchObject({
        before: { status: 'open' },
        after: { status: 'in_progress' },
      });
      for (const event of events) expect(event.ip).not.toBe('');
    });

    it('the caller sees the ticket as `you`, anyone else as `other`', async () => {
      const { org, agent, agent2, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await claim(org, agent, ticket.id).expect(200);
      expect((await detail(org, agent, ticket.id)).assignment).toBe('you');
      expect((await detail(org, agent2, ticket.id)).assignment).toBe('other');
    });

    it('a resolved, unassigned ticket can be claimed and stays resolved, with the same resolved time (interpretation)', async () => {
      const { org, admin, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await setState(org, ticket.id, 'in_progress', admin.membershipId);
      await resolveTicket(org, admin, ticket.id).expect(200);
      await unassign(org, admin, ticket.id).expect(200); // resolved, now with no assignee
      const before = await row(org, ticket.id);
      expect(before).toMatchObject({ status: 'resolved', assigneeId: null });
      const response = await claim(org, agent, ticket.id).expect(200);
      expect(response.body.ticket).toMatchObject({ status: 'resolved', assignment: 'you' });
      const after = await row(org, ticket.id);
      expect(after.resolvedAt).toEqual(before.resolvedAt);
    });

    it('anyone who loses (the ticket already has an assignee) gets 403 with the same message, nothing is written', async () => {
      const { org, admin, manager, agent, agent2, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await claim(org, agent, ticket.id).expect(200);
      const count = await trailLength(org, ticket.id);
      for (const who of [agent2, manager, admin, agent /* the holder retrying */]) {
        const response = await claim(org, who, ticket.id);
        expect(response.status).toBe(403);
        expect(response.body).toEqual(ALREADY_ASSIGNED_BODY);
      }
      expect((await row(org, ticket.id)).assigneeId).toBe(agent.membershipId);
      expect(await trailLength(org, ticket.id)).toBe(count);
    });
  });

  // --- assign ---------------------------------------------------------------------------------

  describe('POST /tickets/:ticketId/assign (TKT-4, INV-2, L2)', () => {
    it('a Manager assigns an open ticket to an Agent: in_progress, with both audit events', async () => {
      const { org, manager, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const response = await assign(org, manager, ticket.id, agent.membershipId).expect(200);
      expect(Object.keys(response.body.ticket).sort()).toEqual(DETAIL_TICKET_KEYS);
      expect(response.body.ticket).toMatchObject({ status: 'in_progress', assignment: 'other' });
      expect(await actionsSince(org, ticket.id, 1)).toEqual(['ticket.assigned', 'ticket.status_changed']);
      const assigned = (await trail(org, ticket.id)).find((event) => event.action === 'ticket.assigned')!;
      expect(assigned).toMatchObject({ actor: manager.userId, before: { assigneeId: null }, after: { assigneeId: agent.membershipId } });
      expect((await detail(org, agent, ticket.id)).assignment).toBe('you');
    });

    it('reassigning writes one ticket.assigned (old and new assignee) and no status change', async () => {
      const { org, admin, agent, agent2, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await assign(org, admin, ticket.id, agent.membershipId).expect(200);
      const count = await trailLength(org, ticket.id);
      const response = await assign(org, admin, ticket.id, agent2.membershipId).expect(200);
      expect(response.body.ticket.status).toBe('in_progress');
      expect(await actionsSince(org, ticket.id, count)).toEqual(['ticket.assigned']);
      const last = (await trail(org, ticket.id)).at(-1)!;
      expect(last).toMatchObject({ before: { assigneeId: agent.membershipId }, after: { assigneeId: agent2.membershipId } });
    });

    it.each(['pending_customer', 'resolved'] as const)('assigning a %s ticket keeps its status (resolved keeps its resolved time)', async (status) => {
      const { org, admin, manager, agent, agent2, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await setState(org, ticket.id, 'in_progress', agent.membershipId);
      if (status === 'pending_customer') await setState(org, ticket.id, 'pending_customer', agent.membershipId);
      else await resolveTicket(org, admin, ticket.id).expect(200);
      const before = await row(org, ticket.id);
      const response = await assign(org, manager, ticket.id, agent2.membershipId).expect(200);
      expect(response.body.ticket.status).toBe(status);
      const after = await row(org, ticket.id);
      expect(after.assigneeId).toBe(agent2.membershipId);
      expect(after.resolvedAt).toEqual(before.resolvedAt);
    });

    it('may target an Admin, a Manager (including themself) or an Agent', async () => {
      const { org, admin, manager, agent, customer } = await createCast();
      for (const target of [admin, manager, agent]) {
        const ticket = await newTicket(org, customer);
        await assign(org, manager, ticket.id, target.membershipId).expect(200);
        expect((await row(org, ticket.id)).assigneeId).toBe(target.membershipId);
      }
    });

    it('the current assignee again is 422 (nothing to change) and writes nothing', async () => {
      const { org, manager, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await assign(org, manager, ticket.id, agent.membershipId).expect(200);
      const count = await trailLength(org, ticket.id);
      const response = await assign(org, manager, ticket.id, agent.membershipId);
      expect(response.status).toBe(422);
      expect(await trailLength(org, ticket.id)).toBe(count);
    });

    it('INV-2: a target who is not an active staff member of this organization is 422, and every cause reads alike', async () => {
      const { org, manager, customer } = await createCast();
      const elsewhere = await createCast();
      const deactivated = await addStaff(org, 'agent', 'deactivated');
      const ticket = await newTicket(org, customer);
      const count = await trailLength(org, ticket.id);
      const targets: [string, string][] = [
        ['a customer (another customer)', (await addCustomer(org)).membershipId],
        ['the ticket requester', customer.membershipId],
        ['a deactivated agent', deactivated.membershipId],
        ["another organization's agent", elsewhere.agent.membershipId],
        ["another organization's admin", elsewhere.admin.membershipId],
        ['an unknown membership', randomUUID()],
      ];
      const bodies: unknown[] = [];
      for (const [name, assigneeId] of targets) {
        const response = await assign(org, manager, ticket.id, assigneeId);
        expect(response.status, name).toBe(422);
        expect(response.body.message, name).toBe(BAD_ASSIGNEE);
        bodies.push(response.body);
      }
      expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
      expect(await trailLength(org, ticket.id)).toBe(count);
      expect((await row(org, ticket.id)).assigneeId).toBeNull();
    });

    it.each([
      ['no body', undefined],
      ['an empty object', {}],
      ['a null assignee', { assigneeId: null }],
      ['a reference number', { assigneeId: 'RAI-1' }],
      ['a malformed ID', { assigneeId: 'not-a-uuid' }],
      ['an array', [randomUUID()]],
      ['a status riding along', { assigneeId: randomUUID(), status: 'resolved' }],
      ['an escalation flag riding along', { assigneeId: randomUUID(), escalated: false }],
    ])('rejects %s with 422 and writes nothing', async (_name, body) => {
      const { org, manager, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const response = await command(org, manager, ticket.id, 'assign', body);
      expect(response.status).toBe(422);
      expect(await trailLength(org, ticket.id)).toBe(1);
    });

    it('an Agent is 403 whatever the target, so a member ID cannot be probed', async () => {
      const { org, agent, agent2, customer } = await createCast();
      const elsewhere = await createCast();
      const ticket = await newTicket(org, customer);
      const bodies = [];
      for (const assigneeId of [agent2.membershipId, customer.membershipId, elsewhere.agent.membershipId, randomUUID()]) {
        const response = await assign(org, agent, ticket.id, assigneeId);
        expect(response.status).toBe(403);
        bodies.push(response.body);
      }
      expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
      expect(await trailLength(org, ticket.id)).toBe(1);
    });

    it('an unknown ticket is 404 before a bad assignee is 422', async () => {
      const { org, manager } = await createCast();
      const response = await assign(org, manager, randomUUID(), randomUUID());
      expect(response.status).toBe(404);
      expect(response.body).toEqual(NOT_FOUND);
    });
  });

  // --- unassign -------------------------------------------------------------------------------

  describe('POST /tickets/:ticketId/unassign (TKT-4, L8)', () => {
    it.each(['in_progress', 'pending_customer'] as const)('the assignee unassigns themself from a %s ticket: back to open (L8)', async (status) => {
      const { org, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await setState(org, ticket.id, status, agent.membershipId);
      const count = await trailLength(org, ticket.id);
      const response = await unassign(org, agent, ticket.id).expect(200);
      expect(response.body.ticket).toMatchObject({ status: 'open', assignment: 'unassigned' });
      expect(await actionsSince(org, ticket.id, count)).toEqual(['ticket.status_changed', 'ticket.unassigned']);
      const removed = (await trail(org, ticket.id)).find((event) => event.action === 'ticket.unassigned')!;
      expect(removed).toMatchObject({ actor: agent.userId, before: { assigneeId: agent.membershipId }, after: { assigneeId: null } });
    });

    it('a resolved ticket stays resolved when its assignee is removed: only ticket.unassigned is written', async () => {
      const { org, admin, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await setState(org, ticket.id, 'in_progress', agent.membershipId);
      await resolveTicket(org, admin, ticket.id).expect(200);
      const count = await trailLength(org, ticket.id);
      const response = await unassign(org, agent, ticket.id).expect(200);
      expect(response.body.ticket).toMatchObject({ status: 'resolved', assignment: 'unassigned' });
      expect(await actionsSince(org, ticket.id, count)).toEqual(['ticket.unassigned']);
    });

    it("an Agent cannot remove someone else's assignment (403); a Manager and an Admin can (interpretation)", async () => {
      const { org, admin, manager, agent, agent2, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await setState(org, ticket.id, 'in_progress', agent.membershipId);
      expect((await unassign(org, agent2, ticket.id)).status).toBe(403);
      expect((await row(org, ticket.id)).assigneeId).toBe(agent.membershipId);
      await unassign(org, manager, ticket.id).expect(200);
      await setState(org, ticket.id, 'in_progress', agent.membershipId);
      await unassign(org, admin, ticket.id).expect(200);
    });

    it('an unassigned ticket is 422 for everyone, and writes nothing', async () => {
      const { org, manager, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      for (const who of [agent, manager]) expect((await unassign(org, who, ticket.id)).status).toBe(422);
      expect(await trailLength(org, ticket.id)).toBe(1);
    });
  });

  // --- resolve --------------------------------------------------------------------------------

  describe('POST /tickets/:ticketId/resolve (TKT-3, L5, INV-5)', () => {
    it.each(['in_progress', 'pending_customer'] as const)('the assigned Agent resolves a %s ticket: resolved, with a resolved time', async (status) => {
      const { org, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await setState(org, ticket.id, status, agent.membershipId);
      const before = await row(org, ticket.id);
      const count = await trailLength(org, ticket.id);
      const response = await resolveTicket(org, agent, ticket.id).expect(200);
      expect(Object.keys(response.body.ticket).sort()).toEqual(DETAIL_TICKET_KEYS);
      expect(response.body.ticket).toMatchObject({ status: 'resolved', assignment: 'you', escalated: false });
      expect(response.body.ticket.resolvedAt).toEqual(expect.any(String));
      expect(response.body.ticket.firstResponseAt).toBeNull();
      const after = await row(org, ticket.id);
      expect(after.status).toBe('resolved');
      expect(after.resolvedAt).not.toBeNull();
      expect(after.assigneeId).toBe(agent.membershipId); // resolving keeps the assignee
      expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      expect(await actionsSince(org, ticket.id, count)).toEqual(['ticket.status_changed']);
      const event = (await trail(org, ticket.id)).at(-1)!;
      expect(event).toMatchObject({ actor: agent.userId, before: { status }, after: { status: 'resolved' } });
    });

    it('a Manager resolves a ticket assigned to someone else', async () => {
      const { org, manager, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await setState(org, ticket.id, 'in_progress', agent.membershipId);
      const response = await resolveTicket(org, manager, ticket.id).expect(200);
      expect(response.body.ticket).toMatchObject({ status: 'resolved', assignment: 'other' });
    });

    it('an Agent who is not the assignee is 403 (permission is decided before the ticket state)', async () => {
      const { org, agent, agent2, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      expect((await resolveTicket(org, agent, ticket.id)).status).toBe(403); // open, unassigned
      await setState(org, ticket.id, 'in_progress', agent2.membershipId);
      expect((await resolveTicket(org, agent, ticket.id)).status).toBe(403); // assigned to another
      expect((await row(org, ticket.id)).status).toBe('in_progress');
    });

    it('an open ticket (Manager) and an already resolved ticket are 422', async () => {
      const { org, admin, manager, agent, customer } = await createCast();
      const open = await newTicket(org, customer);
      expect((await resolveTicket(org, manager, open.id)).status).toBe(422);
      const done = await newTicket(org, customer);
      await setState(org, done.id, 'in_progress', agent.membershipId);
      await resolveTicket(org, admin, done.id).expect(200);
      expect((await resolveTicket(org, admin, done.id)).status).toBe(422);
      expect((await resolveTicket(org, agent, done.id)).status).toBe(422); // assigned, so permitted, but not resolvable again
    });

    describe('INV-5: an escalated ticket is resolved by a Manager or an Admin only', () => {
      it('the assigned Agent is 403, and another Agent too: nothing changes', async () => {
        const { org, agent, agent2, customer } = await createCast();
        const ticket = await newTicket(org, customer);
        await setState(org, ticket.id, 'in_progress', agent.membershipId);
        await escalate(org, ticket.id);
        const count = await trailLength(org, ticket.id);
        for (const who of [agent, agent2]) expect((await resolveTicket(org, who, ticket.id)).status).toBe(403);
        const stored = await row(org, ticket.id);
        expect(stored).toMatchObject({ status: 'in_progress', escalated: true });
        expect(await trailLength(org, ticket.id)).toBe(count);
      });

      it.each(['manager', 'admin'] as const)('a %s resolves it: the flag is cleared and both events name the actor', async (role) => {
        const cast = await createCast();
        const { org, agent, customer } = cast;
        const who = cast[role];
        const ticket = await newTicket(org, customer);
        await setState(org, ticket.id, 'in_progress', agent.membershipId);
        await escalate(org, ticket.id);
        const count = await trailLength(org, ticket.id);
        const response = await resolveTicket(org, who, ticket.id).expect(200);
        expect(response.body.ticket).toMatchObject({ status: 'resolved', escalated: false });
        expect(await row(org, ticket.id)).toMatchObject({ status: 'resolved', escalated: false });
        expect(await actionsSince(org, ticket.id, count)).toEqual(['ticket.escalation_cleared', 'ticket.status_changed']);
        const cleared = (await trail(org, ticket.id)).find((event) => event.action === 'ticket.escalation_cleared')!;
        expect(cleared).toMatchObject({ actor: who.userId, before: { escalated: true }, after: { escalated: false } });
      });

      it('the same ticket, not escalated, is resolved by its assigned Agent', async () => {
        const { org, agent, customer } = await createCast();
        const ticket = await newTicket(org, customer);
        await setState(org, ticket.id, 'in_progress', agent.membershipId);
        await resolveTicket(org, agent, ticket.id).expect(200);
      });
    });

    it('a customer reply reopens a resolved ticket and clears the resolved time: L6 with an assignee, L7 without', async () => {
      const { org, admin, agent, customer } = await createCast();
      const withAssignee = await newTicket(org, customer);
      await setState(org, withAssignee.id, 'in_progress', agent.membershipId);
      await resolveTicket(org, admin, withAssignee.id).expect(200);
      expect((await detail(org, admin, withAssignee.id)).resolvedAt).toEqual(expect.any(String));
      await post(`${portalPath(org.slug)}/${withAssignee.id}/messages`, customer, { body: 'Still broken.' }).expect(201);
      expect(await detail(org, admin, withAssignee.id)).toMatchObject({ status: 'in_progress', resolvedAt: null });

      const withoutAssignee = await newTicket(org, customer);
      await setState(org, withoutAssignee.id, 'in_progress', agent.membershipId);
      await resolveTicket(org, admin, withoutAssignee.id).expect(200);
      await unassign(org, admin, withoutAssignee.id).expect(200);
      await post(`${portalPath(org.slug)}/${withoutAssignee.id}/messages`, customer, { body: 'Still broken.' }).expect(201);
      expect(await detail(org, admin, withoutAssignee.id)).toMatchObject({ status: 'open', resolvedAt: null, assignment: 'unassigned' });
    });
  });

  // --- Audit events carry IDs only ------------------------------------------------------------

  describe('audit events (TKT-3, TKT-4, AUD-2, DATA-2)', () => {
    it('hold only IDs, statuses and flags: no subject, body or email, whatever the command', async () => {
      const { org, admin, manager, agent, agent2, customer } = await createCast();
      const ticket = await newTicket(org, customer, `Printer ${SUBJECT_MARKER}`, `It burns ${BODY_MARKER}`);
      await claim(org, agent, ticket.id).expect(200);
      await unassign(org, agent, ticket.id).expect(200);
      await assign(org, manager, ticket.id, agent2.membershipId).expect(200);
      await escalate(org, ticket.id);
      await resolveTicket(org, manager, ticket.id).expect(200);
      await assign(org, admin, ticket.id, agent.membershipId).expect(200);

      const events = await trail(org, ticket.id);
      expect(events.length).toBeGreaterThanOrEqual(10);
      const allowedKeys = new Set(['assigneeId', 'status', 'escalated']);
      for (const event of events.slice(1)) {
        expect(event.actorType).toBe('user');
        expect(event.actor).toMatch(UUID);
        for (const part of [event.before, event.after]) {
          for (const [key, value] of Object.entries(part ?? {})) {
            expect(allowedKeys.has(key), `${event.action}: ${key}`).toBe(true);
            expect(['string', 'boolean'].includes(typeof value) || value === null).toBe(true);
          }
        }
      }
      const text = JSON.stringify(events);
      expect(text).not.toContain(SUBJECT_MARKER);
      expect(text).not.toContain(BODY_MARKER);
      expect(text).not.toContain('@');
      expect(text).not.toContain('example.test');
    });
  });

  // --- Races ----------------------------------------------------------------------------------

  describe('concurrent commands', () => {
    it('four Agents claim one unassigned ticket at once: exactly one wins (three rounds, three tickets)', async () => {
      const org = await createOrg();
      const customer = await addCustomer(org);
      const agents = await Promise.all([1, 2, 3, 4].map(() => addStaff(org, 'agent')));
      for (let round = 0; round < 3; round += 1) {
        const ticket = await newTicket(org, customer, `Race ${round}`);
        const responses = await Promise.all(agents.map((agent) => claim(org, agent, ticket.id)));
        const winners = responses.flatMap((response, index) => (response.status === 200 ? [index] : []));
        expect(winners, `round ${round}: statuses ${responses.map((r) => r.status).join(',')}`).toHaveLength(1);
        for (const response of responses.filter((r) => r.status !== 200)) {
          expect(response.status).toBe(403);
          expect(response.body).toEqual(ALREADY_ASSIGNED_BODY);
        }
        const stored = await row(org, ticket.id);
        expect(stored.assigneeId).toBe(agents[winners[0]!]!.membershipId);
        expect(stored.status).toBe('in_progress');
        // One assignment and one status change in the trail: no loser wrote anything.
        expect(await actionsSince(org, ticket.id, 1)).toEqual(['ticket.assigned', 'ticket.status_changed']);
      }
    });

    it('a Manager and an Agent claim at once: one winner, the other gets 403 (a Manager is refused too)', async () => {
      const { org, manager, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const responses = await Promise.all([claim(org, manager, ticket.id), claim(org, agent, ticket.id)]);
      expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 403]);
      expect(await actionsSince(org, ticket.id, 1)).toEqual(['ticket.assigned', 'ticket.status_changed']);
    });

    it('two Managers assign the same target at once: one 200 and one 422 (the second finds nothing to change)', async () => {
      const { org, admin, manager, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const responses = await Promise.all([
        assign(org, manager, ticket.id, agent.membershipId),
        assign(org, admin, ticket.id, agent.membershipId),
      ]);
      expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 422]);
      expect((await row(org, ticket.id)).assigneeId).toBe(agent.membershipId);
      expect(await actionsSince(org, ticket.id, 1)).toEqual(['ticket.assigned', 'ticket.status_changed']);
    });

    it('a claim and a Manager assign at once: the ticket always ends with the Manager\'s choice and the trail matches', async () => {
      for (let round = 0; round < 3; round += 1) {
        const { org, manager, agent, agent2, customer } = await createCast();
        const ticket = await newTicket(org, customer);
        const [claimed, assigned] = await Promise.all([
          claim(org, agent, ticket.id),
          assign(org, manager, ticket.id, agent2.membershipId),
        ]);
        expect(assigned.status).toBe(200);
        expect([200, 403]).toContain(claimed.status);
        expect((await row(org, ticket.id)).assigneeId).toBe(agent2.membershipId);
        const expected =
          claimed.status === 200
            ? ['ticket.assigned', 'ticket.assigned', 'ticket.status_changed'] // claimed first, then reassigned
            : ['ticket.assigned', 'ticket.status_changed'];
        expect(await actionsSince(org, ticket.id, 1), `round ${round}`).toEqual(expected);
      }
    });

    it('resolve and unassign at once: always a consistent ticket, whichever goes first', async () => {
      for (let round = 0; round < 4; round += 1) {
        const { org, manager, agent, customer } = await createCast();
        const ticket = await newTicket(org, customer);
        await setState(org, ticket.id, 'in_progress', agent.membershipId);
        const count = await trailLength(org, ticket.id);
        const [resolved, unassigned] = await Promise.all([
          resolveTicket(org, manager, ticket.id),
          unassign(org, agent, ticket.id),
        ]);
        expect(unassigned.status, `round ${round}`).toBe(200);
        expect([200, 422]).toContain(resolved.status);
        const stored = await row(org, ticket.id);
        expect(stored.assigneeId).toBeNull();
        if (resolved.status === 200) {
          expect(stored.status).toBe('resolved');
          expect(stored.resolvedAt).not.toBeNull();
          expect(await actionsSince(org, ticket.id, count)).toEqual(['ticket.status_changed', 'ticket.unassigned']);
        } else {
          expect(stored.status).toBe('open');
          expect(stored.resolvedAt).toBeNull();
          expect(await actionsSince(org, ticket.id, count)).toEqual(['ticket.status_changed', 'ticket.unassigned']);
        }
      }
    });
  });

  // --- TEN-11: the write cells of the permission matrix ----------------------------------------

  describe('TEN-11: allowed and denied per role (PRD §3.3)', () => {
    type Role = 'admin' | 'manager' | 'agent' | 'customer';
    interface Cell {
      readonly name: string;
      readonly command: Command;
      /** Prepares one ticket for `caller` and returns what to send; `other` is an Agent who is not the caller. */
      readonly prepare: (cast: Cast, caller: Member, other: Member) => Promise<{ ticketId: string; body?: unknown }>;
      readonly expected: Record<Role, number>;
    }

    const assignedTo = async (cast: Cast, assignee: Member, escalated = false) => {
      const ticket = await newTicket(cast.org, cast.customer);
      await setState(cast.org, ticket.id, 'in_progress', assignee.membershipId);
      if (escalated) await escalate(cast.org, ticket.id);
      return { ticketId: ticket.id };
    };

    const cells: Cell[] = [
      {
        name: 'Self-assign an unassigned ticket',
        command: 'claim',
        prepare: async (cast) => ({ ticketId: (await newTicket(cast.org, cast.customer)).id }),
        expected: { admin: 200, manager: 200, agent: 200, customer: 403 },
      },
      {
        name: 'Assign or reassign any ticket',
        command: 'assign',
        prepare: async (cast, _caller, other) => ({
          ticketId: (await newTicket(cast.org, cast.customer)).id,
          body: { assigneeId: other.membershipId },
        }),
        expected: { admin: 200, manager: 200, agent: 403, customer: 403 },
      },
      {
        name: 'Unassign self',
        command: 'unassign',
        prepare: (cast, caller, other) => assignedTo(cast, caller.membershipId === cast.customer.membershipId ? other : caller),
        expected: { admin: 200, manager: 200, agent: 200, customer: 403 },
      },
      {
        name: "Unassign someone else's ticket (interpretation: Manager+)",
        command: 'unassign',
        prepare: (cast, _caller, other) => assignedTo(cast, other),
        expected: { admin: 200, manager: 200, agent: 403, customer: 403 },
      },
      {
        name: 'Change status (resolve) on a ticket assigned to the caller',
        command: 'resolve',
        prepare: (cast, caller, other) => assignedTo(cast, caller.membershipId === cast.customer.membershipId ? other : caller),
        expected: { admin: 200, manager: 200, agent: 200, customer: 403 },
      },
      {
        name: 'Change status (resolve) on a ticket assigned to someone else (Agent: assigned only)',
        command: 'resolve',
        prepare: (cast, _caller, other) => assignedTo(cast, other),
        expected: { admin: 200, manager: 200, agent: 403, customer: 403 },
      },
      {
        name: 'Resolve an escalated ticket assigned to the caller (Manager+ only)',
        command: 'resolve',
        prepare: (cast, caller, other) => assignedTo(cast, caller.membershipId === cast.customer.membershipId ? other : caller, true),
        expected: { admin: 200, manager: 200, agent: 403, customer: 403 },
      },
    ];

    describe.each(cells)('$name', (cell) => {
      it.each(['admin', 'manager', 'agent', 'customer'] as const)('%s', async (role) => {
        const cast = await createCast();
        const caller = cast[role];
        // `other` must be an Agent who is not the caller: agent2 unless the caller is that agent.
        const other = role === 'agent' ? cast.agent2 : cast.agent;
        const { ticketId, body } = await cell.prepare(cast, caller, other);
        const count = await trailLength(cast.org, ticketId);
        const response = await command(cast.org, caller, ticketId, cell.command, body);
        expect(response.status, `${cell.command} as ${role}`).toBe(cell.expected[role]);
        if (cell.expected[role] !== 200) {
          // A refusal writes nothing.
          expect(await trailLength(cast.org, ticketId)).toBe(count);
        } else {
          expect(await trailLength(cast.org, ticketId)).toBeGreaterThan(count);
        }
      });
    });
  });

  // --- TEN-7 and CSRF, route by route ----------------------------------------------------------

  describe('TEN-7: every route turns away everyone who is not active staff of the organization in the URL', () => {
    let home: Cast;
    let elsewhere: Cast;
    let homeTicket: TicketView;
    let elsewhereTicket: TicketView;
    let homeBefore: { count: number; row: TicketRecord };
    let elsewhereCount: number;

    beforeAll(async () => {
      home = await createCast();
      elsewhere = await createCast();
      homeTicket = await newTicket(home.org, home.customer, 'Home ticket');
      elsewhereTicket = await newTicket(elsewhere.org, elsewhere.customer, 'Elsewhere ticket');
      homeBefore = { count: await trailLength(home.org, homeTicket.id), row: await row(home.org, homeTicket.id) };
      elsewhereCount = await trailLength(elsewhere.org, elsewhereTicket.id);
    });

    interface RouteCase {
      readonly name: string;
      readonly send: (slug: string, ticketId: string, who: Session | null, overrides?: Overrides) => ReturnType<typeof post>;
    }
    const routes: RouteCase[] = [
      {
        name: 'POST /claim',
        send: (slug, id, who, overrides) => post(`${staffPath(slug)}/${id}/claim`, who, undefined, overrides),
      },
      {
        name: 'POST /assign',
        send: (slug, id, who, overrides) =>
          post(`${staffPath(slug)}/${id}/assign`, who, { assigneeId: home.agent.membershipId }, overrides),
      },
      {
        name: 'POST /unassign',
        send: (slug, id, who, overrides) => post(`${staffPath(slug)}/${id}/unassign`, who, undefined, overrides),
      },
      {
        name: 'POST /resolve',
        send: (slug, id, who, overrides) => post(`${staffPath(slug)}/${id}/resolve`, who, undefined, overrides),
      },
    ];

    describe.each(routes)('$name', ({ send }) => {
      it('is 401 without a session', async () => {
        expect((await send(home.org.slug, homeTicket.id, null)).status).toBe(401);
      });

      it('is 404 for an organization that does not exist, and for a malformed slug', async () => {
        for (const slug of ['no-such-org-zz', 'Bad_Slug', 'x', '-bad-', 'UPPER']) {
          const response = await send(slug, homeTicket.id, home.admin);
          expect(response.status, slug).toBe(404);
          expect(response.body, slug).toEqual(NOT_FOUND);
        }
      });

      it('is 404 for a signed-in user with no membership there', async () => {
        const response = await send(home.org.slug, homeTicket.id, await freshUser());
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });

      it("is 404 on another organization's URL for staff of this one only, the same as for a missing organization", async () => {
        for (const who of [home.admin, home.manager, home.agent]) {
          const response = await send(elsewhere.org.slug, elsewhereTicket.id, who);
          expect(response.status).toBe(404);
          expect(response.body).toEqual(NOT_FOUND);
        }
      });

      it('is 404 for a deactivated staff membership (fixture W in A), and for staff of another organization (fixture V)', async () => {
        const w = await signIn(`m3-5a-${randomUUID()}@example.test`, USER_W_AUTH_ID);
        const v = await signIn(`m3-5a-${randomUUID()}@example.test`, USER_V_AUTH_ID);
        for (const [who, slug] of [
          [w, ORG_A_SLUG],
          [v, home.org.slug],
          [v, ORG_A_SLUG],
        ] as const) {
          const response = await send(slug, homeTicket.id, who);
          expect(response.status, slug).toBe(404);
          expect(response.body, slug).toEqual(NOT_FOUND);
        }
      });

      it('is 403 for a customer: one of this organization, and a fixture customer (X) of A', async () => {
        expect((await send(home.org.slug, homeTicket.id, home.customer)).status).toBe(403);
        const x = await signIn(`m3-5a-${randomUUID()}@example.test`, USER_X_AUTH_ID);
        expect((await send(ORG_A_SLUG, homeTicket.id, x)).status).toBe(403);
        expect((await send(ORG_B_SLUG, homeTicket.id, x)).status).toBe(403);
      });

      it("another organization's ticket ID through this organization is 404, the same as an unknown ID", async () => {
        const wrong = await send(home.org.slug, elsewhereTicket.id, home.admin);
        const unknown = await send(home.org.slug, randomUUID(), home.admin);
        expect(wrong.status).toBe(404);
        expect(wrong.body).toEqual(NOT_FOUND);
        expect(unknown.body).toEqual(NOT_FOUND);
      });

      it('a ticket ID that is not a UUID is 404', async () => {
        for (const id of ['RAI-1', 'rai-1', '1', '0', '-1', 'junk', 'x'.repeat(200)]) {
          const response = await send(home.org.slug, id, home.admin);
          expect(response.status, id).toBe(404);
          expect(response.body, id).toEqual(NOT_FOUND);
        }
      });

      it('CSRF: no session 401; no, wrong or foreign Origin or token 403; nothing is written', async () => {
        const cases: [string, Overrides, number][] = [
          ['no cookie', { cookie: null }, 401],
          ['no Origin', { origin: null }, 403],
          ['a wrong Origin', { origin: 'http://evil.localhost:5173' }, 403],
          ['no CSRF token', { csrf: null }, 403],
          ['a wrong CSRF token', { csrf: 'not-the-token' }, 403],
          ["another session's CSRF token", { csrf: home.agent.csrfToken }, 403],
        ];
        for (const [name, overrides, status] of cases) {
          const response = await send(home.org.slug, homeTicket.id, home.admin, overrides);
          expect(response.status, name).toBe(status);
        }
      });
    });

    it('a header, query or body naming another organization changes nothing', async () => {
      const response = await post(`${staffPath(home.org.slug)}/${elsewhereTicket.id}/claim`, home.agent)
        .set('X-Organization-Slug', elsewhere.org.slug)
        .set('X-Org-Id', elsewhere.org.id)
        .query({ orgSlug: elsewhere.org.slug, organizationId: elsewhere.org.id });
      expect(response.status).toBe(404);
      const assignResponse = await post(`${staffPath(home.org.slug)}/${homeTicket.id}/assign`, home.manager, {
        assigneeId: elsewhere.agent.membershipId,
      }).set('X-Organization-Slug', elsewhere.org.slug);
      expect(assignResponse.status).toBe(422);
    });

    it('after every refusal above, no ticket in either organization has changed and no event was written', async () => {
      expect(await trailLength(home.org, homeTicket.id)).toBe(homeBefore.count);
      expect(await row(home.org, homeTicket.id)).toEqual(homeBefore.row);
      expect(await trailLength(elsewhere.org, elsewhereTicket.id)).toBe(elsewhereCount);
      expect((await row(elsewhere.org, elsewhereTicket.id)).assigneeId).toBeNull();
    });
  });

  // --- The read side reflects the commands -------------------------------------------------------

  describe('the staff queues follow the commands (TKT-5)', () => {
    it('a claimed ticket leaves Unassigned and enters Mine; resolving moves it to the resolved filter', async () => {
      const { org, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const ids = async (who: Session, queue: string, status?: string) =>
        ((await get(staffPath(org.slug), who).query({ queue, ...(status ? { status } : {}) }).expect(200)).body.items as TicketView[]).map(
          (item) => item.id,
        );
      expect(await ids(agent, 'unassigned')).toEqual([ticket.id]);
      expect(await ids(agent, 'mine')).toEqual([]);
      await claim(org, agent, ticket.id).expect(200);
      expect(await ids(agent, 'unassigned')).toEqual([]);
      expect(await ids(agent, 'mine')).toEqual([ticket.id]);
      await resolveTicket(org, agent, ticket.id).expect(200);
      expect(await ids(agent, 'mine', 'in_progress')).toEqual([]);
      expect(await ids(agent, 'mine', 'resolved')).toEqual([ticket.id]);
    });
  });
});
