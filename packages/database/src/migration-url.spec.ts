import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertOwnerUrl, readMigrationUrl, requestsDatabase, resolveMigrationUrl } from './migration-url.js';

// Fake credentials: the guard's errors must never contain any part of them.
const SECRET_PASSWORD = 'fake-secret-pw-91c3';
const SECRET_HOST = 'db-host-7d2e.internal';
const ownerUrl = `postgres://resolveai_owner:${SECRET_PASSWORD}@${SECRET_HOST}:5432/resolveai`;

/** The error message `fn` throws, after checking that it leaks nothing from the URL. */
function errorMessage(fn: () => unknown, leakedParts: string[] = []): string {
  let message: string | undefined;
  try {
    fn();
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message, 'expected an error').toBeDefined();
  for (const part of [SECRET_PASSWORD, SECRET_HOST, '5432', ...leakedParts]) {
    expect(message).not.toContain(part);
  }
  return message!;
}

describe('assertOwnerUrl', () => {
  it('accepts a postgres:// or postgresql:// URL for resolveai_owner', () => {
    expect(() => assertOwnerUrl(ownerUrl)).not.toThrow();
    expect(() => assertOwnerUrl(ownerUrl.replace('postgres://', 'postgresql://'))).not.toThrow();
  });

  it('accepts a percent-encoded resolveai_owner', () => {
    expect(() => assertOwnerUrl(ownerUrl.replace('resolveai_owner', 'resolveai%5Fowner'))).not.toThrow();
  });

  it.each([
    ['a superuser', 'postgres'],
    ['the runtime role', 'resolveai_app'],
    ['the CI superuser', 'resolveai_ci'],
    ['a different case', 'RESOLVEAI_OWNER'],
    ['a longer name', 'resolveai_owner2'],
  ])('refuses %s without printing the URL', (_label, user) => {
    // The refused username itself is not printed either.
    const message = errorMessage(() => assertOwnerUrl(ownerUrl.replace('resolveai_owner', user)), [user]);
    expect(message).toBe('MIGRATION_DATABASE_URL must connect as resolveai_owner, the migration owner role; refusing to run');
  });

  it('refuses a URL with no username', () => {
    const message = errorMessage(() => assertOwnerUrl(`postgres://${SECRET_HOST}:5432/resolveai`));
    expect(message).toContain('must connect as resolveai_owner');
  });

  it('refuses a user query parameter that overrides the owner', () => {
    const message = errorMessage(() => assertOwnerUrl(`${ownerUrl}?user=postgres`));
    expect(message).toContain('must connect as resolveai_owner');
    expect(() => assertOwnerUrl(`${ownerUrl}?user=resolveai_owner`)).not.toThrow();
  });

  it('refuses a username that is not valid percent-encoding', () => {
    const message = errorMessage(() => assertOwnerUrl(`postgres://%E0%A4%A:${SECRET_PASSWORD}@${SECRET_HOST}:5432/resolveai`));
    expect(message).toContain('must connect as resolveai_owner');
  });

  it('refuses a URL that is not a postgres URL', () => {
    const message = errorMessage(() => assertOwnerUrl(ownerUrl.replace('postgres://', 'mysql://')));
    expect(message).toBe('MIGRATION_DATABASE_URL must start with postgres:// or postgresql://');
  });

  it('refuses something that is not a URL', () => {
    const message = errorMessage(() => assertOwnerUrl(`not a url ${SECRET_PASSWORD} ${SECRET_HOST}`));
    expect(message).toBe('MIGRATION_DATABASE_URL is not a valid URL');
  });
});

describe('resolveMigrationUrl', () => {
  it('refuses a database command when no URL is set', () => {
    expect(() => resolveMigrationUrl(undefined, true)).toThrow(/MIGRATION_DATABASE_URL is required for this command/);
  });

  it('lets generate and check run without a URL', () => {
    expect(resolveMigrationUrl(undefined, false)).toBeUndefined();
  });

  it('returns a valid owner URL', () => {
    expect(resolveMigrationUrl(ownerUrl, true)).toBe(ownerUrl);
  });

  it('checks a URL that is set even when the command needs no database', () => {
    const wrong = ownerUrl.replace('resolveai_owner', 'postgres');
    errorMessage(() => resolveMigrationUrl(wrong, false));
    errorMessage(() => resolveMigrationUrl(wrong, true));
  });
});

describe('requestsDatabase', () => {
  const bin = ['node', '/path/to/drizzle-kit/bin.cjs'];

  it.each(['migrate', 'push', 'pull', 'introspect', 'studio'])('is true for %s', (command) => {
    expect(requestsDatabase([...bin, command])).toBe(true);
  });

  it.each(['generate', 'check', 'up'])('is false for %s', (command) => {
    expect(requestsDatabase([...bin, command, '--name=x'])).toBe(false);
  });

  it('is false with no command', () => {
    expect(requestsDatabase(bin)).toBe(false);
  });
});

describe('readMigrationUrl', () => {
  const dir = mkdtempSync(join(tmpdir(), 'resolveai-migration-url-'));
  const envFile = join(dir, 'migration-test.env');
  writeFileSync(
    envFile,
    `MIGRATION_DATABASE_URL=${ownerUrl}\nDATABASE_URL=postgres://resolveai_app:other@localhost/resolveai\n`,
  );

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('prefers the environment over the file', () => {
    const fromEnv = 'postgres://resolveai_owner:shell@localhost/resolveai';
    expect(readMigrationUrl({ MIGRATION_DATABASE_URL: fromEnv }, envFile)).toBe(fromEnv);
  });

  it('reads only MIGRATION_DATABASE_URL from the file and leaves the environment untouched', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(readMigrationUrl(env, envFile)).toBe(ownerUrl);
    expect(env).toEqual({});
  });

  it('treats a missing file as not set', () => {
    expect(readMigrationUrl({}, join(dir, 'does-not-exist.env'))).toBeUndefined();
  });

  it('treats an empty value as not set', () => {
    const emptyFile = join(dir, 'empty.env');
    writeFileSync(emptyFile, 'MIGRATION_DATABASE_URL=\n');
    expect(readMigrationUrl({}, emptyFile)).toBeUndefined();
  });
});
