// The identity port before sign-in exists (M2-1). Production code must have no way to turn on a
// fake identity: the only fake is defined in test files and enters through overrideProvider.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { NoIdentityResolver } from './identity.js';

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

describe('NoIdentityResolver', () => {
  it('never resolves a user', async () => {
    await expect(new NoIdentityResolver().resolve()).resolves.toBeNull();
  });
});

describe('identity static checks', () => {
  it('scans the API source (guards against silently scanning nothing)', () => {
    expect(files).toContain('src/common/identity.ts');
    expect(files).toContain('src/tenancy/tenancy.module.ts');
  });

  it('FakeIdentityResolver appears only in test files', () => {
    const users = files.filter((file) => read(file).includes('FakeIdentityResolver'));
    expect(users.filter((file) => !isTestFile(file))).toEqual([]);
  });

  it('outside tests, IDENTITY_RESOLVER is provided once, by NoIdentityResolver', () => {
    const providers = files.filter((file) => !isTestFile(file) && /provide:\s*IDENTITY_RESOLVER/.test(read(file)));
    expect(providers).toEqual(['src/tenancy/tenancy.module.ts']);
    expect(read('src/tenancy/tenancy.module.ts')).toMatch(
      /provide:\s*IDENTITY_RESOLVER,\s*useClass:\s*NoIdentityResolver\s*\}/,
    );
  });

  it('the identity port and the membership guard read no environment variables', () => {
    for (const file of ['src/common/identity.ts', 'src/tenancy/org-membership.guard.ts', 'src/tenancy/tenancy.module.ts']) {
      expect(read(file), file).not.toMatch(/process\.env|readConfig|loadEnvFile/);
    }
  });
});
