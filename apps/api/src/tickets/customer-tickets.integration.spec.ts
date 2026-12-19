// The customer ticket endpoints through HTTP (M3-3; PRD TKT-1, TKT-2, CUS-2, CUS-3, CUS-4, TEN-7,
// AUTH-1; ARCHITECTURE §6.1, §7.3, §11.2). The InMemoryAuthProvider stands in for Supabase Auth;
// sessions, cookies, CSRF, the guards, the domain rules and the database are the production code.
//
// resolveai_app has no DELETE and these requests commit, so the tests leave rows behind. They
// never touch the shared fixture organizations with a write: every organization is created through
// the API and every customer registers through the API, so each test asserts exact lists in
// organizations nobody else uses. Fixture users Y (a deactivated customer in B) and V (an agent in
// B) are only used to be turned away (404 and 403 happen before any write).
//
// Two kinds of setup have no endpoint yet (staff routes arrive in M3-4 and M3-5), so the tests use
// the repository as the organization's admin: internal notes, staff replies and resolved or
// pending states.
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
  getTicketById,
  getTicketForUpdate,
  saveTicketChange,
  type TenantTransaction,
  type TicketRecord,
  withOrganizationContext,
  withUserContext,
} from '@resolveai/database';
import { ensureTenancyFixtures, ORG_B_SLUG, USER_Y_AUTH_ID } from '@resolveai/database/testing';
import { createTicket as decideNewTicket } from '@resolveai/domain';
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_FOUND = { statusCode: 404, message: 'Not Found' };
const MARKER = 'INTERNAL-NOTE-MARKER-7f3a9c'; // written into internal notes; it must never appear in a customer response
const SUMMARY_KEYS = ['category', 'createdAt', 'id', 'reference', 'status', 'subject', 'updatedAt'];
const MESSAGE_KEYS = ['author', 'body', 'createdAt', 'id'];

interface Session {
  readonly userId: string;
  readonly cookie: string;
  readonly csrfToken: string;
}
interface Customer extends Session {
  readonly membershipId: string;
}
interface Org {
  readonly id: string;
  readonly slug: string;
  readonly admin: Session;
}
interface Overrides {
  /** `null` sends no Origin header. */
  origin?: string | null;
  /** `null` sends no CSRF token. */
  csrf?: string | null;
  /** `null` sends no cookie. */
  cookie?: string | null;
}

describe.skipIf(!databaseUrl && !inCi)('customer tickets API (integration, needs DATABASE_URL)', () => {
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

  /** A new user nobody has seen: random email, so random auth and user IDs. */
  const freshUser = () => signIn(`m3-3-${randomUUID()}@example.test`);

  /** One request, with the cookie, Origin and CSRF token of `session` unless an override says otherwise. */
  function call(method: 'get' | 'post', path: string, session: Session | null, body?: unknown, overrides: Overrides = {}) {
    const req = http()[method](path);
    const cookie = overrides.cookie === undefined ? session?.cookie : overrides.cookie;
    if (cookie) req.set('Cookie', cookie);
    if (method === 'post') {
      const origin = overrides.origin === undefined ? WEB_ORIGIN : overrides.origin;
      if (origin) req.set('Origin', origin);
      const csrf = overrides.csrf === undefined ? session?.csrfToken : overrides.csrf;
      if (csrf) req.set('X-CSRF-Token', csrf);
    }
    return body === undefined ? req : req.send(body as object);
  }

  const portal = (slug: string) => `/api/v1/portal/${slug}/tickets`;

  async function createOrg(): Promise<Org> {
    const admin = await freshUser();
    const slug = `m3-3-${randomUUID().slice(0, 8)}`;
    const response = await http()
      .post('/api/v1/organizations')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ name: 'Tickets test', slug })
      .expect(201);
    return { id: response.body.organization.id as string, slug, admin };
  }

  /** Registers `session` (or a new user) as a customer of the organization, through the API. */
  async function join(org: Org, session?: Session): Promise<Customer> {
    const signedIn = session ?? (await freshUser());
    await http()
      .post(`/api/v1/portal/${org.slug}/registration`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', signedIn.cookie)
      .set('X-CSRF-Token', signedIn.csrfToken)
      .expect(201);
    const found = await withUserContext(database!, { userId: signedIn.userId }, (tx) => findActiveMembershipBySlug(tx, org.slug));
    return { ...signedIn, membershipId: found!.membership.id };
  }

  interface TicketView {
    id: string;
    reference: string;
    subject: string;
    category: string | null;
    status: string;
    createdAt: string;
    updatedAt: string;
  }

  async function newTicket(org: Org, customer: Session, subject = 'Printer on fire', body = 'It is on fire.'): Promise<TicketView> {
    const response = await call('post', portal(org.slug), customer, { subject, body }).expect(201);
    return response.body.ticket as TicketView;
  }

  // Direct database access as the organization's admin, for what no endpoint does yet.
  const asAdmin = <T>(org: Org, work: (tx: TenantTransaction, adminMembershipId: string) => Promise<T>) =>
    withOrganizationContext(database!, { organizationId: org.id, userId: org.admin.userId }, (tx, membership) =>
      work(tx, membership.id),
    );
  const adminActor = (org: Org) => ({ type: 'user' as const, userId: org.admin.userId });

  async function staffMessage(org: Org, ticketId: string, visibility: 'public' | 'internal', body: string): Promise<void> {
    await asAdmin(org, async (tx, adminId) => {
      await addTicketMessage(tx, { ticketId, authorMembershipId: adminId, visibility, body, actor: adminActor(org) });
    });
  }

  /** Puts the ticket in a state the lifecycle would reach through staff actions. */
  async function setState(
    org: Org,
    ticketId: string,
    status: 'open' | 'in_progress' | 'pending_customer' | 'resolved',
    assigned: boolean,
  ): Promise<void> {
    await asAdmin(org, async (tx, adminId) => {
      const ticket = (await getTicketForUpdate(tx, ticketId))!;
      const result = await saveTicketChange(
        tx,
        ticket,
        { status, assigneeId: assigned ? adminId : null, escalated: false },
        { actor: adminActor(org) },
      );
      expect(result.outcome).toBe('saved');
    });
  }

  const ticketRow = (org: Org, ticketId: string): Promise<TicketRecord> =>
    asAdmin(org, async (tx) => (await getTicketById(tx, ticketId))!);

  /** The audit events about a ticket, oldest first: the action and the text of `after`. */
  async function auditTrail(org: Org, ticketId: string): Promise<{ action: string; after: string }[]> {
    expect(ticketId).toMatch(UUID); // interpolated below: only a UUID may get this far
    return asAdmin(org, async (tx) => {
      const result = await tx.execute(
        `select action, coalesce("after"::text, '') as after from resolveai.audit_events where target_id = '${ticketId}' order by occurred_at`,
      );
      return result.rows as { action: string; after: string }[];
    });
  }
  const actionsOf = async (org: Org, ticketId: string) => (await auditTrail(org, ticketId)).map((event) => event.action);

  // --- Creating a ticket (TKT-1) ------------------------------------------------------------

  describe('POST /portal/:orgSlug/tickets (TKT-1)', () => {
    it('answers 201 with exactly the customer view, and the text becomes the first public message', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const response = await call('post', portal(org.slug), customer, {
        subject: '  Printer on fire ',
        body: '\n It is on fire. \n',
        category: ' hardware ',
      }).expect(201);
      expect(Object.keys(response.body)).toEqual(['ticket']);
      expect(Object.keys(response.body.ticket).sort()).toEqual(SUMMARY_KEYS);
      expect(response.body.ticket).toMatchObject({ reference: 'RAI-1', subject: 'Printer on fire', category: 'hardware', status: 'open' });
      expect(response.body.ticket.id).toMatch(UUID);

      const detail = await call('get', `${portal(org.slug)}/${response.body.ticket.id}`, customer).expect(200);
      expect(detail.body.messages).toEqual([
        { id: expect.stringMatching(UUID), body: 'It is on fire.', author: 'you', createdAt: expect.any(String) },
      ]);
    });

    it('numbers tickets per organization: RAI-1 and RAI-2 in one, RAI-1 again in another', async () => {
      const first = await createOrg();
      const second = await createOrg();
      const a = await join(first);
      const b = await join(second);
      expect((await newTicket(first, a)).reference).toBe('RAI-1');
      expect((await newTicket(first, a)).reference).toBe('RAI-2');
      expect((await newTicket(second, b)).reference).toBe('RAI-1');
    });

    it("stores the state the domain's L1 decision describes: open, unassigned, not escalated, requested by the caller", async () => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer);
      const decision = decideNewTicket({ kind: 'member', membershipId: customer.membershipId, role: 'customer' }, org.id);
      expect(decision.ok).toBe(true);
      const state = decision.ok ? decision.state : undefined;
      expect(await ticketRow(org, created.id)).toMatchObject({
        organizationId: state?.organizationId,
        status: state?.status,
        requesterId: state?.requesterId,
        assigneeId: state?.assigneeId,
        escalated: state?.escalated,
      });
    });

    it.each([
      ['absent', undefined],
      ['null', null],
      ['empty', ''],
      ['whitespace-only', '  \t\n  '],
    ])('a category that is %s is stored as no category', async (_name, category) => {
      const org = await createOrg();
      const customer = await join(org);
      const response = await call('post', portal(org.slug), customer, {
        subject: 's',
        body: 'b',
        ...(category === undefined ? {} : { category }),
      }).expect(201);
      expect(response.body.ticket.category).toBeNull();
    });

    it('writes one ticket.created event, with no subject or body in it', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer, 'SECRET-SUBJECT', 'SECRET-BODY');
      const trail = await auditTrail(org, created.id);
      expect(trail.map((event) => event.action)).toEqual(['ticket.created']);
      expect(JSON.stringify(trail)).not.toContain('SECRET');
    });

    it('accepts the limits: a 200-character subject of emoji (400 UTF-16 units), a 20,000-character body, line breaks inside', async () => {
      const org = await createOrg();
      const customer = await join(org);
      await call('post', portal(org.slug), customer, { subject: '😀'.repeat(200), body: '😀'.repeat(20_000) }).expect(201);
      await call('post', portal(org.slug), customer, { subject: 'x'.repeat(200), body: 'x'.repeat(20_000) }).expect(201);
      const multiline = await call('post', portal(org.slug), customer, { subject: 's', body: 'one\n\ttwo\r\nthree' }).expect(201);
      const detail = await call('get', `${portal(org.slug)}/${multiline.body.ticket.id}`, customer).expect(200);
      expect(detail.body.messages[0].body).toBe('one\n\ttwo\r\nthree');
    });

    const invalid: [string, unknown][] = [
      ['a missing subject', { body: 'b' }],
      ['a missing body', { subject: 's' }],
      ['an empty subject', { subject: '', body: 'b' }],
      ['an empty body', { subject: 's', body: '' }],
      ['a spaces-only subject', { subject: '     ', body: 'b' }],
      ['a tab-only subject', { subject: '\t\t', body: 'b' }],
      ['a newline-only subject', { subject: '\n\r\n', body: 'b' }],
      ['a no-break-space-only subject', { subject: '\u00a0\u2003', body: 'b' }],
      ['a whitespace-only body (spaces, tab, newline)', { subject: 's', body: ' \t\n\r\n ' }],
      ['a 201-character subject', { subject: 'x'.repeat(201), body: 'b' }],
      ['a 201-emoji subject', { subject: '😀'.repeat(201), body: 'b' }],
      ['a 20,001-character body', { subject: 's', body: 'x'.repeat(20_001) }],
      ['a NUL in the body', { subject: 's', body: 'a\u0000b' }],
      ['a NUL in the subject', { subject: 'a\u0000b', body: 'b' }],
      ['a newline in the subject', { subject: 'a\nb', body: 'b' }],
      ['a tab in the subject', { subject: 'a\tb', body: 'b' }],
      ['a control character in the body', { subject: 's', body: 'a\u001bb' }],
      ['a lone surrogate in the subject', { subject: 'a\ud800b', body: 'b' }],
      ['a lone surrogate in the body', { subject: 's', body: 'a\udc00b' }],
      ['a lone surrogate in the category', { subject: 's', body: 'b', category: 'a\ud800b' }],
      ['a 101-character category', { subject: 's', body: 'b', category: 'c'.repeat(101) }],
      ['a control character in the category', { subject: 's', body: 'b', category: 'a\nb' }],
      ['a numeric subject', { subject: 123, body: 'b' }],
      ['an array body', { subject: 's', body: ['b'] }],
      ['the status', { subject: 's', body: 'b', status: 'resolved' }],
      ['an assignee', { subject: 's', body: 'b', assigneeId: randomUUID() }],
      ['a requester', { subject: 's', body: 'b', requesterId: randomUUID() }],
      ['an organization', { subject: 's', body: 'b', organizationId: randomUUID() }],
      ['the escalation flag', { subject: 's', body: 'b', escalated: true }],
      ['a reference number', { subject: 's', body: 'b', number: 1 }],
      ['a message visibility', { subject: 's', body: 'b', visibility: 'internal' }],
      ['an array instead of an object', ['s', 'b']],
      ['an empty object', {}],
    ];

    it('rejects every invalid body with 422 and creates nothing', async () => {
      const org = await createOrg();
      const customer = await join(org);
      for (const [name, body] of invalid) {
        const response = await call('post', portal(org.slug), customer, body);
        expect(response.status, name).toBe(422);
      }
      const list = await call('get', portal(org.slug), customer).expect(200);
      expect(list.body).toEqual({ items: [], nextCursor: null });
    });

    it('a body over the JSON size limit is 413, not 500, and the server keeps answering', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const huge = { subject: 's', body: 'x'.repeat(200_000) };
      const tooLarge = await call('post', portal(org.slug), customer, huge);
      expect(tooLarge.status).toBe(413);
      const huger = await call('post', portal(org.slug), customer, { subject: 's', body: 'x'.repeat(2_000_000) });
      expect(huger.status).toBe(413);
      await newTicket(org, customer); // still healthy
      const created = await newTicket(org, customer);
      const reply = await call('post', `${portal(org.slug)}/${created.id}/messages`, customer, { body: 'x'.repeat(200_000) });
      expect(reply.status).toBe(413);
    });

    it('malformed JSON is 400, not 500', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const response = await http()
        .post(portal(org.slug))
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', customer.cookie)
        .set('X-CSRF-Token', customer.csrfToken)
        .set('Content-Type', 'application/json')
        .send('{"subject":');
      expect(response.status).toBe(400);
    });

    it('a JSON string instead of an object is 400 (the strict JSON parser), not 500', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const response = await http()
        .post(portal(org.slug))
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', customer.cookie)
        .set('X-CSRF-Token', customer.csrfToken)
        .set('Content-Type', 'application/json')
        .send('"subject=s&body=b"');
      expect(response.status).toBe(400);
    });

    it('a body that is not JSON is 422, not 500', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const response = await http()
        .post(portal(org.slug))
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', customer.cookie)
        .set('X-CSRF-Token', customer.csrfToken)
        .set('Content-Type', 'text/plain')
        .send('subject=s&body=b');
      expect(response.status).toBe(422);
    });
  });

  // --- CSRF on the state-changing routes ----------------------------------------------------

  describe.each([
    ['POST /tickets', false],
    ['POST /tickets/:ticketId/messages', true],
  ])('%s: the default CSRF policy (a session, the Origin and the token)', (_name, isReply) => {
    it('refuses a request without the right Origin, session or token, and writes nothing', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const other = await freshUser();
      const existing = await newTicket(org, customer);
      const url = isReply ? `${portal(org.slug)}/${existing.id}/messages` : portal(org.slug);
      const body = isReply ? { body: 'Hello again' } : { subject: 'Second', body: 'Second ticket' };

      const cases: [string, Overrides, number][] = [
        ['no cookie', { cookie: null }, 401],
        ['no Origin', { origin: null }, 403],
        ['a wrong Origin', { origin: 'http://evil.localhost:5173' }, 403],
        ['no CSRF token', { csrf: null }, 403],
        ['a wrong CSRF token', { csrf: 'not-the-token' }, 403],
        ["another session's CSRF token", { csrf: other.csrfToken }, 403],
      ];
      for (const [name, overrides, status] of cases) {
        const response = await call('post', url, customer, body, overrides);
        expect(response.status, name).toBe(status);
      }
      const list = await call('get', portal(org.slug), customer).expect(200);
      expect(list.body.items).toHaveLength(1);
      const detail = await call('get', `${portal(org.slug)}/${existing.id}`, customer).expect(200);
      expect(detail.body.messages).toHaveLength(1);
    });

    it('accepts the same request with the right Origin, session and token', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const existing = await newTicket(org, customer);
      const url = isReply ? `${portal(org.slug)}/${existing.id}/messages` : portal(org.slug);
      const body = isReply ? { body: 'Hello again' } : { subject: 'Second', body: 'Second ticket' };
      await call('post', url, customer, body).expect(201);
    });
  });

  // --- Listing ------------------------------------------------------------------------------

  describe('GET /portal/:orgSlug/tickets', () => {
    it("lists only the caller's own tickets, newest first, with exactly the customer view (CUS-3)", async () => {
      const org = await createOrg();
      const one = await join(org);
      const two = await join(org);
      await newTicket(org, one, 'one-a');
      await newTicket(org, two, 'two-a');
      await newTicket(org, one, 'one-b');
      await newTicket(org, one, 'one-c');

      const response = await call('get', portal(org.slug), one).expect(200);
      expect(Object.keys(response.body).sort()).toEqual(['items', 'nextCursor']);
      expect(response.body.items.map((item: TicketView) => [item.reference, item.subject])).toEqual([
        ['RAI-4', 'one-c'],
        ['RAI-3', 'one-b'],
        ['RAI-1', 'one-a'],
      ]);
      for (const item of response.body.items) expect(Object.keys(item).sort()).toEqual(SUMMARY_KEYS);
      const theirs = await call('get', portal(org.slug), two).expect(200);
      expect(theirs.body.items.map((item: TicketView) => item.subject)).toEqual(['two-a']);
    });

    it('pages with a cursor: no ticket repeated or skipped, and the last page has no cursor', async () => {
      const org = await createOrg();
      const customer = await join(org);
      for (const subject of ['t1', 't2', 't3', 't4', 't5']) await newTicket(org, customer, subject);

      const seen: string[] = [];
      let cursor: string | null = null;
      const sizes: number[] = [];
      for (let page = 0; page < 5; page += 1) {
        const query: Record<string, string> = { limit: '2' };
        if (cursor) query.cursor = cursor;
        const response = await call('get', portal(org.slug), customer).query(query).expect(200);
        sizes.push(response.body.items.length);
        seen.push(...response.body.items.map((item: TicketView) => item.subject));
        cursor = response.body.nextCursor;
        if (cursor === null) break;
      }
      expect(sizes).toEqual([2, 2, 1]);
      expect(seen).toEqual(['t5', 't4', 't3', 't2', 't1']);
    });

    it('the status filter narrows the list', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const open = await newTicket(org, customer, 'stays open');
      const pending = await newTicket(org, customer, 'waits for me');
      await setState(org, pending.id, 'pending_customer', true);

      const subjects = async (status: string) =>
        (await call('get', portal(org.slug), customer).query({ status }).expect(200)).body.items.map((item: TicketView) => item.subject);
      expect(await subjects('open')).toEqual(['stays open']);
      expect(await subjects('pending_customer')).toEqual(['waits for me']);
      expect(await subjects('resolved')).toEqual([]);
      expect(open.id).toMatch(UUID);
    });

    it('answers 200 for the largest page size and ignores keys it does not know, even one naming another organization', async () => {
      const org = await createOrg();
      const customer = await join(org);
      await newTicket(org, customer);
      await call('get', portal(org.slug), customer).query({ limit: '100' }).expect(200);
      const response = await call('get', portal(org.slug), customer)
        .query({ orgSlug: ORG_B_SLUG, organizationId: randomUUID(), requesterId: randomUUID() })
        .expect(200);
      expect(response.body.items).toHaveLength(1);
    });

    it.each([
      ['limit 0', { limit: '0' }],
      ['limit -1', { limit: '-1' }],
      ['limit 101', { limit: '101' }],
      ['limit 1000', { limit: '1000' }],
      ['limit 1.5', { limit: '1.5' }],
      ['limit abc', { limit: 'abc' }],
      ['an empty limit', { limit: '' }],
      ['status closed', { status: 'closed' }],
      ['status OPEN', { status: 'OPEN' }],
      ['a cursor that is not ours', { cursor: 'junk' }],
      ['an empty cursor', { cursor: '' }],
      ['a cursor of the wrong shape', { cursor: Buffer.from('{"a":1}').toString('base64url') }],
      ['a 301-character cursor', { cursor: 'x'.repeat(301) }],
    ])('rejects %s with 422', async (_name, query) => {
      const org = await createOrg();
      const customer = await join(org);
      await call('get', portal(org.slug), customer).query(query).expect(422);
    });
  });

  // --- Reading one ticket -------------------------------------------------------------------

  describe('GET /portal/:orgSlug/tickets/:ticketId', () => {
    it('returns the ticket and its public messages, with exactly the customer view', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer, 'Subject', 'First message');
      const response = await call('get', `${portal(org.slug)}/${created.id}`, customer).expect(200);
      expect(Object.keys(response.body).sort()).toEqual(['messages', 'ticket']);
      expect(Object.keys(response.body.ticket).sort()).toEqual(SUMMARY_KEYS);
      expect(response.body.ticket).toEqual(created);
      expect(response.body.messages).toHaveLength(1);
      expect(Object.keys(response.body.messages[0]).sort()).toEqual(MESSAGE_KEYS);
    });

    it('an unknown ID is 404', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const response = await call('get', `${portal(org.slug)}/${randomUUID()}`, customer).expect(404);
      expect(response.body).toEqual(NOT_FOUND);
    });
  });

  // --- Internal notes never reach a customer (TKT-2, CUS-3) ---------------------------------

  describe('public messages only (TKT-2)', () => {
    it('never shows an internal note, whichever route returns messages, and shows staff replies as support', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer, 'Printer on fire', 'It is on fire.');
      await staffMessage(org, created.id, 'internal', `${MARKER} first note`);
      await staffMessage(org, created.id, 'public', 'We are looking into it.');
      await staffMessage(org, created.id, 'internal', `${MARKER} second note`);

      const responses = [
        await call('get', `${portal(org.slug)}/${created.id}`, customer).expect(200),
        await call('get', portal(org.slug), customer).expect(200),
        await call('post', `${portal(org.slug)}/${created.id}/messages`, customer, { body: 'Thank you.' }).expect(201),
        await call('post', portal(org.slug), customer, { subject: 'Another', body: 'Another ticket' }).expect(201),
      ];
      const detail = await call('get', `${portal(org.slug)}/${created.id}`, customer).expect(200);
      responses.push(detail);

      expect(detail.body.messages.map((message: { author: string; body: string }) => [message.author, message.body])).toEqual([
        ['you', 'It is on fire.'],
        ['support', 'We are looking into it.'],
        ['you', 'Thank you.'],
      ]);
      for (const message of detail.body.messages) expect(Object.keys(message).sort()).toEqual(MESSAGE_KEYS);
      for (const response of responses) {
        expect(response.text).not.toContain(MARKER);
        expect(response.text).not.toContain('first note');
        expect(response.text).not.toContain('second note');
      }
      // The staff's identity is not exposed either: no membership or user IDs in a message.
      expect(JSON.stringify(detail.body)).not.toContain((await ticketRow(org, created.id)).requesterId);
    });
  });

  // --- Replying -----------------------------------------------------------------------------

  describe('POST /portal/:orgSlug/tickets/:ticketId/messages', () => {
    it('answers 201 with the new message and the ticket as it is now; the message appears on the ticket', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer);
      const response = await call('post', `${portal(org.slug)}/${created.id}/messages`, customer, { body: '  A reply\n' }).expect(201);
      expect(Object.keys(response.body).sort()).toEqual(['message', 'ticket']);
      expect(Object.keys(response.body.message).sort()).toEqual(MESSAGE_KEYS);
      expect(Object.keys(response.body.ticket).sort()).toEqual(SUMMARY_KEYS);
      expect(response.body.message).toMatchObject({ body: 'A reply', author: 'you' });
      const detail = await call('get', `${portal(org.slug)}/${created.id}`, customer).expect(200);
      expect(detail.body.messages.map((message: { body: string }) => message.body)).toEqual(['It is on fire.', 'A reply']);
    });

    it.each([
      ['an open ticket stays open', 'open', false, 'open', []],
      ['an in-progress ticket stays in progress', 'in_progress', true, 'in_progress', []],
      ['L4: a pending_customer ticket goes back to in_progress', 'pending_customer', true, 'in_progress', ['ticket.status_changed']],
      ['L6: a resolved ticket with an assignee reopens as in_progress', 'resolved', true, 'in_progress', ['ticket.status_changed']],
      ['L7: a resolved ticket without an assignee goes back to open', 'resolved', false, 'open', ['ticket.status_changed']],
    ] as const)('%s', async (_name, from, assigned, to, extraEvents) => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer);
      if (from !== 'open') await setState(org, created.id, from, assigned);
      const before = await actionsOf(org, created.id);

      const response = await call('post', `${portal(org.slug)}/${created.id}/messages`, customer, { body: 'Any news?' }).expect(201);
      expect(response.body.ticket.status).toBe(to);

      const row = await ticketRow(org, created.id);
      expect(row.status).toBe(to);
      expect(row.resolvedAt).toBeNull();
      expect(row.escalated).toBe(false);
      expect(row.assigneeId === null).toBe(to === 'open');
      // The message is audited first, then the transition (TKT-3); IDs and statuses only.
      expect((await actionsOf(org, created.id)).slice(before.length)).toEqual(['ticket.message_added', ...extraEvents]);
    });

    it('rejects every invalid reply with 422 and adds nothing', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer);
      const url = `${portal(org.slug)}/${created.id}/messages`;
      const cases: [string, unknown][] = [
        ['an empty body', { body: '' }],
        ['a whitespace-only body', { body: ' \t\n\r\n ' }],
        ['a 20,001-character body', { body: 'x'.repeat(20_001) }],
        ['a NUL', { body: 'a\u0000b' }],
        ['a lone surrogate', { body: 'a\ud800b' }],
        ['a missing body', {}],
        ['a numeric body', { body: 5 }],
        ['a visibility (a customer cannot write an internal note)', { body: 'hi', visibility: 'internal' }],
        ['a status', { body: 'hi', status: 'resolved' }],
        ['an author', { body: 'hi', authorId: randomUUID() }],
        ['an array', ['hi']],
      ];
      for (const [name, body] of cases) {
        expect((await call('post', url, customer, body)).status, name).toBe(422);
      }
      const detail = await call('get', `${portal(org.slug)}/${created.id}`, customer).expect(200);
      expect(detail.body.messages).toHaveLength(1);
    });

    it('two replies at once on a pending_customer ticket: both are stored and the transition happens once', async () => {
      const org = await createOrg();
      const customer = await join(org);
      const created = await newTicket(org, customer);
      await setState(org, created.id, 'pending_customer', true);
      const before = await actionsOf(org, created.id);

      const url = `${portal(org.slug)}/${created.id}/messages`;
      const responses = await Promise.all([
        call('post', url, customer, { body: 'first' }),
        call('post', url, customer, { body: 'second' }),
      ]);
      expect(responses.map((response) => response.status)).toEqual([201, 201]);

      expect((await ticketRow(org, created.id)).status).toBe('in_progress');
      const added = (await actionsOf(org, created.id)).slice(before.length);
      expect(added.filter((action) => action === 'ticket.message_added')).toHaveLength(2);
      expect(added.filter((action) => action === 'ticket.status_changed')).toHaveLength(1);
      const detail = await call('get', `${portal(org.slug)}/${created.id}`, customer).expect(200);
      expect(detail.body.messages).toHaveLength(3);
    });
  });

  // --- CUS-3: a customer reaches only their own tickets -------------------------------------

  describe("CUS-3: another customer's ticket in the same organization", () => {
    it('is 404 on read and on reply, indistinguishable from an unknown ID, and nothing is written', async () => {
      const org = await createOrg();
      const owner = await join(org);
      const intruder = await join(org);
      const created = await newTicket(org, owner, 'Private subject', 'Private body');
      const url = `${portal(org.slug)}/${created.id}`;

      const read = await call('get', url, intruder).expect(404);
      const reply = await call('post', `${url}/messages`, intruder, { body: 'I am not the owner' }).expect(404);
      const unknown = await call('get', `${portal(org.slug)}/${randomUUID()}`, intruder).expect(404);
      expect(read.body).toEqual(NOT_FOUND);
      expect(reply.body).toEqual(NOT_FOUND);
      expect(unknown.body).toEqual(NOT_FOUND);
      expect(read.text).not.toContain('Private');

      const detail = await call('get', url, owner).expect(200);
      expect(detail.body.messages).toHaveLength(1);
      expect(await actionsOf(org, created.id)).toEqual(['ticket.created']);
    });

    it('is not in their list, and their own tickets are not in the owner\'s', async () => {
      const org = await createOrg();
      const owner = await join(org);
      const intruder = await join(org);
      const mine = await newTicket(org, owner, 'owner ticket');
      const theirs = await newTicket(org, intruder, 'intruder ticket');
      const ownerList = await call('get', portal(org.slug), owner).expect(200);
      const intruderList = await call('get', portal(org.slug), intruder).expect(200);
      expect(ownerList.body.items.map((item: TicketView) => item.id)).toEqual([mine.id]);
      expect(intruderList.body.items.map((item: TicketView) => item.id)).toEqual([theirs.id]);
    });
  });

  // --- CUS-4: IDs are not security -----------------------------------------------------------

  describe('CUS-4: reference numbers and guessed IDs reach nothing', () => {
    it("walking reference numbers, plain numbers and random UUIDs finds none of another customer's tickets", async () => {
      const org = await createOrg();
      const owner = await join(org);
      const walker = await join(org);
      const created = await newTicket(org, owner, 'Owner-only subject', 'Owner-only body');
      expect(created.id).toMatch(UUID);
      expect(created.reference).toBe('RAI-1');

      const guesses = [
        ...Array.from({ length: 30 }, (_, index) => `RAI-${index + 1}`),
        ...Array.from({ length: 30 }, (_, index) => `${index + 1}`),
        'RAI-1042',
        'rai-1',
        '0',
        '-1',
        ...Array.from({ length: 25 }, () => randomUUID()),
      ];
      for (const guess of guesses) {
        const response = await call('get', `${portal(org.slug)}/${guess}`, walker);
        expect(response.status, guess).toBe(404);
        expect(response.body, guess).toEqual(NOT_FOUND);
        expect(response.text).not.toContain('Owner-only');
        const reply = await call('post', `${portal(org.slug)}/${guess}/messages`, walker, { body: 'hello' });
        expect(reply.status, guess).toBe(404);
      }
      // Not even the owner reaches their own ticket by reference number.
      await call('get', `${portal(org.slug)}/${created.reference}`, owner).expect(404);
      await call('get', `${portal(org.slug)}/${created.id}`, owner).expect(200);
    });
  });

  // --- CUS-2: one identity in two organizations, no shared access ----------------------------

  describe('CUS-2: a customer of two organizations (a fresh user, in two fresh organizations)', () => {
    it("sees only the organization in the URL, and another organization's ticket ID is 404 through this one", async () => {
      const first = await createOrg();
      const second = await createOrg();
      const zed = await join(first);
      await join(second, zed);

      const inFirst = await newTicket(first, zed, 'first org ticket');
      const inSecond = await newTicket(second, zed, 'second org ticket');
      expect(inFirst.reference).toBe('RAI-1');
      expect(inSecond.reference).toBe('RAI-1');

      const firstList = await call('get', portal(first.slug), zed).expect(200);
      const secondList = await call('get', portal(second.slug), zed).expect(200);
      expect(firstList.body.items.map((item: TicketView) => item.id)).toEqual([inFirst.id]);
      expect(secondList.body.items.map((item: TicketView) => item.id)).toEqual([inSecond.id]);

      // Each ticket through the other organization's portal: 404, and the same 404 as an unknown ID.
      const wrongFirst = await call('get', `${portal(first.slug)}/${inSecond.id}`, zed).expect(404);
      const wrongSecond = await call('get', `${portal(second.slug)}/${inFirst.id}`, zed).expect(404);
      const unknown = await call('get', `${portal(first.slug)}/${randomUUID()}`, zed).expect(404);
      expect(wrongFirst.body).toEqual(NOT_FOUND);
      expect(wrongSecond.body).toEqual(NOT_FOUND);
      expect(unknown.body).toEqual(NOT_FOUND);

      // A reply addressed through the wrong organization is 404 and adds nothing.
      await call('post', `${portal(first.slug)}/${inSecond.id}/messages`, zed, { body: 'wrong door' }).expect(404);
      await call('post', `${portal(second.slug)}/${inFirst.id}/messages`, zed, { body: 'wrong door' }).expect(404);
      const secondDetail = await call('get', `${portal(second.slug)}/${inSecond.id}`, zed).expect(200);
      const firstDetail = await call('get', `${portal(first.slug)}/${inFirst.id}`, zed).expect(200);
      expect(secondDetail.body.messages).toHaveLength(1);
      expect(firstDetail.body.messages).toHaveLength(1);
      expect(await actionsOf(first, inFirst.id)).toEqual(['ticket.created']);
      expect(await actionsOf(second, inSecond.id)).toEqual(['ticket.created']);
    });

    it('a header, query or body naming the other organization changes nothing, and a ticket is created where the URL says', async () => {
      const first = await createOrg();
      const second = await createOrg();
      const zed = await join(first);
      await join(second, zed);
      await newTicket(second, zed, 'second org ticket');

      const list = await call('get', portal(first.slug), zed)
        .set('X-Organization-Slug', second.slug)
        .set('X-Org-Id', second.id)
        .query({ orgSlug: second.slug, organizationId: second.id })
        .expect(200);
      expect(list.body.items).toEqual([]);

      const created = await call('post', portal(first.slug), zed, { subject: 's', body: 'b' })
        .set('X-Organization-Slug', second.slug)
        .expect(201);
      expect((await ticketRow(first, created.body.ticket.id)).organizationId).toBe(first.id);
      const strict = await call('post', portal(first.slug), zed, { subject: 's', body: 'b', organizationId: second.id });
      expect(strict.status).toBe(422);
    });
  });

  // --- TEN-7 and the guards, route by route ----------------------------------------------------

  describe('TEN-7: every route turns away anyone who is not a customer of the organization in the URL', () => {
    let home: Org;
    let elsewhere: Org;
    let member: Customer; // a customer of `home` only
    let traveller: Customer; // a customer of `home` and `elsewhere`
    let strangersTicket: TicketView; // in `elsewhere`

    beforeAll(async () => {
      home = await createOrg();
      elsewhere = await createOrg();
      member = await join(home);
      traveller = await join(home);
      await join(elsewhere, traveller);
      strangersTicket = await newTicket(elsewhere, traveller, 'elsewhere ticket');
    });

    const routes: [string, (slug: string, ticketId: string, session: Session | null, overrides?: Overrides) => ReturnType<typeof call>][] = [
      ['POST /tickets', (slug, _id, session, overrides) => call('post', portal(slug), session, { subject: 's', body: 'b' }, overrides)],
      ['GET /tickets', (slug, _id, session, overrides) => call('get', portal(slug), session, undefined, overrides)],
      ['GET /tickets/:ticketId', (slug, id, session, overrides) => call('get', `${portal(slug)}/${id}`, session, undefined, overrides)],
      ['POST /tickets/:ticketId/messages', (slug, id, session, overrides) => call('post', `${portal(slug)}/${id}/messages`, session, { body: 'b' }, overrides)],
    ];

    describe.each(routes)('%s', (_name, send) => {
      it('is 401 without a session', async () => {
        await send(home.slug, strangersTicket.id, null).expect(401);
      });

      it('is 404 for an organization that does not exist, and for a malformed slug', async () => {
        for (const slug of ['no-such-org-zz', 'Bad_Slug', 'x', '-bad-', 'UPPER']) {
          const response = await send(slug, strangersTicket.id, member);
          expect(response.status, slug).toBe(404);
          expect(response.body, slug).toEqual(NOT_FOUND);
        }
      });

      it('is 404 for a signed-in user with no membership there', async () => {
        const stranger = await freshUser();
        const response = await send(home.slug, strangersTicket.id, stranger);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });

      it("is 404 on another organization's URL for a customer of this one only, the same as for a missing organization", async () => {
        const response = await send(elsewhere.slug, strangersTicket.id, member);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });

      it('is 404 for a deactivated membership (fixture Y in B), the same as an unknown organization', async () => {
        const y = await signIn(`m3-3-${randomUUID()}@example.test`, USER_Y_AUTH_ID);
        const response = await send(ORG_B_SLUG, strangersTicket.id, y);
        expect(response.status).toBe(404);
        expect(response.body).toEqual(NOT_FOUND);
      });

      it('is 403 for staff: the organization admin, and fixture V (an agent in B)', async () => {
        expect((await send(home.slug, strangersTicket.id, home.admin)).status).toBe(403);
        const v = await signIn(`m3-3-${randomUUID()}@example.test`, USER_V_AUTH_ID);
        expect((await send(ORG_B_SLUG, strangersTicket.id, v)).status).toBe(403);
      });
    });

    it("a customer of both organizations reaches each organization's ticket only through its own URL", async () => {
      await call('get', `${portal(elsewhere.slug)}/${strangersTicket.id}`, traveller).expect(200);
      await call('get', `${portal(home.slug)}/${strangersTicket.id}`, traveller).expect(404);
    });
  });
});
