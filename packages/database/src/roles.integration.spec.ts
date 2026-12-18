// Database role checks (TEN-5, ARCHITECTURE §11.2, §13.3 S4 attribute part). Connects as the
// runtime role resolveai_app and proves what it can and cannot do, plus the owner's attributes.
// The RLS half of S4 (SET row_security = off against a tenant table) arrives with the first
// tenant table in M1-3.
//
// DATABASE_URL (as resolveai_app) comes from the shell, or else from packages/database/.env.
// Only that one key is read from the file; the migration owner's URL is never loaded here.
// Locally the suite skips without it; in CI (CI=true) a missing URL fails instead.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { type SQL, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from './client.js';

function readAppDatabaseUrl(): string | undefined {
  const fromShell = process.env.DATABASE_URL;
  if (fromShell) return fromShell;
  try {
    return parseEnv(readFileSync(resolve(import.meta.dirname, '../.env'), 'utf8')).DATABASE_URL;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

const databaseUrl = readAppDatabaseUrl();
// GitHub Actions sets CI=true.
const inCi = process.env.CI === 'true';

/** The SQLSTATE of a failed query. Drizzle wraps driver errors, so the code may be on `cause`. */
function sqlState(error: unknown): string {
  const own = (error as { code?: unknown } | null)?.code;
  if (typeof own === 'string') return own;
  const fromCause = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof fromCause === 'string' ? fromCause : 'unknown';
}

class AttemptSucceeded extends Error {}

describe.skipIf(!databaseUrl && !inCi)('database roles (integration, TEN-5, needs DATABASE_URL)', () => {
  let database: Database;

  beforeAll(() => {
    expect(databaseUrl, 'DATABASE_URL must be set when CI=true').toBeTruthy();
    database = createDatabase(databaseUrl!, { maxConnections: 1 });
  });

  afterAll(async () => {
    await database?.close();
  });

  async function rows(query: SQL): Promise<Record<string, unknown>[]> {
    return (await database.db.execute(query)).rows;
  }

  /**
   * Runs a statement that is expected to fail and returns its SQLSTATE, or 'succeeded'.
   * It always runs inside a transaction that is rolled back, so a statement that unexpectedly
   * succeeds (a table, a SET ROLE) leaves nothing behind on the pooled connection.
   */
  async function attempt(statement: string): Promise<string> {
    try {
      await database.db.transaction(async (tx) => {
        await tx.execute(sql.raw(statement));
        throw new AttemptSucceeded();
      });
    } catch (error) {
      return error instanceof AttemptSucceeded ? 'succeeded' : sqlState(error);
    }
    return 'succeeded';
  }

  it('T0: connects as resolveai_app (so the checks below are about the runtime role)', async () => {
    expect(await rows(sql`select current_user as role`)).toEqual([{ role: 'resolveai_app' }]);
  });

  it('T1: resolveai_app has exactly the attributes of ARCHITECTURE §11.2', async () => {
    const result = await rows(sql`
      select rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
      from pg_catalog.pg_roles where rolname = 'resolveai_app'`);
    expect(result).toEqual([
      {
        rolcanlogin: true,
        rolsuper: false,
        rolinherit: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
      },
    ]);
  });

  it('T2: resolveai_app is a member of no role', async () => {
    const result = await rows(sql`
      select count(*)::int as memberships from pg_catalog.pg_auth_members
      where member = (select oid from pg_catalog.pg_roles where rolname = 'resolveai_app')`);
    expect(result).toEqual([{ memberships: 0 }]);
  });

  it('T3: resolveai_app owns nothing', async () => {
    const result = await rows(sql`
      select
        (select count(*) from pg_catalog.pg_class where relowner = r.oid)::int as relations,
        (select count(*) from pg_catalog.pg_namespace where nspowner = r.oid)::int as schemas,
        (select count(*) from pg_catalog.pg_database where datdba = r.oid)::int as databases,
        (select count(*) from pg_catalog.pg_proc where proowner = r.oid)::int as functions,
        (select count(*) from pg_catalog.pg_type where typowner = r.oid)::int as types
      from pg_catalog.pg_roles r where r.rolname = 'resolveai_app'`);
    expect(result).toEqual([{ relations: 0, schemas: 0, databases: 0, functions: 0, types: 0 }]);
  });

  it('T4: the resolveai and drizzle schemas are owned by resolveai_owner', async () => {
    const result = await rows(sql`
      select nspname as schema, pg_catalog.pg_get_userbyid(nspowner) as owner
      from pg_catalog.pg_namespace where nspname in ('resolveai', 'drizzle') order by nspname`);
    expect(result).toEqual([
      { schema: 'drizzle', owner: 'resolveai_owner' },
      { schema: 'resolveai', owner: 'resolveai_owner' },
    ]);
  });

  it('T5: the migration history table is owned by resolveai_owner', async () => {
    const result = await rows(sql`
      select pg_catalog.pg_get_userbyid(c.relowner) as owner
      from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'drizzle' and c.relname = '__drizzle_migrations'`);
    expect(result).toEqual([{ owner: 'resolveai_owner' }]);
  });

  it('T6: resolveai_app has USAGE on resolveai only, and no CREATE anywhere', async () => {
    const result = await rows(sql`
      select
        has_schema_privilege('resolveai', 'USAGE') as resolveai_usage,
        has_schema_privilege('resolveai', 'CREATE') as resolveai_create,
        has_schema_privilege('drizzle', 'USAGE') as drizzle_usage,
        has_schema_privilege('drizzle', 'CREATE') as drizzle_create,
        has_database_privilege(current_database(), 'CREATE') as database_create`);
    expect(result).toEqual([
      {
        resolveai_usage: true,
        resolveai_create: false,
        drizzle_usage: false,
        drizzle_create: false,
        database_create: false,
      },
    ]);
  });

  it.each([
    ['create a table in resolveai', 'create table resolveai.roles_probe (id int)'],
    ['create a table in public', 'create table public.roles_probe (id int)'],
    ['create a schema', 'create schema roles_probe'],
    ['create a role', 'create role roles_probe'],
    ['take ownership of the resolveai schema', 'alter schema resolveai owner to resolveai_app'],
    ['switch to the owner role', 'set local role resolveai_owner'],
    ['read the migration history', 'select * from drizzle.__drizzle_migrations'],
  ])('T7: resolveai_app cannot %s (insufficient privilege, 42501)', async (_action, statement) => {
    expect(await attempt(statement)).toBe('42501');
  });

  it('T8: resolveai_owner has exactly the bootstrap attributes', async () => {
    const result = await rows(sql`
      select rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
      from pg_catalog.pg_roles where rolname = 'resolveai_owner'`);
    expect(result).toEqual([
      {
        rolcanlogin: true,
        rolsuper: false,
        rolinherit: false,
        rolcreaterole: true,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
      },
    ]);
  });

  it('T9: resolveai_owner administers exactly resolveai_app, with no SET or INHERIT', async () => {
    // Every membership of the owner, in any role, from any grantor. A non-superuser can administer
    // a role only through a membership row with admin_option, so exactly this one row means the
    // owner administers resolveai_app and nothing else, belongs to no other role (predefined
    // roles included), and cannot SET ROLE to the app or inherit its privileges.
    const result = await rows(sql`
      select r.rolname as role, m.admin_option, m.set_option, m.inherit_option
      from pg_catalog.pg_auth_members as m
      join pg_catalog.pg_roles as r on r.oid = m.roleid
      where m.member = (select oid from pg_catalog.pg_roles where rolname = 'resolveai_owner')
      order by r.rolname`);
    expect(result).toEqual([
      { role: 'resolveai_app', admin_option: true, set_option: false, inherit_option: false },
    ]);
  });
});
