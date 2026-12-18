// Guard for the migration credential (TEN-5, ARCHITECTURE §11.2). Used by drizzle.config.ts.
//
// Migrations must run as the owner role. Running them as a superuser or as the runtime role by
// mistake would leave the schemas owned by the wrong role, which only an administrator can repair.
// So the URL is refused unless it connects as exactly resolveai_owner.
// Error messages are fixed text: they never include the URL or any part of it.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export const MIGRATION_OWNER_ROLE = 'resolveai_owner';

/** drizzle-kit commands that connect to a database; the others (generate, check, up) don't. */
const DATABASE_COMMANDS = new Set(['migrate', 'push', 'pull', 'introspect', 'studio']);

/**
 * MIGRATION_DATABASE_URL from the environment, or else from the given .env file.
 * Only that one key is read from the file, and the environment is never modified.
 * A missing file means "not set"; any other read error is rethrown.
 */
export function readMigrationUrl(env: NodeJS.ProcessEnv, envFilePath: string): string | undefined {
  const fromEnv = env.MIGRATION_DATABASE_URL;
  if (fromEnv) return fromEnv;
  try {
    return parseEnv(readFileSync(envFilePath, 'utf8')).MIGRATION_DATABASE_URL || undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** True if the drizzle-kit command line (process.argv) runs a command that needs a database. */
export function requestsDatabase(argv: readonly string[]): boolean {
  return argv.slice(2).some((arg) => DATABASE_COMMANDS.has(arg));
}

/** Throws unless `url` is a postgres URL that connects as exactly resolveai_owner. */
export function assertOwnerUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('MIGRATION_DATABASE_URL is not a valid URL');
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('MIGRATION_DATABASE_URL must start with postgres:// or postgresql://');
  }
  const notOwner = `MIGRATION_DATABASE_URL must connect as ${MIGRATION_OWNER_ROLE}, the migration owner role; refusing to run`;
  let username: string;
  try {
    username = decodeURIComponent(parsed.username);
  } catch {
    throw new Error(notOwner);
  }
  // The driver also accepts the user as a query parameter, which would override the one above.
  const queryUsers = parsed.searchParams.getAll('user');
  if (username !== MIGRATION_OWNER_ROLE || queryUsers.some((user) => user !== MIGRATION_OWNER_ROLE)) {
    throw new Error(notOwner);
  }
}

/**
 * The URL drizzle-kit should use, or undefined when no command needs one.
 * A URL that is set is always checked; a missing URL is an error only for database commands.
 */
export function resolveMigrationUrl(url: string | undefined, needsDatabase: boolean): string | undefined {
  if (url === undefined) {
    if (needsDatabase) {
      throw new Error(
        'MIGRATION_DATABASE_URL is required for this command (set it in the shell or in packages/database/.env)',
      );
    }
    return undefined;
  }
  assertOwnerUrl(url);
  return url;
}
