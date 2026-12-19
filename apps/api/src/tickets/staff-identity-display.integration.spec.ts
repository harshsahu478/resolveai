// Who is who, for staff (M3-5a-2): the email copy on memberships, the requester and assignee labels
// and GET /app/:orgSlug/assignees. PRD §3.3, TKT-3, TEN-7, TEN-11, AUTH-1, DATA-2/DATA-3.
// The InMemoryAuthProvider stands in for Supabase Auth (its token claims carry the account's
// email, like the real adapter); sessions, cookies, guards, repositories and the database are
// production code.
//
// resolveai_app has no DELETE and these requests commit, so the tests leave rows behind. They write
// only into organizations they create through the API. Fixture users V (an agent in B), W (a
// deactivated agent in A) and X (a customer in A) are only used to be turned away, before anything
// is read or written. DATABASE_URL (as resolveai_app) comes from the environment or apps/api/.env.
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  createDatabase,
  type Database,
  findActiveMembershipBySlug,
  type TenantTransaction,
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
const authConfig: AuthConfig = { webOrigin: WEB_ORIGIN, csrfSecret: Buffer.from('4e'.repeat(32), 'hex') };
const PASSWORD = 'correct horse battery staple';
const USER_V_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d2'; // fixture V: an agent in B
const USER_W_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d3'; // fixture W: a deactivated agent in A
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND = { statusCode: 404, message: 'Not Found' };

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
interface Assignee {
  id: string;
  role: string;
  email: string | null;
  isYou: boolean;
}

describe.skipIf(!databaseUrl && !inCi)('staff identity display (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  const provider = new InMemoryAuthProvider();

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 8 });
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
    // The sign-in answer never carries the email.
    expect(JSON.stringify(response.body)).not.toContain(email);
    const cookies = (response.headers['set-cookie'] as unknown as string[]).map((line) => line.split(';')[0]);
    const cookie = cookies.filter((pair) => pair.startsWith(ACCESS_COOKIE) || pair.startsWith(REFRESH_COOKIE)).join('; ');
    return { userId: response.body.user.id, email, cookie, csrfToken: response.body.csrfToken };
  }

  const freshEmail = (label: string) => `m3-5a-2-${label}-${randomUUID().slice(0, 8)}@example.test`;
  const freshUser = (label = 'user') => signIn(freshEmail(label));

  function get(path: string, session: Session | null) {
    const req = http().get(path);
    if (session) req.set('Cookie', session.cookie);
    return req;
  }

  function post(path: string, session: Session | null, body?: unknown) {
    const req = http().post(path).set('Origin', WEB_ORIGIN);
    if (session) req.set('Cookie', session.cookie).set('X-CSRF-Token', session.csrfToken);
    return body === undefined ? req : req.send(body as object);
  }

  const staffPath = (slug: string) => `/api/v1/app/${slug}/tickets`;
  const portalPath = (slug: string) => `/api/v1/portal/${slug}/tickets`;
  const assigneesPath = (slug: string) => `/api/v1/app/${slug}/assignees`;

  async function membershipOf(session: Session, slug: string): Promise<string> {
    const found = await withUserContext(database!, { userId: session.userId }, (tx) => findActiveMembershipBySlug(tx, slug));
    return found!.membership.id;
  }

  async function createOrg(label = 'admin'): Promise<Org> {
    const admin = await freshUser(label);
    const slug = `m3-5a2-${randomUUID().slice(0, 8)}`;
    const response = await post('/api/v1/organizations', admin, { name: 'Identity display test', slug }).expect(201);
    return { id: response.body.organization.id as string, slug, admin: { ...admin, membershipId: await membershipOf(admin, slug) } };
  }

  async function addStaff(
    org: Org,
    role: 'manager' | 'agent',
    options: { label?: string; status?: 'deactivated'; email?: string | null } = {},
  ): Promise<Member> {
    const session = await freshUser(options.label ?? role);
    const membershipId = await addMemberForTest(database!, {
      organizationId: org.id,
      userId: session.userId,
      role,
      ...(options.status ? { status: options.status } : {}),
      // By default the membership carries the account's email, like a real creation path would;
      // `null` leaves it unset, like a membership created before the column existed.
      ...(options.email === null ? {} : { email: options.email ?? session.email }),
    });
    return { ...session, membershipId };
  }

  async function addCustomer(org: Org, label = 'customer'): Promise<Member> {
    const session = await freshUser(label);
    await post(`/api/v1/portal/${org.slug}/registration`, session).expect(201);
    return { ...session, membershipId: await membershipOf(session, org.slug) };
  }

  const asAdmin = <T>(org: Org, work: (tx: TenantTransaction) => Promise<T>) =>
    withOrganizationContext(database!, { organizationId: org.id, userId: org.admin.userId }, (tx) => work(tx));

  async function storedEmail(org: Org, membershipId: string): Promise<string | null> {
    expect(membershipId).toMatch(UUID); // interpolated below: only a UUID may get this far
    return asAdmin(org, async (tx) => {
      const result = await tx.execute(`select email from resolveai.memberships where id = '${membershipId}'`);
      return (result.rows[0] as { email: string | null }).email;
    });
  }

  /** Audit rows of this organization with an `@` anywhere in them (a row is cast to text whole). */
  async function auditRowsWithAnAt(org: Org): Promise<number> {
    return asAdmin(org, async (tx) => {
      const result = await tx.execute(`select count(*)::int as n from resolveai.audit_events a where a::text like '%@%'`);
      return (result.rows[0] as { n: number }).n;
    });
  }
  async function auditRowCount(org: Org): Promise<number> {
    return asAdmin(org, async (tx) => {
      const result = await tx.execute('select count(*)::int as n from resolveai.audit_events');
      return (result.rows[0] as { n: number }).n;
    });
  }

  interface Cast {
    readonly org: Org;
    readonly admin: Member;
    readonly manager: Member;
    readonly agent: Member;
    readonly customer: Member;
  }
  async function createCast(): Promise<Cast> {
    const org = await createOrg();
    const [manager, agent, customer] = await Promise.all([addStaff(org, 'manager'), addStaff(org, 'agent'), addCustomer(org)]);
    return { org, admin: org.admin, manager, agent, customer };
  }

  async function newTicket(org: Org, customer: Session): Promise<{ id: string }> {
    const response = await post(portalPath(org.slug), customer, { subject: 'Printer on fire', body: 'It is on fire.' }).expect(201);
    return response.body.ticket as { id: string };
  }

  // --- The email copy: where it comes from -----------------------------------------------------

  describe('the copy on a new membership', () => {
    it('organization creation copies the creator\'s verified email onto the Admin membership', async () => {
      const org = await createOrg();
      expect(await storedEmail(org, org.admin.membershipId)).toBe(org.admin.email);
      const list = await get(assigneesPath(org.slug), org.admin).expect(200);
      expect(list.body.items).toEqual([{ id: org.admin.membershipId, role: 'admin', email: org.admin.email, isYou: true }]);
    });

    it('portal registration copies the verified email onto the Customer membership', async () => {
      const org = await createOrg();
      const customer = await addCustomer(org);
      expect(await storedEmail(org, customer.membershipId)).toBe(customer.email);
    });

    it('an email in the request body is never used: organization creation rejects it (422)', async () => {
      const admin = await freshUser();
      const slug = `m3-5a2-${randomUUID().slice(0, 8)}`;
      await post('/api/v1/organizations', admin, { name: 'Body email', slug, email: 'attacker@example.test' }).expect(422);
      await get(assigneesPath(slug), admin).expect(404); // nothing was created
    });

    it('an email in the registration body is ignored: the stored email is the token\'s', async () => {
      const org = await createOrg();
      const customer = await freshUser('customer');
      await post(`/api/v1/portal/${org.slug}/registration`, customer, { email: 'attacker@example.test' }).expect(201);
      expect(await storedEmail(org, await membershipOf(customer, org.slug))).toBe(customer.email);
    });

    it('registering again changes nothing: an older membership with no email stays unknown (no backfill)', async () => {
      const org = await createOrg();
      const customer = await freshUser('customer');
      const membershipId = await addMemberForTest(database!, { organizationId: org.id, userId: customer.userId, role: 'customer' });
      expect(await storedEmail(org, membershipId)).toBeNull();
      await post(`/api/v1/portal/${org.slug}/registration`, customer).expect(200);
      expect(await storedEmail(org, membershipId)).toBeNull();
    });

    it('writes no email into any audit event, whatever the path', async () => {
      const { org, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await post(`${staffPath(org.slug)}/${ticket.id}/claim`, agent).expect(200);
      expect(await auditRowCount(org)).toBeGreaterThanOrEqual(5);
      expect(await auditRowsWithAnAt(org)).toBe(0);
    });
  });

  // --- GET /app/:orgSlug/assignees -------------------------------------------------------------

  describe('GET /app/:orgSlug/assignees (TKT-3, TEN-7)', () => {
    it('Manager and Admin get exactly the active staff, sorted by email with unknown emails last, then by ID', async () => {
      const org = await createOrg('mmm');
      const [zed, amy, unknownA, unknownB] = await Promise.all([
        addStaff(org, 'manager', { email: 'zed-person@example.test' }),
        addStaff(org, 'agent', { email: 'amy-person@example.test' }),
        addStaff(org, 'agent', { email: null }),
        addStaff(org, 'manager', { email: null }),
      ]);
      await addStaff(org, 'agent', { status: 'deactivated' }); // never listed
      await addCustomer(org); // never listed
      const other = await createOrg(); // another organization's staff never appear
      expect(other.admin.membershipId).toMatch(UUID);

      // Emails sort by first letter here (a, m, z), so the order does not depend on the collation.
      const unknown = [
        { id: unknownA.membershipId, role: 'agent' },
        { id: unknownB.membershipId, role: 'manager' },
      ].sort((a, b) => (a.id < b.id ? -1 : 1));
      for (const viewer of [org.admin, zed]) {
        const response = await get(assigneesPath(org.slug), viewer).expect(200);
        expect(Object.keys(response.body)).toEqual(['items']);
        const items = response.body.items as Assignee[];
        for (const item of items) expect(Object.keys(item).sort()).toEqual(['email', 'id', 'isYou', 'role']);
        expect(items.map(({ id, role, email }) => ({ id, role, email }))).toEqual([
          { id: amy.membershipId, role: 'agent', email: 'amy-person@example.test' },
          { id: org.admin.membershipId, role: 'admin', email: org.admin.email },
          { id: zed.membershipId, role: 'manager', email: 'zed-person@example.test' },
          ...unknown.map(({ id, role }) => ({ id, role, email: null })),
        ]);
        expect(items.filter((item) => item.isYou).map((item) => item.id)).toEqual([viewer.membershipId]);
      }
    });

    it('an ID from the list is accepted by /assign, and the ticket then shows that person\'s email', async () => {
      const { org, manager, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const list = (await get(assigneesPath(org.slug), manager).expect(200)).body.items as Assignee[];
      const target = list.find((item) => item.email === agent.email)!;
      expect(target).toBeDefined();
      const response = await post(`${staffPath(org.slug)}/${ticket.id}/assign`, manager, { assigneeId: target.id }).expect(200);
      expect(response.body.ticket.assignee).toEqual({ email: agent.email });
      expect(response.body.ticket.requester).toEqual({ email: customer.email });
    });

    it('is a read: it writes no audit event and needs no CSRF token', async () => {
      const { org, manager } = await createCast();
      const before = await auditRowCount(org);
      await http().get(assigneesPath(org.slug)).set('Cookie', manager.cookie).expect(200); // no Origin, no token
      expect(await auditRowCount(org)).toBe(before);
    });

    it('TEN-7: 401 without a session', async () => {
      const { org } = await createCast();
      await get(assigneesPath(org.slug), null).expect(401);
    });

    it('TEN-7: 404 for an unknown or malformed organization, and for a signed-in non-member', async () => {
      const { org } = await createCast();
      const stranger = await freshUser('stranger');
      expect((await get(assigneesPath(`m3-5a2-${randomUUID().slice(0, 8)}`), stranger).expect(404)).body).toEqual(NOT_FOUND);
      expect((await get(assigneesPath('Not_A_Slug!'), stranger).expect(404)).body).toEqual(NOT_FOUND);
      expect((await get(assigneesPath(org.slug), stranger).expect(404)).body).toEqual(NOT_FOUND);
    });

    it('TEN-7 and TEN-11: another organization\'s staff are 404, and so are fixtures V (agent in B) and W (deactivated in A)', async () => {
      const { org } = await createCast();
      const { org: elsewhere } = await createCast();
      expect((await get(assigneesPath(org.slug), elsewhere.admin).expect(404)).body).toEqual(NOT_FOUND);
      const v = await signIn(freshEmail('v'), USER_V_AUTH_ID);
      const w = await signIn(freshEmail('w'), USER_W_AUTH_ID);
      expect((await get(assigneesPath(org.slug), v).expect(404)).body).toEqual(NOT_FOUND);
      expect((await get(assigneesPath(ORG_A_SLUG), w).expect(404)).body).toEqual(NOT_FOUND);
    });

    it('a deactivated member of this organization is 404', async () => {
      const org = await createOrg();
      const gone = await addStaff(org, 'manager', { status: 'deactivated' });
      expect((await get(assigneesPath(org.slug), gone).expect(404)).body).toEqual(NOT_FOUND);
    });

    it('403 for a customer of this organization and for fixture X (a customer in A), and nothing is revealed', async () => {
      const { org, customer, agent, manager } = await createCast();
      for (const response of [await get(assigneesPath(org.slug), customer).expect(403)]) {
        const text = JSON.stringify(response.body);
        for (const email of [agent.email, manager.email, customer.email]) expect(text).not.toContain(email);
      }
      const x = await signIn(freshEmail('x'), USER_X_AUTH_ID);
      await get(assigneesPath(ORG_A_SLUG), x).expect(403);
    });

    it('403 for an Agent (only Manager+ may assign), and no email is revealed', async () => {
      const { org, agent, manager, admin } = await createCast();
      const response = await get(assigneesPath(org.slug), agent).expect(403);
      const text = JSON.stringify(response.body);
      for (const email of [agent.email, manager.email, admin.email]) expect(text).not.toContain(email);
    });
  });

  // --- Requester and assignee labels on the staff tickets --------------------------------------

  describe('requester and assignee labels (staff list, detail and commands)', () => {
    it('the list and the detail show the requester\'s email, and the assignee\'s once someone holds the ticket', async () => {
      const { org, agent, manager, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      for (const viewer of [agent, manager]) {
        const detail = await get(`${staffPath(org.slug)}/${ticket.id}`, viewer).expect(200);
        expect(detail.body.ticket).toMatchObject({ requester: { email: customer.email }, assignee: null });
        const list = await get(`${staffPath(org.slug)}?queue=all`, viewer).expect(200);
        expect(list.body.items).toHaveLength(1);
        expect(list.body.items[0]).toMatchObject({ requester: { email: customer.email }, assignee: null });
      }
      await post(`${staffPath(org.slug)}/${ticket.id}/claim`, agent).expect(200);
      const detail = await get(`${staffPath(org.slug)}/${ticket.id}`, manager).expect(200);
      expect(detail.body.ticket).toMatchObject({ assignment: 'other', assignee: { email: agent.email } });
      const list = await get(`${staffPath(org.slug)}?queue=mine`, agent).expect(200);
      expect(list.body.items[0]).toMatchObject({ assignment: 'you', assignee: { email: agent.email } });
    });

    it('every command answers with both labels, and unassign answers assignee null', async () => {
      const { org, agent, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      const claimed = await post(`${staffPath(org.slug)}/${ticket.id}/claim`, agent).expect(200);
      expect(claimed.body.ticket).toMatchObject({ requester: { email: customer.email }, assignee: { email: agent.email } });
      const resolved = await post(`${staffPath(org.slug)}/${ticket.id}/resolve`, agent).expect(200);
      expect(resolved.body.ticket).toMatchObject({ requester: { email: customer.email }, assignee: { email: agent.email } });
      const unassigned = await post(`${staffPath(org.slug)}/${ticket.id}/unassign`, agent).expect(200);
      expect(unassigned.body.ticket).toMatchObject({ requester: { email: customer.email }, assignee: null });
    });

    it('a membership without an email copy shows as unknown (null), never as an error', async () => {
      const org = await createOrg();
      const agent = await addStaff(org, 'agent', { email: null });
      const customer = await addCustomer(org);
      const ticket = await newTicket(org, customer);
      const claimed = await post(`${staffPath(org.slug)}/${ticket.id}/claim`, agent).expect(200);
      expect(claimed.body.ticket.assignee).toEqual({ email: null });
      expect(claimed.body.ticket.requester).toEqual({ email: customer.email });
    });

    it('a staff reading still never carries a membership, user or organization ID next to the labels', async () => {
      const { org, agent, customer, manager } = await createCast();
      const ticket = await newTicket(org, customer);
      await post(`${staffPath(org.slug)}/${ticket.id}/claim`, agent).expect(200);
      const text = JSON.stringify((await get(`${staffPath(org.slug)}/${ticket.id}`, manager).expect(200)).body);
      for (const id of [agent.membershipId, customer.membershipId, manager.membershipId, org.id, agent.userId, customer.userId]) {
        expect(text).not.toContain(id);
      }
    });
  });

  // --- Customers never see an email -------------------------------------------------------------

  describe('customers never receive an email (PRD §3.3, DATA-2)', () => {
    it('no customer response contains any known email, their own included', async () => {
      const { org, agent, manager, admin, customer } = await createCast();
      const known = [agent.email, manager.email, admin.email, customer.email];
      const created = await post(portalPath(org.slug), customer, { subject: 'Where is my order', body: 'Please help.' }).expect(201);
      const ticketId = created.body.ticket.id as string;
      await post(`${staffPath(org.slug)}/${ticketId}/claim`, agent).expect(200);

      const responses = [
        created,
        await get(portalPath(org.slug), customer).expect(200),
        await get(`${portalPath(org.slug)}/${ticketId}`, customer).expect(200),
        await post(`${portalPath(org.slug)}/${ticketId}/messages`, customer, { body: 'Any news?' }).expect(201),
        await post(`/api/v1/portal/${org.slug}/registration`, customer).expect(200),
        await get('/api/v1/organizations', customer).expect(200),
        await get('/api/v1/auth/session', customer).expect(200),
      ];
      for (const response of responses) {
        const text = JSON.stringify(response.body);
        for (const email of known) expect(text).not.toContain(email);
        expect(text).not.toContain('requester');
        expect(text).not.toContain('assignee');
        expect(Object.keys(response.body.ticket ?? {})).not.toContain('email');
      }
    });

    it('a customer cannot reach the staff list, the staff detail or the assignees list (403)', async () => {
      const { org, customer } = await createCast();
      const ticket = await newTicket(org, customer);
      await get(`${staffPath(org.slug)}/${ticket.id}`, customer).expect(403);
      await get(`${staffPath(org.slug)}?queue=all`, customer).expect(403);
      await get(assigneesPath(org.slug), customer).expect(403);
    });
  });
});
