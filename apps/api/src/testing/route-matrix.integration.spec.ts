// The role matrix over every tenant route (M3-6; PRD §3.3 permission matrix, TEN-7, TEN-11, CUS-2,
// CUS-3, INV-4, INV-5, INV-6, INV-7, TKT-2, TKT-4). ARCHITECTURE §7.3.
//
// One grid on top of the per-route specs, driven by ROUTE_MANIFEST: for every `staff` and
// `customer` route, every role against every ticket state, plus the outsiders, foreign and unknown
// IDs, and the CSRF refusals. A new tenant route fails route-coverage.spec.ts until it has a
// manifest row, and fails here until it has grid cells.
//
// Rules of the grid:
// - Every expected status below is written literally from PRD §3.3 and §4.1. Nothing is computed
//   from @resolveai/domain, so a wrong rule cannot make the grid agree with it.
// - Every refusal (anything but a 2xx) must leave the fingerprint of BOTH organizations unchanged:
//   each ticket row, the message IDs, the memberships and the number of audit events.
// - Every 404 has the same body as an unknown ID.
//
// Refusals and reads run against fixed tickets in two organizations (`home` and `elsewhere`) that
// nothing else writes to; every allowed write runs on a fresh ticket in a third organization.
// resolveai_app has no DELETE and these requests commit, so the suite leaves rows behind. Every
// organization is created through the API (Managers and Agents come from `addMemberForTest`, which
// refuses the fixture organizations); fixtures V, W, X and Y are only used to be turned away,
// before anything is written. Escalation has no endpoint yet (ESC-1 is M5), so a statement sets it.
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
  getTicketForUpdate,
  saveTicketChange,
  type TenantTransaction,
  withOrganizationContext,
  withUserContext,
} from '@resolveai/database';
import {
  addMemberForTest,
  ensureTenancyFixtures,
  ORG_A_SLUG,
  ORG_B_SLUG,
  USER_X_AUTH_ID,
  USER_Y_AUTH_ID,
} from '@resolveai/database/testing';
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
import { type RouteEntry, routeId, TENANT_ROUTES } from './route-manifest.js';

loadEnvFileIfPresent(resolve(import.meta.dirname, '../../.env'));
const databaseUrl = process.env.DATABASE_URL;
const inCi = process.env.CI === 'true';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const WEB_ORIGIN = 'http://localhost:5173';
const authConfig: AuthConfig = { webOrigin: WEB_ORIGIN, csrfSecret: Buffer.from('50'.repeat(32), 'hex') };
const PASSWORD = 'correct horse battery staple';
const USER_V_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d2'; // fixture V: an agent in B
const USER_W_AUTH_ID = 'd0000000-0000-4000-8000-0000000000d3'; // fixture W: a deactivated agent in A
const NOT_FOUND = { statusCode: 404, message: 'Not Found' };

type ActorKey = 'admin' | 'manager' | 'agent' | 'agentOther' | 'customer' | 'customer2';
type StateKey = 'open' | 'in_progress' | 'pending_customer' | 'resolved' | 'escalated';
type Expected = Record<ActorKey, number>;

const ACTORS: readonly ActorKey[] = ['admin', 'manager', 'agent', 'agentOther', 'customer', 'customer2'];
const ALL_STATES: readonly StateKey[] = ['open', 'in_progress', 'pending_customer', 'resolved', 'escalated'];

interface Session {
  readonly userId: string;
  readonly email: string;
  readonly cookie: string;
  readonly csrfToken: string;
}
interface Member extends Session {
  readonly membershipId: string;
}
interface Overrides {
  /** `null` sends no Origin header. */
  origin?: string | null;
  /** `null` sends no CSRF token. */
  csrf?: string | null;
  /** `null` sends no cookie. */
  cookie?: string | null;
}
/** One organization: its people (`agent` holds every fixed ticket; `agentOther` holds none) and, in the fixed worlds, one ticket per state. */
interface World {
  readonly id: string;
  readonly slug: string;
  readonly actors: Record<ActorKey, Member>;
  tickets: Record<StateKey, string>;
}

// --- The grid: PRD §3.3 and §4.1, written out by hand ------------------------------------------
// `agent` is the Agent the ticket is assigned to (an unassigned `open` ticket has no one);
// `agentOther` is an Agent who is not. `customer` owns every ticket; `customer2` is another customer.

const APP = '/api/v1/app/:orgSlug';
const PORTAL = '/api/v1/portal/:orgSlug';

const ALL_STAFF_READ: Expected = { admin: 200, manager: 200, agent: 200, agentOther: 200, customer: 403, customer2: 403 };
const MANAGER_PLUS_200: Expected = { admin: 200, manager: 200, agent: 403, agentOther: 403, customer: 403, customer2: 403 };
const NOBODY: Expected = { admin: 403, manager: 403, agent: 403, agentOther: 403, customer: 403, customer2: 403 };
const CUSTOMERS_ONLY_200: Expected = { admin: 403, manager: 403, agent: 403, agentOther: 403, customer: 200, customer2: 200 };
const CUSTOMERS_ONLY_201: Expected = { admin: 403, manager: 403, agent: 403, agentOther: 403, customer: 201, customer2: 201 };
const OWN_TICKET_200: Expected = { admin: 403, manager: 403, agent: 403, agentOther: 403, customer: 200, customer2: 404 };
const OWN_TICKET_201: Expected = { admin: 403, manager: 403, agent: 403, agentOther: 403, customer: 201, customer2: 404 };
const ALL_STAFF_201: Expected = { admin: 201, manager: 201, agent: 201, agentOther: 201, customer: 403, customer2: 403 };
const HOLDER_OR_MANAGER_201: Expected = { admin: 201, manager: 201, agent: 201, agentOther: 403, customer: 403, customer2: 403 };
const HOLDER_OR_MANAGER_200: Expected = { admin: 200, manager: 200, agent: 200, agentOther: 403, customer: 403, customer2: 403 };

interface Cell {
  readonly state: StateKey | 'none';
  readonly expected: Expected;
}
const on = (states: readonly StateKey[], expected: Expected): Cell[] => states.map((state) => ({ state, expected }));

const GRID: Record<string, Cell[]> = {
  // Context and reads.
  [`GET ${APP}/context`]: [{ state: 'none', expected: ALL_STAFF_READ }],
  [`GET ${PORTAL}/context`]: [{ state: 'none', expected: CUSTOMERS_ONLY_200 }],
  [`GET ${APP}/tickets`]: [{ state: 'none', expected: ALL_STAFF_READ }], // "View all org tickets" (§3.3)
  [`GET ${APP}/tickets/:ticketId`]: on(ALL_STATES, ALL_STAFF_READ),
  [`GET ${APP}/assignees`]: [{ state: 'none', expected: MANAGER_PLUS_200 }], // interpretation: Manager+ (CLAUDE.md, M3-5a-2)

  // Customer routes: create, list, view own, reply on own (§3.3). Staff use the app, not the portal.
  [`GET ${PORTAL}/tickets`]: [{ state: 'none', expected: CUSTOMERS_ONLY_200 }],
  [`POST ${PORTAL}/tickets`]: [{ state: 'none', expected: CUSTOMERS_ONLY_201 }],
  [`GET ${PORTAL}/tickets/:ticketId`]: on(ALL_STATES, OWN_TICKET_200),
  [`POST ${PORTAL}/tickets/:ticketId/messages`]: on(ALL_STATES, OWN_TICKET_201),

  // Self-assign an unassigned ticket (§3.3, TKT-4); a held ticket is "already assigned" for everyone.
  [`POST ${APP}/tickets/:ticketId/claim`]: [
    ...on(['open'], { admin: 200, manager: 200, agent: 200, agentOther: 200, customer: 403, customer2: 403 }),
    ...on(['in_progress', 'resolved'], NOBODY),
  ],
  // Assign or reassign any ticket: Manager+ (§3.3).
  [`POST ${APP}/tickets/:ticketId/assign`]: on(['open', 'in_progress', 'resolved'], MANAGER_PLUS_200),
  // Unassign self (anyone staff); someone else's: Manager+ (interpretation); an unassigned ticket is 422.
  [`POST ${APP}/tickets/:ticketId/unassign`]: [
    ...on(['open'], { admin: 422, manager: 422, agent: 422, agentOther: 422, customer: 403, customer2: 403 }),
    ...on(['in_progress', 'resolved'], HOLDER_OR_MANAGER_200),
  ],
  // Change status (resolve): Manager+, or the assigned Agent; an escalated ticket: Manager+ only (INV-5).
  [`POST ${APP}/tickets/:ticketId/resolve`]: [
    ...on(['open'], { admin: 422, manager: 422, agent: 403, agentOther: 403, customer: 403, customer2: 403 }),
    ...on(['in_progress', 'pending_customer'], HOLDER_OR_MANAGER_200),
    ...on(['resolved'], { admin: 422, manager: 422, agent: 422, agentOther: 403, customer: 403, customer2: 403 }),
    ...on(['escalated'], MANAGER_PLUS_200),
  ],
  // Reply publicly: Manager+, or the assigned Agent (INV-4: an unassigned ticket is Manager+ only).
  [`POST ${APP}/tickets/:ticketId/replies`]: [
    ...on(['open'], { admin: 201, manager: 201, agent: 403, agentOther: 403, customer: 403, customer2: 403 }),
    ...on(['in_progress', 'pending_customer', 'resolved', 'escalated'], HOLDER_OR_MANAGER_201),
  ],
  // Add internal notes: any staff member, on any ticket (§3.3, TKT-2).
  [`POST ${APP}/tickets/:ticketId/notes`]: on(ALL_STATES, ALL_STAFF_201),
};

/** What every role gets for a ticket ID that is another organization's, unknown or malformed. */
const STAFF_ID: Expected = { admin: 404, manager: 404, agent: 404, agentOther: 404, customer: 403, customer2: 403 };
const PORTAL_ID: Expected = { admin: 403, manager: 403, agent: 403, agentOther: 403, customer: 404, customer2: 404 };
const ID_EXPECTED: Record<string, Expected> = {
  [`GET ${APP}/tickets/:ticketId`]: STAFF_ID,
  [`POST ${APP}/tickets/:ticketId/claim`]: STAFF_ID,
  // The permission is decided before any lookup, so an Agent never learns whether an ID exists.
  [`POST ${APP}/tickets/:ticketId/assign`]: { admin: 404, manager: 404, agent: 403, agentOther: 403, customer: 403, customer2: 403 },
  [`POST ${APP}/tickets/:ticketId/unassign`]: STAFF_ID,
  [`POST ${APP}/tickets/:ticketId/resolve`]: STAFF_ID,
  [`POST ${APP}/tickets/:ticketId/replies`]: STAFF_ID,
  [`POST ${APP}/tickets/:ticketId/notes`]: STAFF_ID,
  [`GET ${PORTAL}/tickets/:ticketId`]: PORTAL_ID,
  [`POST ${PORTAL}/tickets/:ticketId/messages`]: PORTAL_ID,
};

describe.skipIf(!databaseUrl && !inCi)('role matrix grid over every tenant route (integration, needs DATABASE_URL)', () => {
  let app: INestApplication<App> | undefined;
  let database: Database | undefined;
  const provider = new InMemoryAuthProvider();

  beforeAll(async () => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    // Each request holds its own transaction; a few run at once while the worlds are built.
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

  const freshUser = () => signIn(`m3-6-${randomUUID()}@example.test`);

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

  /** Sends a manifest route. `ticketId` fills `:ticketId`; the body is the manifest's unless one is given. */
  function send(
    entry: RouteEntry,
    target: { slug: string; ticketId?: string },
    who: Session | null,
    options: { body?: unknown; overrides?: Overrides } = {},
  ) {
    const url = entry.path.replace(':orgSlug', target.slug).replace(':ticketId', target.ticketId ?? randomUUID());
    if (entry.method === 'GET') {
      const req = http().get(url);
      if (who) req.set('Cookie', who.cookie);
      return entry.query ? req.query(entry.query) : req;
    }
    return post(url, who, options.body ?? entry.body, options.overrides);
  }

  const createTicketVia = async (slug: string, customer: Session): Promise<string> =>
    (await post(`/api/v1/portal/${slug}/tickets`, customer, { subject: 'Grid ticket', body: 'It is on fire.' }).expect(201)).body
      .ticket.id as string;

  const asAdmin = <T>(world: World, work: (tx: TenantTransaction) => Promise<T>) =>
    withOrganizationContext(database!, { organizationId: world.id, userId: world.actors.admin.userId }, (tx) => work(tx));

  async function setState(world: World, ticketId: string, status: string, assigneeId: string | null): Promise<void> {
    await asAdmin(world, async (tx) => {
      const ticket = (await getTicketForUpdate(tx, ticketId))!;
      const result = await saveTicketChange(
        tx,
        ticket,
        { status: status as never, assigneeId, escalated: false },
        { actor: { type: 'user', userId: world.actors.admin.userId } },
      );
      expect(result.outcome).toBe('saved');
    });
  }

  /** A ticket owned by `customer`, put in `state`; held by `agent` except `open`. */
  async function ticketIn(world: World, state: StateKey): Promise<string> {
    const { actors, slug } = world;
    const ticketId = await createTicketVia(slug, actors.customer);
    if (state === 'open') return ticketId;
    const status = state === 'escalated' ? 'in_progress' : state;
    await setState(world, ticketId, status, actors.agent.membershipId);
    if (state === 'escalated') {
      expect(ticketId).toMatch(/^[0-9a-f-]{36}$/); // interpolated below: only a UUID may get this far
      await asAdmin(world, async (tx) => {
        await tx.execute(`update resolveai.tickets set escalated = true where id = '${ticketId}'`);
      });
    }
    return ticketId;
  }

  async function createWorld(options: { withTickets: boolean }): Promise<World> {
    const admin = await freshUser();
    const slug = `m3-6-${randomUUID().slice(0, 8)}`;
    const created = await post('/api/v1/organizations', admin, { name: 'Grid test', slug }).expect(201);
    const membershipOf = async (session: Session) =>
      (await withUserContext(database!, { userId: session.userId }, (tx) => findActiveMembershipBySlug(tx, slug)))!.membership.id;
    const id = created.body.organization.id as string;
    const addStaff = async (role: 'manager' | 'agent'): Promise<Member> => {
      const session = await freshUser();
      const membershipId = await addMemberForTest(database!, { organizationId: id, userId: session.userId, role, email: session.email });
      return { ...session, membershipId };
    };
    const addCustomer = async (): Promise<Member> => {
      const session = await freshUser();
      await post(`/api/v1/portal/${slug}/registration`, session).expect(201);
      return { ...session, membershipId: await membershipOf(session) };
    };
    const [manager, agent, agentOther, customer, customer2] = [
      await addStaff('manager'),
      await addStaff('agent'),
      await addStaff('agent'),
      await addCustomer(),
      await addCustomer(),
    ];
    const world: World = {
      id,
      slug,
      actors: { admin: { ...admin, membershipId: await membershipOf(admin) }, manager, agent, agentOther, customer, customer2 },
      tickets: {} as Record<StateKey, string>,
    };
    if (options.withTickets) {
      world.tickets = {
        open: await ticketIn(world, 'open'),
        in_progress: await ticketIn(world, 'in_progress'),
        pending_customer: await ticketIn(world, 'pending_customer'),
        resolved: await ticketIn(world, 'resolved'),
        escalated: await ticketIn(world, 'escalated'),
      };
    }
    return world;
  }

  /**
   * Everything a refusal must leave alone, for one organization: every ticket row, every message
   * ID, every membership and the number of audit events (RLS limits each query to the context).
   */
  async function fingerprint(world: World): Promise<string> {
    return asAdmin(world, async (tx) => {
      const result = await tx.execute(
        `select jsonb_build_object(
           'tickets', (select coalesce(jsonb_agg(to_jsonb(t) order by t.number), '[]'::jsonb) from resolveai.tickets t),
           'messages', (select coalesce(jsonb_agg(m.id order by m.id), '[]'::jsonb) from resolveai.ticket_messages m),
           'memberships', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'role', x.role, 'status', x.status) order by x.id), '[]'::jsonb) from resolveai.memberships x),
           'audit', (select count(*) from resolveai.audit_events)
         )::text as fp`,
      );
      return (result.rows[0] as { fp: string }).fp;
    });
  }

  async function auditCount(world: World): Promise<number> {
    return asAdmin(world, async (tx) => {
      const result = await tx.execute('select count(*)::int as n from resolveai.audit_events');
      return (result.rows[0] as { n: number }).n;
    });
  }

  // --- The worlds --------------------------------------------------------------------------------

  let home: World; // refusals and reads run here
  let elsewhere: World; // its tickets are the "foreign" IDs, its people the "other organization"
  let writes: World; // allowed writes run here, on fresh tickets
  let stranger: Session;
  let dual: Session; // an Agent of `home` and a customer of `elsewhere`
  let fixtureV: Session;
  let fixtureW: Session;
  let fixtureX: Session;
  let fixtureY: Session;

  beforeAll(async () => {
    home = await createWorld({ withTickets: true });
    elsewhere = await createWorld({ withTickets: true });
    writes = await createWorld({ withTickets: false });
    stranger = await freshUser();
    dual = await freshUser();
    await addMemberForTest(database!, { organizationId: home.id, userId: dual.userId, role: 'agent', email: dual.email });
    await post(`/api/v1/portal/${elsewhere.slug}/registration`, dual).expect(201);
    fixtureV = await signIn(`m3-6-v-${randomUUID()}@example.test`, USER_V_AUTH_ID);
    fixtureW = await signIn(`m3-6-w-${randomUUID()}@example.test`, USER_W_AUTH_ID);
    fixtureX = await signIn(`m3-6-x-${randomUUID()}@example.test`, USER_X_AUTH_ID);
    fixtureY = await signIn(`m3-6-y-${randomUUID()}@example.test`, USER_Y_AUTH_ID);
  });

  /** Runs a request that must be refused and checks both organizations are exactly as they were. */
  async function refused(label: string, run: () => PromiseLike<{ status: number; body: unknown }>) {
    const before = [await fingerprint(home), await fingerprint(elsewhere)];
    const response = await run();
    const after = [await fingerprint(home), await fingerprint(elsewhere)];
    expect(after, `${label}: a refusal changed the data`).toEqual(before);
    return response;
  }

  const gridRoutes = TENANT_ROUTES.filter((entry) => routeId(entry) in GRID);
  const bodyFor = (entry: RouteEntry, world: World) =>
    entry.path.endsWith('/assign') ? { assigneeId: world.actors.agentOther.membershipId } : undefined;

  // --- Completeness (no request is made) ----------------------------------------------------------

  describe('every tenant route has grid cells', () => {
    it('the grid covers exactly the manifest\'s staff and customer routes, with all six roles in every cell', () => {
      expect(Object.keys(GRID).sort((a, b) => a.localeCompare(b))).toEqual(TENANT_ROUTES.map(routeId).sort((a, b) => a.localeCompare(b)));
      for (const [id, cells] of Object.entries(GRID)) {
        expect(cells.length, id).toBeGreaterThan(0);
        for (const cell of cells) expect(Object.keys(cell.expected).sort(), id).toEqual([...ACTORS].sort());
      }
    });

    it('every route that takes a ticket ID has foreign-ID expectations', () => {
      const withId = TENANT_ROUTES.filter((entry) => entry.path.includes(':ticketId')).map(routeId);
      expect(Object.keys(ID_EXPECTED).sort((a, b) => a.localeCompare(b))).toEqual(withId.sort((a, b) => a.localeCompare(b)));
    });
  });

  // --- Role x ticket state ------------------------------------------------------------------------

  describe.each(gridRoutes.map((entry) => [routeId(entry), entry] as const))('%s: role x ticket state (PRD §3.3)', (id, entry) => {
    it.each(GRID[id]!.map((cell) => [cell.state, cell] as const))('state: %s', async (_state, cell) => {
      for (const actor of ACTORS) {
        const label = `${id} as ${actor} on ${cell.state}`;
        const expected = cell.expected[actor];
        const succeeds = expected >= 200 && expected < 300;
        const readOnly = entry.method === 'GET';
        if (succeeds && !readOnly) {
          // An allowed write: a fresh ticket, so one cell never disturbs another.
          const ticketId = cell.state === 'none' ? undefined : await ticketIn(writes, cell.state);
          const before = await auditCount(writes);
          const who = writes.actors[actor];
          const response = await send(entry, { slug: writes.slug, ticketId }, who, { body: bodyFor(entry, writes) });
          expect(response.status, label).toBe(expected);
          expect(await auditCount(writes), `${label}: an allowed write leaves an audit event`).toBeGreaterThan(before);
        } else if (readOnly && succeeds) {
          const ticketId = cell.state === 'none' ? undefined : home.tickets[cell.state];
          const response = await send(entry, { slug: home.slug, ticketId }, home.actors[actor]);
          expect(response.status, label).toBe(expected);
        } else {
          const ticketId = cell.state === 'none' ? undefined : home.tickets[cell.state];
          const response = await refused(label, () =>
            send(entry, { slug: home.slug, ticketId }, home.actors[actor], { body: bodyFor(entry, home) }),
          );
          expect(response.status, label).toBe(expected);
          if (expected === 404) expect(response.body, label).toEqual(NOT_FOUND);
        }
      }
    });
  });

  // --- Outsiders: no membership, the wrong kind, another organization (TEN-7, INV-7) --------------

  interface Outsider {
    readonly name: string;
    readonly session: () => Session | null;
    readonly slug: () => string;
    /** [staff route, customer route]; null skips a pair where the person is a legitimate member. */
    readonly expected: readonly [number | null, number | null];
  }
  const outsiders: Outsider[] = [
    { name: 'no session', session: () => null, slug: () => home.slug, expected: [401, 401] },
    { name: 'a verified user with no membership', session: () => stranger, slug: () => home.slug, expected: [404, 404] },
    { name: 'an unknown organization', session: () => stranger, slug: () => `m3-6-${randomUUID().slice(0, 8)}`, expected: [404, 404] },
    { name: 'a malformed slug', session: () => stranger, slug: () => 'Not_A_Slug!', expected: [404, 404] },
    { name: 'fixture V, an agent in B, on this organization', session: () => fixtureV, slug: () => home.slug, expected: [404, 404] },
    { name: "another organization's admin", session: () => elsewhere.actors.admin, slug: () => home.slug, expected: [404, 404] },
    { name: "another organization's customer", session: () => elsewhere.actors.customer, slug: () => home.slug, expected: [404, 404] },
    { name: 'an Agent of home who is a customer of elsewhere, on elsewhere', session: () => dual, slug: () => elsewhere.slug, expected: [403, null] },
    { name: 'the same person, on home, where they are an Agent', session: () => dual, slug: () => home.slug, expected: [null, 403] },
    { name: 'fixture W, deactivated in A', session: () => fixtureW, slug: () => ORG_A_SLUG, expected: [404, 404] },
    { name: 'fixture X, a customer in A', session: () => fixtureX, slug: () => ORG_A_SLUG, expected: [403, null] },
    { name: 'fixture Y, a deactivated customer in B', session: () => fixtureY, slug: () => ORG_B_SLUG, expected: [404, 404] },
  ];

  describe.each(TENANT_ROUTES.map((entry) => [routeId(entry), entry] as const))('%s: outsiders (TEN-7)', (id, entry) => {
    it('every outsider is turned away, and nothing changes', async () => {
      const column = entry.access === 'staff' ? 0 : 1;
      for (const outsider of outsiders) {
        const expected = outsider.expected[column];
        if (expected === null) continue;
        const label = `${id}: ${outsider.name}`;
        const ticketId = entry.path.includes(':ticketId') ? home.tickets.open : undefined;
        const response = await refused(label, () =>
          send(entry, { slug: outsider.slug(), ticketId }, outsider.session(), { body: bodyFor(entry, home) }),
        );
        expect(response.status, label).toBe(expected);
        if (expected === 404) expect(response.body, label).toEqual(NOT_FOUND);
      }
    });
  });

  // --- Foreign, unknown and malformed ticket IDs (TEN-7, CUS-2, CUS-3, CUS-4) --------------------

  describe.each(Object.keys(ID_EXPECTED).map((id) => [id, TENANT_ROUTES.find((entry) => routeId(entry) === id)!] as const))(
    '%s: another organization\'s ticket ID',
    (id, entry) => {
      it('reads exactly like an unknown ID, for every role, and writes nothing', async () => {
        for (const actor of ACTORS) {
          const expected = ID_EXPECTED[id]![actor];
          const answers: { status: number; body: unknown }[] = [];
          for (const [kind, ticketId] of [
            ['another organization', elsewhere.tickets.open],
            ['an unknown UUID', randomUUID()],
            ['a reference number', 'RAI-1'],
          ] as const) {
            const label = `${id} as ${actor} with ${kind}`;
            const response = await refused(label, () =>
              send(entry, { slug: home.slug, ticketId }, home.actors[actor], { body: bodyFor(entry, home) }),
            );
            // A malformed ID is rejected by the path parameter's UUID check, before the permission
            // check, so it is 404 even where a well-formed ID gives an Agent 403 on assign. It
            // says nothing about whether a ticket exists, so it leaks nothing.
            const malformed = kind === 'a reference number' && expected === 403 && id.endsWith('/assign') && actor.startsWith('agent');
            expect(response.status, label).toBe(malformed ? 404 : expected);
            if (expected === 404 || malformed) expect(response.body, label).toEqual(NOT_FOUND);
            if (!malformed) answers.push({ status: response.status, body: response.body });
          }
          // Another organization's ID, an unknown UUID and (where the same check applies) a malformed
          // one are indistinguishable: same status, same body.
          expect(answers[0], `${id} as ${actor}`).toEqual(answers[1]);
          if (answers[2]) expect(answers[1], `${id} as ${actor}`).toEqual(answers[2]);
        }
      });

      if (entry.access === 'customer') {
        it("a customer of elsewhere who is also staff of home cannot reach home's ticket through elsewhere", async () => {
          const label = `${id} as the dual person on elsewhere with a home ticket`;
          const response = await refused(label, () => send(entry, { slug: elsewhere.slug, ticketId: home.tickets.open }, dual));
          expect(response.status, label).toBe(404);
          expect(response.body, label).toEqual(NOT_FOUND);
        });
      }
    },
  );

  describe('assign: a member ID of another organization or unknown (INV-2, TEN-7)', () => {
    it('is one 422 for every cause, with the same body, and nothing changes', async () => {
      const entry = TENANT_ROUTES.find((route) => route.path.endsWith('/assign'))!;
      const bodies: unknown[] = [];
      for (const actor of ['admin', 'manager'] as const) {
        for (const [kind, assigneeId] of [
          ['a member of another organization', elsewhere.actors.agent.membershipId],
          ['an unknown member', randomUUID()],
          ['a customer of this organization', home.actors.customer.membershipId],
        ] as const) {
          const label = `assign as ${actor} to ${kind}`;
          const response = await refused(label, () =>
            send(entry, { slug: home.slug, ticketId: home.tickets.in_progress }, home.actors[actor], { body: { assigneeId } }),
          );
          expect(response.status, label).toBe(422);
          bodies.push(response.body);
        }
      }
      for (const body of bodies) expect(body).toEqual(bodies[0]);
    });
  });

  // --- CSRF on every state-changing tenant route (AUTH-1, ARCHITECTURE §6.3) -----------------------

  describe.each(
    TENANT_ROUTES.filter((entry) => entry.method === 'POST' && entry.csrf === 'default').map((entry) => [routeId(entry), entry] as const),
  )('%s: CSRF', (id, entry) => {
    it('a missing or wrong Origin, a missing or wrong token, another session\'s token and a missing cookie are refused', async () => {
      const actor = entry.access === 'staff' ? home.actors.admin : home.actors.customer;
      const other = entry.access === 'staff' ? home.actors.manager : home.actors.customer2;
      const target = { slug: home.slug, ticketId: entry.path.includes(':ticketId') ? home.tickets.open : undefined };
      const cases: [string, Overrides, number][] = [
        ['no Origin', { origin: null }, 403],
        ['a foreign Origin', { origin: 'http://evil.example' }, 403],
        ['no CSRF token', { csrf: null }, 403],
        ['a wrong CSRF token', { csrf: 'not-the-token' }, 403],
        ["another session's CSRF token", { csrf: other.csrfToken }, 403],
        ['no cookie', { cookie: null }, 401],
      ];
      for (const [name, overrides, expected] of cases) {
        const label = `${id}: ${name}`;
        const response = await refused(label, () => send(entry, target, actor, { body: bodyFor(entry, home), overrides }));
        expect(response.status, label).toBe(expected);
      }
    });
  });
});
