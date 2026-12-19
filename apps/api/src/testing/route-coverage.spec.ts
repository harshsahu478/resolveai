// A route cannot be added without a manifest row (M3-6; PRD TEN-7, TEN-11, AUTH-1).
//
// Reads every controller's source (no database, no Nest application) and compares what it
// declares with ROUTE_MANIFEST. Also pins the tenant rule: everything under /app/:orgSlug is
// `@TenantRoute('staff')` and everything under /portal/:orgSlug is `@TenantRoute('customer')`,
// except the registration route, whose reason is written in the manifest.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { IDENTITY_ROUTES, ROUTE_MANIFEST, type RouteCsrf, routeId, TENANT_ROUTES } from './route-manifest.js';

const srcRoot = join(import.meta.dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.spec.ts') ? [path] : [];
  });
}

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

interface Found {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly tenant: 'staff' | 'customer' | null;
  readonly csrf: RouteCsrf;
}

const unsupported: string[] = [];

/** The paths excluded from the global prefix, read from app-setup.ts. */
function prefixExclusions(): string[] {
  const setup = stripComments(readFileSync(join(srcRoot, 'app-setup.ts'), 'utf8'));
  const list = /exclude:\s*\[([^\]]*)\]/.exec(setup)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]!);
}

function discover(): Found[] {
  const exclusions = prefixExclusions();
  const found: Found[] = [];
  for (const file of sourceFiles(srcRoot)) {
    const text = stripComments(readFileSync(file, 'utf8'));
    const controllers = [...text.matchAll(/@Controller\(\s*(?:'([^']*)')?\s*\)/g)];
    for (const [index, controller] of controllers.entries()) {
      const end = controllers[index + 1]?.index ?? text.length;
      const block = text.slice(controller.index + controller[0].length, end);
      const classAt = block.search(/export class \w+/);
      const classTenant = /@TenantRoute\('(staff|customer)'\)/.exec(block.slice(0, classAt))?.[1] as Found['tenant'] | undefined;
      const body = block.slice(classAt);
      for (const decorator of body.matchAll(/@(Get|Post|Put|Patch|Delete|All|Head|Options)\(\s*(?:'([^']*)')?\s*\)/g)) {
        if (decorator[1] !== 'Get' && decorator[1] !== 'Post') {
          unsupported.push(`${relative(srcRoot, file)}: @${decorator[1]}`);
          continue;
        }
        // The decorators of one method run from this one to the method's own signature.
        const after = body.slice(decorator.index + decorator[0].length);
        const signature = after.search(/^\s{2}(?:async\s+)?[A-Za-z_]\w*\s*\(/m);
        const window = after.slice(0, signature === -1 ? after.length : signature);
        const methodTenant = /@TenantRoute\('(staff|customer)'\)/.exec(window)?.[1] as Found['tenant'] | undefined;
        const csrf = /@Csrf\('([^']+)'\)/.exec(window)?.[1] as RouteCsrf | undefined;
        const joined = [controller[1] ?? '', decorator[2] ?? ''].filter(Boolean).join('/');
        const excluded = exclusions.includes(joined);
        const method = decorator[1]!.toUpperCase();
        const path = `/${excluded ? '' : 'api/v1/'}${joined}`;
        found.push({
          id: `${method} ${path}`,
          method,
          path,
          tenant: methodTenant ?? classTenant ?? null,
          csrf: method === 'GET' ? 'none' : (csrf ?? 'default'),
        });
      }
    }
  }
  return found;
}

const discovered = discover();
const manifestById = new Map(ROUTE_MANIFEST.map((entry) => [routeId(entry), entry]));

/** The only routes under /app or /portal that may sit outside their @TenantRoute. */
const OUTSIDE_TENANT_GUARD = ['POST /api/v1/portal/:orgSlug/registration'];

describe('the route manifest matches the controllers (M3-6)', () => {
  it('scans the source tree (guards against silently finding nothing)', () => {
    expect(discovered.length).toBeGreaterThanOrEqual(25);
    expect(discovered.map((route) => route.id)).toContain('POST /api/v1/app/:orgSlug/tickets/:ticketId/replies');
  });

  it('every @Controller sits in a *.controller.ts file, and no route uses a method the manifest does not model', () => {
    const offenders = sourceFiles(srcRoot).filter(
      (file) => !file.endsWith('.controller.ts') && /@Controller\(/.test(stripComments(readFileSync(file, 'utf8'))),
    );
    expect(offenders.map((file) => relative(srcRoot, file))).toEqual([]);
    expect(unsupported).toEqual([]);
  });

  it('every route has a manifest row: add one (and its grid cells) before adding a route', () => {
    const missing = discovered.map((route) => route.id).filter((id) => !manifestById.has(id));
    expect(missing).toEqual([]);
  });

  it('every manifest row is a real route, with no duplicates', () => {
    const ids = ROUTE_MANIFEST.map(routeId);
    expect(new Set(ids).size).toBe(ids.length);
    const real = new Set(discovered.map((route) => route.id));
    expect(ids.filter((id) => !real.has(id))).toEqual([]);
  });

  it('the CSRF policy of every route is the one the manifest records', () => {
    for (const route of discovered) {
      expect(route.csrf, route.id).toBe(manifestById.get(route.id)?.csrf);
    }
  });

  it('the guard of every route is the one the manifest records: @TenantRoute(kind) for staff and customer, none otherwise', () => {
    for (const route of discovered) {
      const entry = manifestById.get(route.id)!;
      const expected = entry.access === 'staff' || entry.access === 'customer' ? entry.access : null;
      expect(route.tenant, route.id).toBe(expected);
    }
  });

  it('everything under /app/:orgSlug is a staff route and everything under /portal/:orgSlug a customer route', () => {
    const wrong = discovered
      .filter((route) => route.path.startsWith('/api/v1/app/:orgSlug') || route.path.startsWith('/api/v1/portal/:orgSlug'))
      .filter((route) => !OUTSIDE_TENANT_GUARD.includes(route.id))
      .filter((route) => route.tenant !== (route.path.startsWith('/api/v1/app/') ? 'staff' : 'customer'));
    expect(wrong.map((route) => route.id)).toEqual([]);
  });

  it('a route outside its tenant guard is on the allowlist and says why', () => {
    const outside = ROUTE_MANIFEST.filter(
      (entry) =>
        (entry.path.startsWith('/api/v1/app/:orgSlug') || entry.path.startsWith('/api/v1/portal/:orgSlug')) &&
        entry.access !== 'staff' &&
        entry.access !== 'customer',
    );
    expect(outside.map(routeId)).toEqual(OUTSIDE_TENANT_GUARD);
    for (const entry of outside) expect(entry.reason?.trim().length, routeId(entry)).toBeGreaterThan(20);
  });

  it('a POST that needs a body in the manifest has one, and every tenant route is listed for the grid', () => {
    for (const entry of ROUTE_MANIFEST.filter((route) => route.method === 'POST' && route.csrf === 'default')) {
      if (entry.path.endsWith('/registration')) continue; // takes no body
      expect(entry.body, routeId(entry)).toBeDefined();
    }
    expect(TENANT_ROUTES.length).toBe(ROUTE_MANIFEST.filter((entry) => entry.access === 'staff' || entry.access === 'customer').length);
    expect(IDENTITY_ROUTES.length).toBeGreaterThan(TENANT_ROUTES.length);
  });
});
