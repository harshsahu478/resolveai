// Static checks over the repository's TypeScript source (no database needed).
//
// TEN-3: tenant context is set only transaction-locally. No source file may set an app.*
// setting at session level, either with a SET statement or with set_config(..., false).
//
// withSystemOrganizationContext skips the membership check, so every file that uses it must be
// on the allowlist below. Adding a file there is a review decision: only worker jobs (TEN-6) and
// the enrollment flows (organization creation, customer portal sign-up) qualify.
//
// withOrganizationSlugLookup lets a caller see an organization it is not a member of (by exact
// slug, ARCHITECTURE §11.2), so it has its own allowlist: only customer portal registration.
//
// setTestContext (testing/integration.ts) sets any context with no checks at all, so outside its
// own file it may appear only in test files (*.spec.ts).
//
// @resolveai/database/testing (testing/fixtures.ts) writes fixture rows, so only test files
// (*.spec.ts) may import it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../../..');
const thisFile = 'packages/database/src/tenant-static.spec.ts';

const systemContextAllowlist = new Set([
  'packages/database/src/tenant.ts', // defines it
  'packages/database/src/index.ts', // exports it
  'packages/database/src/tenant.spec.ts', // unit tests
  'packages/database/src/tenant-isolation.integration.spec.ts', // RLS tests
  'packages/database/src/testing/fixtures.ts', // shared test fixtures (test-only export)
  'packages/database/src/repositories/organizations.ts', // enrollment: organization creation (J1, TEN-8)
  'packages/database/src/repositories/portal.ts', // enrollment: customer portal registration (CUS-1)
  thisFile,
]);

const slugLookupAllowlist = new Set([
  'packages/database/src/tenant.ts', // defines it
  'packages/database/src/tenant-isolation.integration.spec.ts', // RLS tests
  'packages/database/src/repositories/portal.ts', // customer portal registration (CUS-1)
  thisFile,
]);

// Repo-relative paths (with /) of every .ts/.tsx file in the src and test folders of each app
// and package.
function sourceFiles(): string[] {
  const roots = ['apps', 'packages'].flatMap((top) =>
    readdirSync(join(repoRoot, top), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => ['src', 'test'].map((folder) => join(repoRoot, top, entry.name, folder))),
  );
  return roots
    .filter((root) => existsSync(root))
    .flatMap((root) =>
      readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.tsx?$/.test(file))
        .map((file) => relative(repoRoot, join(root, file)).split(sep).join('/')),
    );
}

const files = sourceFiles();
const read = (file: string) => readFileSync(join(repoRoot, file), 'utf8');

const sessionLevelSet = [
  /\bset\s+(session\s+)?app\./i, // SET app.x / SET SESSION app.x (SET LOCAL is transaction-local)
  /set_config\(\s*'app\.[^']*'\s*,[^,]*,\s*false\s*\)/i, // set_config('app.x', value, false)
];

describe('tenant context static checks', () => {
  it('scans the source tree (guards against silently scanning nothing)', () => {
    expect(files).toContain('packages/database/src/tenant.ts');
    expect(files).toContain('apps/api/src/main.ts');
  });

  it('TEN-3: no source file sets a tenant setting at session level', () => {
    const offenders = files
      .filter((file) => file !== thisFile)
      .filter((file) => sessionLevelSet.some((pattern) => pattern.test(read(file))));
    expect(offenders).toEqual([]);
  });

  it('withSystemOrganizationContext is used only by allowlisted files', () => {
    const users = files.filter((file) => read(file).includes('withSystemOrganizationContext'));
    expect(users.filter((file) => !systemContextAllowlist.has(file))).toEqual([]);
  });

  it('withOrganizationSlugLookup is used only by allowlisted files', () => {
    const users = files.filter((file) => read(file).includes('withOrganizationSlugLookup'));
    expect(users).toContain('packages/database/src/repositories/portal.ts');
    expect(users.filter((file) => !slugLookupAllowlist.has(file))).toEqual([]);
  });

  it('setTestContext is used only by its own file and by test files', () => {
    const users = files.filter((file) => read(file).includes('setTestContext'));
    expect(users).toContain('packages/database/src/testing/integration.ts');
    const allowed = (file: string) => file === 'packages/database/src/testing/integration.ts' || file.endsWith('.spec.ts');
    expect(users.filter((file) => !allowed(file))).toEqual([]);
  });

  it('the global users table is queried only by repositories/users.ts, the fixtures and tests', () => {
    const usersQuery = /\b(from|insert|update|delete|innerJoin|leftJoin|rightJoin|fullJoin)\(\s*users\b|resolveai\.users\b/;
    const users = files.filter((file) => usersQuery.test(read(file)));
    expect(users).toContain('packages/database/src/repositories/users.ts');
    const allowed = new Set(['packages/database/src/repositories/users.ts', 'packages/database/src/testing/fixtures.ts']);
    expect(users.filter((file) => !allowed.has(file) && !file.endsWith('.spec.ts'))).toEqual([]);
  });

  it('addMemberForTest is used only by its own file and by test files', () => {
    const users = files.filter((file) => read(file).includes('addMemberForTest'));
    expect(users).toContain('packages/database/src/testing/fixtures.ts');
    const allowed = (file: string) => file === 'packages/database/src/testing/fixtures.ts' || file === thisFile || file.endsWith('.spec.ts');
    expect(users.filter((file) => !allowed(file))).toEqual([]);
  });

  it('memberships.email is read and written only by allowlisted repository files (M3-5a-2, DATA-2)', () => {
    const withoutComments = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const column = /\bmemberships\.email\b|\bemail:\s*memberships\b/;
    const readers = files.filter((file) => !file.endsWith('.spec.ts') && column.test(withoutComments(file)));
    expect(readers).toEqual(['packages/database/src/repositories/membership-email.ts']);
    // The normalizer is the only way a value reaches the column: the two creation paths and the helper.
    const writers = files.filter(
      (file) => !file.endsWith('.spec.ts') && /\bnormalizeMembershipEmail\b/.test(withoutComments(file)),
    );
    expect(writers.sort()).toEqual([
      'packages/database/src/index.ts',
      'packages/database/src/repositories/membership-email.ts',
      'packages/database/src/repositories/organizations.ts',
      'packages/database/src/repositories/portal.ts',
    ]);
  });

  it('@resolveai/database/testing is imported only by test files', () => {
    const users = files
      .filter((file) => file !== thisFile)
      .filter((file) => read(file).includes('@resolveai/database/testing'));
    expect(users.filter((file) => !file.endsWith('.spec.ts'))).toEqual([]);
  });
});
