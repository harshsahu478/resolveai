-- Runtime role and schema privileges (TEN-5, ARCHITECTURE §7.1, §11.2). Runs as resolveai_owner.
--
-- resolveai_app is the only role the API and worker use at runtime. It is created without a
-- password: password login fails until an administrator sets one for each environment
-- (\password locally; a per-run generated password in CI). Roles are server-wide, so
-- IF NOT EXISTS lets a second database on the same server run this migration; the role tests
-- (packages/database/src/roles.integration.spec.ts) verify the exact attributes either way.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'resolveai_app') THEN
    CREATE ROLE resolveai_app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON SCHEMA resolveai FROM PUBLIC;
--> statement-breakpoint
-- USAGE lets the app look up objects in the schema; it does not allow creating any.
-- Table privileges are granted explicitly in each table's own migration (no default privileges).
GRANT USAGE ON SCHEMA resolveai TO resolveai_app;
--> statement-breakpoint
-- Migration history (created by the migrator before this runs): owner only. New schemas grant
-- PUBLIC nothing already; this makes it explicit.
REVOKE ALL ON SCHEMA drizzle FROM PUBLIC;
