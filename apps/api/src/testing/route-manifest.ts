// Every HTTP route of the API, as data (M3-6; PRD TEN-7, TEN-11, AUTH-1; ARCHITECTURE §6.1).
//
// Three suites read this list, so a route cannot be added without them noticing:
// - route-coverage.spec.ts compares it with the controllers' decorators and fails for a route with
//   no row here, a row with no route, a CSRF policy that disagrees, and a route under /app or
//   /portal that lacks the matching @TenantRoute;
// - route-matrix.integration.spec.ts runs every `staff` and `customer` row against the role grid;
// - test/auth-unverified.e2e-spec.ts runs every route that needs a signed-in user against
//   unverified tokens (AUTH-1).
// Data only: no test library is imported, so the file is safe to compile into the build.

/**
 * Who may call the route:
 * - `staff` / `customer`: `@TenantRoute`, an active membership of that kind in the URL's organization;
 * - `user`: any signed-in, verified user, with no organization in play;
 * - `session-if-present`: sign-out, which works with or without a session;
 * - `refresh-cookie`: redeems the refresh cookie, not the access cookie;
 * - `public`: no session at all.
 */
export type RouteAccess = 'staff' | 'customer' | 'user' | 'session-if-present' | 'refresh-cookie' | 'public';

/** `default`: Origin, a session and the CSRF token; `origin-only` and `session-if-present` are relaxed with @Csrf; `none`: a GET. */
export type RouteCsrf = 'default' | 'origin-only' | 'session-if-present' | 'none';

export interface RouteEntry {
  readonly method: 'GET' | 'POST';
  /** The served path, with `:params`. Everything is under /api/v1 except the readiness probe. */
  readonly path: string;
  readonly access: RouteAccess;
  readonly csrf: RouteCsrf;
  /** A valid body for a POST, so a request gets past validation when the test needs it to. */
  readonly body?: object;
  readonly query?: Readonly<Record<string, string>>;
  /** Required for a route under /app or /portal that is not behind its @TenantRoute. */
  readonly reason?: string;
}

export const ROUTE_MANIFEST: readonly RouteEntry[] = [
  // Readiness and auth (ARCHITECTURE §6.3).
  { method: 'GET', path: '/health/ready', access: 'public', csrf: 'none' },
  { method: 'POST', path: '/api/v1/auth/sign-up', access: 'public', csrf: 'origin-only' },
  { method: 'POST', path: '/api/v1/auth/verify-email', access: 'public', csrf: 'origin-only' },
  { method: 'POST', path: '/api/v1/auth/sign-in', access: 'public', csrf: 'origin-only' },
  { method: 'POST', path: '/api/v1/auth/refresh', access: 'refresh-cookie', csrf: 'origin-only' },
  { method: 'POST', path: '/api/v1/auth/sign-out', access: 'session-if-present', csrf: 'session-if-present' },
  { method: 'GET', path: '/api/v1/auth/session', access: 'user', csrf: 'none' },

  // Organizations and customer registration (M2-3, M2-4).
  { method: 'POST', path: '/api/v1/organizations', access: 'user', csrf: 'default', body: { name: 'Nope Co', slug: 'nope-co-zz' } },
  { method: 'GET', path: '/api/v1/organizations', access: 'user', csrf: 'none' },
  {
    method: 'POST',
    path: '/api/v1/portal/:orgSlug/registration',
    access: 'user',
    csrf: 'default',
    reason: 'The caller is not a member yet: registration is what creates the Customer membership (CUS-1, AUTH-4).',
  },

  // Tenant context (M2-1).
  { method: 'GET', path: '/api/v1/app/:orgSlug/context', access: 'staff', csrf: 'none' },
  { method: 'GET', path: '/api/v1/portal/:orgSlug/context', access: 'customer', csrf: 'none' },

  // Customer tickets (M3-3).
  { method: 'GET', path: '/api/v1/portal/:orgSlug/tickets', access: 'customer', csrf: 'none' },
  { method: 'POST', path: '/api/v1/portal/:orgSlug/tickets', access: 'customer', csrf: 'default', body: { subject: 'Nope', body: 'Nope' } },
  { method: 'GET', path: '/api/v1/portal/:orgSlug/tickets/:ticketId', access: 'customer', csrf: 'none' },
  { method: 'POST', path: '/api/v1/portal/:orgSlug/tickets/:ticketId/messages', access: 'customer', csrf: 'default', body: { body: 'Nope' } },

  // Staff tickets: reads (M3-4), commands (M3-5a), replies and notes (M3-5b), assignees (M3-5a-2).
  { method: 'GET', path: '/api/v1/app/:orgSlug/tickets', access: 'staff', csrf: 'none', query: { queue: 'all' } },
  { method: 'GET', path: '/api/v1/app/:orgSlug/tickets/:ticketId', access: 'staff', csrf: 'none' },
  { method: 'POST', path: '/api/v1/app/:orgSlug/tickets/:ticketId/claim', access: 'staff', csrf: 'default', body: {} },
  {
    method: 'POST',
    path: '/api/v1/app/:orgSlug/tickets/:ticketId/assign',
    access: 'staff',
    csrf: 'default',
    body: { assigneeId: '6f1c2a9e-5555-4000-8000-000000000006' },
  },
  { method: 'POST', path: '/api/v1/app/:orgSlug/tickets/:ticketId/unassign', access: 'staff', csrf: 'default', body: {} },
  { method: 'POST', path: '/api/v1/app/:orgSlug/tickets/:ticketId/resolve', access: 'staff', csrf: 'default', body: {} },
  { method: 'POST', path: '/api/v1/app/:orgSlug/tickets/:ticketId/replies', access: 'staff', csrf: 'default', body: { body: 'Nope' } },
  { method: 'POST', path: '/api/v1/app/:orgSlug/tickets/:ticketId/notes', access: 'staff', csrf: 'default', body: { body: 'Nope' } },
  { method: 'GET', path: '/api/v1/app/:orgSlug/assignees', access: 'staff', csrf: 'none' },
];

/** `GET /api/v1/app/:orgSlug/tickets`: the key used by every suite. */
export const routeId = (entry: Pick<RouteEntry, 'method' | 'path'>): string => `${entry.method} ${entry.path}`;

/** Routes that need a verified signed-in user (AUTH-1): everything except the public, refresh and sign-out routes. */
export const IDENTITY_ROUTES: readonly RouteEntry[] = ROUTE_MANIFEST.filter(
  (entry) => entry.access === 'user' || entry.access === 'staff' || entry.access === 'customer',
);

export const TENANT_ROUTES: readonly RouteEntry[] = ROUTE_MANIFEST.filter(
  (entry) => entry.access === 'staff' || entry.access === 'customer',
);
