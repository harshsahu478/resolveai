// Static checks over repositories/tickets.ts (no database needed; M3-2).
//
// - It must not import @resolveai/domain or NestJS: the repositories store and read, and the rules
//   live in the domain (ARCHITECTURE §4.1). The API joins the two.
// - Every descending sort says NULLS LAST. The queue indexes are created that way (Drizzle's
//   default for DESC), and a plain DESC sorts NULLS FIRST, which they can't serve.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(import.meta.dirname, 'tickets.ts'), 'utf8');
const code = source
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');

describe('repositories/tickets.ts', () => {
  it('imports nothing from the domain package or NestJS', () => {
    const imports = [...code.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]!);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((specifier) => /^@resolveai\/domain|^@nestjs\//.test(specifier))).toEqual([]);
  });

  it('writes every descending sort as DESC NULLS LAST', () => {
    expect(code).toMatch(/desc nulls last/);
    expect(code.match(/\bdesc\b(?!\s+nulls\s+last)/gi)).toBeNull();
  });
});
