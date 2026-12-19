// Production code must have no way to turn on a fake identity or a fake auth provider: the fakes
// live in test files (or src/auth/testing/, imported only by tests) and enter through
// overrideProvider in @nestjs/testing. No env var, config flag or header switches them on.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const apiRoot = resolve(import.meta.dirname, '../..');

function apiSourceFiles(): string[] {
  return ['src', 'test']
    .map((folder) => join(apiRoot, folder))
    .filter((root) => existsSync(root))
    .flatMap((root) =>
      readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((file) => /\.ts$/.test(file))
        .map((file) => relative(apiRoot, join(root, file)).split(sep).join('/')),
    );
}

const files = apiSourceFiles();
const read = (file: string) => readFileSync(join(apiRoot, file), 'utf8');
const isTestFile = (file: string) => file.endsWith('.spec.ts') || file.endsWith('-spec.ts');
const inAuthTesting = (file: string) => file.startsWith('src/auth/testing/');
const productionFiles = files.filter((file) => !isTestFile(file) && !inAuthTesting(file));

describe('identity and auth static checks', () => {
  it('scans the API source (guards against silently scanning nothing)', () => {
    expect(files).toContain('src/common/identity.ts');
    expect(files).toContain('src/auth/auth.module.ts');
    expect(files).toContain('src/auth/testing/in-memory-auth-provider.ts');
  });

  it('FakeIdentityResolver appears only in test files', () => {
    const users = files.filter((file) => read(file).includes('FakeIdentityResolver'));
    expect(users.filter((file) => !isTestFile(file))).toEqual([]);
  });

  it('InMemoryAuthProvider and the auth contract appear only in tests and src/auth/testing/', () => {
    const users = files.filter((file) => /InMemoryAuthProvider|authProviderContract/.test(read(file)));
    expect(users.filter((file) => !isTestFile(file) && !inAuthTesting(file))).toEqual([]);
  });

  it('no production file imports from src/auth/testing/', () => {
    const importsTesting = /from\s+['"][^'"]*\/testing\/[^'"]*['"]/;
    expect(productionFiles.filter((file) => importsTesting.test(read(file)))).toEqual([]);
  });

  it('outside tests, IDENTITY_RESOLVER and AUTH_PROVIDER are each provided once, by the production classes', () => {
    const providing = (token: string) =>
      productionFiles.filter((file) => new RegExp(`provide:\\s*${token}\\b`).test(read(file)));
    expect(providing('IDENTITY_RESOLVER')).toEqual(['src/auth/auth.module.ts']);
    expect(providing('AUTH_PROVIDER')).toEqual(['src/auth/auth.module.ts']);
    const module = read('src/auth/auth.module.ts');
    expect(module).toMatch(/provide:\s*IDENTITY_RESOLVER,\s*useClass:\s*CookieIdentityResolver\s*\}/);
    expect(module).toMatch(/provide:\s*AUTH_PROVIDER,\s*useClass:\s*UnconfiguredAuthProvider\s*\}/);
  });

  it('the identity and auth wiring reads no environment variables (only auth-config.ts reads config)', () => {
    for (const file of [
      'src/common/identity.ts',
      'src/auth/auth.module.ts',
      'src/auth/auth-provider.ts',
      'src/auth/cookie-identity.resolver.ts',
      'src/auth/csrf.guard.ts',
      'src/tenancy/org-membership.guard.ts',
      'src/tenancy/tenancy.module.ts',
    ]) {
      expect(read(file), file).not.toMatch(/process\.env|readConfig|loadEnvFile/);
    }
  });
});
