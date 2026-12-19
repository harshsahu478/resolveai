-- Resets the LOCAL development database resolveai_dev: drops it, recreates it
-- empty and grants resolveai_owner CREATE on it again. Afterwards, run
-- `pnpm --filter @resolveai/database db:migrate` to rebuild the schema.
--
-- Local development only. It deletes every row in resolveai_dev, the test
-- fixtures included (the tests recreate them). The roles resolveai_owner and
-- resolveai_app belong to the whole server, not to one database, so they and
-- their passwords survive, and the .env files keep working.
--
-- Run it as a PostgreSQL superuser, connected to the postgres database, with an
-- explicit confirmation (see packages/database/README.md):
--
--   sudo -u postgres psql -X -v ON_ERROR_STOP=1 -v confirm=resolveai_dev \
--     -p 5433 -d postgres -f packages/database/bootstrap/reset-local-dev-database.sql
--
-- Do NOT run it with psql -1 / --single-transaction, and do not add BEGIN or
-- COMMIT: DROP DATABASE and CREATE DATABASE cannot run inside a transaction.
--
-- The database name is written out here on purpose, never taken from a
-- variable: this script can only ever drop resolveai_dev. It contains no
-- passwords.

\set ON_ERROR_STOP on

-- 1. Explicit confirmation: -v confirm=resolveai_dev.
\if :{?confirm}
\else
DO $$ BEGIN RAISE EXCEPTION 'refusing to reset: pass -v confirm=resolveai_dev to confirm'; END $$;
\endif

SELECT :'confirm' = 'resolveai_dev' AS reset_confirmed \gset
\if :reset_confirmed
\else
DO $$ BEGIN RAISE EXCEPTION 'refusing to reset: confirm must be exactly resolveai_dev'; END $$;
\endif

-- 2. Preconditions, checked before anything is dropped.
DO $$
BEGIN
  IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'refusing to reset: run this as a PostgreSQL superuser (sudo -u postgres psql ...)';
  END IF;
  IF current_database() = 'resolveai_dev' THEN
    RAISE EXCEPTION 'refusing to reset: connect to another database (-d postgres), not to resolveai_dev';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'resolveai_owner')
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'resolveai_app') THEN
    RAISE EXCEPTION 'refusing to reset: resolveai_owner or resolveai_app does not exist; follow the first-time setup in packages/database/README.md instead';
  END IF;
END $$;

-- 3. Drop. Deliberately without WITH (FORCE): if the API, a test run or a
-- database viewer is still connected, this fails ("is being accessed by other
-- users") instead of cutting those connections.
DROP DATABASE IF EXISTS resolveai_dev;

-- 4. Recreate with the settings written out, so the result does not depend on
-- the server's defaults. The owner is the superuser running this script.
CREATE DATABASE resolveai_dev
  WITH TEMPLATE template0
       ENCODING 'UTF8'
       LOCALE_PROVIDER libc
       LOCALE 'C.UTF-8';

-- 5. The database-level part of bootstrap/create-owner.sql. That script must
-- not be re-run: its CREATE ROLE fails because the role still exists.
GRANT CREATE ON DATABASE resolveai_dev TO resolveai_owner;

\echo 'resolveai_dev was reset. Next, from the repository root: pnpm --filter @resolveai/database db:migrate'
