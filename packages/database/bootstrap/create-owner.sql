-- Creates the migration owner role (TEN-5, ARCHITECTURE §11.2).
--
-- This is NOT a migration. A database administrator (a superuser) runs it once per environment,
-- connected to the ResolveAI database, before the first `db:migrate`:
--   psql -X -v ON_ERROR_STOP=1 -d resolveai -f packages/database/bootstrap/create-owner.sql
-- It deliberately has no IF NOT EXISTS: running it twice is a mistake and fails loudly.
--
-- No password here. The administrator sets one afterwards, outside Git:
-- \password resolveai_owner locally; a per-run generated password in CI.
--
-- Why these attributes:
--   CREATEROLE  so migration 0001 can create resolveai_app. Since PostgreSQL 16 a non-superuser
--               with CREATEROLE cannot grant SUPERUSER, REPLICATION or BYPASSRLS (or CREATEDB,
--               which it lacks) and can manage only roles it holds ADMIN OPTION on.
--   no others   no SUPERUSER, BYPASSRLS, CREATEDB or REPLICATION: the owner manages ResolveAI's
--               schema and nothing else. It is never used by the API or worker at runtime.
CREATE ROLE resolveai_owner WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB CREATEROLE NOINHERIT NOREPLICATION;

-- CREATE on this database lets the owner create the resolveai schema and Drizzle's
-- migration-history schema (drizzle). %I quotes the database name safely.
DO $$
BEGIN
  EXECUTE format('GRANT CREATE ON DATABASE %I TO resolveai_owner', current_database());
END
$$;
