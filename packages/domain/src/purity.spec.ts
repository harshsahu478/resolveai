// ARCHITECTURE §4.1: the domain imports nothing but itself, so it runs anywhere and depends on no
// framework, ORM or SDK. The package has no runtime dependency either.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const packageRoot = resolve(import.meta.dirname, '..');
const sources = readdirSync(join(packageRoot, 'src')).filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'));

describe('the domain package is pure', () => {
  it('scans its own sources (guards against scanning nothing)', () => {
    expect(sources).toEqual(expect.arrayContaining(['lifecycle.ts', 'permissions.ts', 'invariants.ts', 'roles.ts', 'ticket.ts', 'index.ts']));
  });

  it.each(sources)('%s imports only other files of the package', (file) => {
    const text = readFileSync(join(packageRoot, 'src', file), 'utf8');
    const specifiers = [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
    expect(specifiers.filter((specifier) => !specifier?.startsWith('./'))).toEqual([]);
  });

  it('declares no runtime dependencies', () => {
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as Record<string, unknown>;
    expect(manifest.dependencies).toBeUndefined();
    expect(manifest.peerDependencies).toBeUndefined();
  });
});
