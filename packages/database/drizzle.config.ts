// Drizzle Kit configuration (ARCHITECTURE §7.1, §11.2).
//
// Migrations are applied as the owner role `resolveai_owner`, never as the runtime role.
// The owner URL comes from MIGRATION_DATABASE_URL: the shell environment wins (that's how CI
// passes it); otherwise it is read from packages/database/.env, if that file exists.
// Only that one key is read from the file, and it is never copied into process.env, so no
// other credential in the file reaches drizzle-kit. Never put this URL in apps/*.
//
// The guard in src/migration-url.ts refuses any URL that doesn't connect as exactly
// resolveai_owner, and refuses database commands (migrate, push, …) when no URL is set.
// `generate` and `check` need no database and run without a URL.
import { resolve } from 'node:path';
import { defineConfig } from 'drizzle-kit';
import { readMigrationUrl, requestsDatabase, resolveMigrationUrl } from './src/migration-url.js';

// pnpm runs package scripts from packages/database, so .env resolves to packages/database/.env.
const migrationUrl = resolveMigrationUrl(
  readMigrationUrl(process.env, resolve(process.cwd(), '.env')),
  requestsDatabase(process.argv),
);

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  // Only ResolveAI's own schema is managed; anything else in the database is left alone.
  schemaFilter: ['resolveai'],
  // Migration history lives in its own schema, owned by resolveai_owner, with no access for the app.
  migrations: { schema: 'drizzle', table: '__drizzle_migrations' },
  ...(migrationUrl ? { dbCredentials: { url: migrationUrl } } : {}),
});
