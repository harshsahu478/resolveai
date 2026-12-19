# @resolveai/database

The database package: the Drizzle schema (`src/schema/`), the SQL migrations (`migrations/`), the tenant-context helpers (`src/tenant.ts`) and the repositories. The migration and role rules are in the repository's `CLAUDE.md` and in `docs/ARCHITECTURE.md` §11.2.

This README covers the local development database `resolveai_dev`: PostgreSQL 18 running in WSL2 (Ubuntu) on port 5433. CI uses its own disposable database and needs none of this.

Two roles are involved:

- `resolveai_owner` runs the migrations (`MIGRATION_DATABASE_URL` in `packages/database/.env`).
- `resolveai_app` is the only role the API, the worker and the tests use (`DATABASE_URL`).

Both are roles of the whole PostgreSQL server, not of one database. Their passwords are kept only in the server and in the git-ignored `.env` files, never in SQL files.

Run the `psql` commands below in an Ubuntu (WSL) terminal. Run the `pnpm` commands from the repository root on Windows. WSL must be running for both.

## First-time setup

Done once per machine. The steps are in this order because `db:migrate` creates `resolveai_app`, so its password can only be set afterwards.

1. As a superuser, create the database with the same settings the reset script uses:
   ```sql
   CREATE DATABASE resolveai_dev WITH TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LOCALE 'C.UTF-8';
   ```
2. Create the migration owner, as a superuser, connected to the new database:
   ```bash
   sudo -u postgres psql -X -v ON_ERROR_STOP=1 -p 5433 -d resolveai_dev -f packages/database/bootstrap/create-owner.sql
   ```
3. Set its password in `psql` with `\password resolveai_owner`. Put it in `MIGRATION_DATABASE_URL` in `packages/database/.env` (see `.env.example`).
4. Apply the migrations: `pnpm --filter @resolveai/database db:migrate`.
5. Set the app role's password with `\password resolveai_app`. Point `DATABASE_URL` in both `packages/database/.env` and `apps/api/.env` at `resolveai_app`.

## Resetting the local development database

The tests leave rows behind in `resolveai_dev`, about 12 organizations and 26 users per local run. Neither application role can remove them:

- `resolveai_app` has no DELETE privilege.
- `resolveai_owner` sees 0 rows because RLS is forced.

The reset drops the whole database and rebuilds it from the migrations.

**What it deletes:** everything in `resolveai_dev`. That includes the shared test fixtures (orgs `isolation-test-a`/`-b`, users U, V and W), which the tests recreate on their next run.

**What it keeps:** the roles `resolveai_owner` and `resolveai_app`, their passwords and memberships, and both `.env` files. No `\password` step is needed afterwards.

**Never re-run `bootstrap/create-owner.sql` for a reset.** Its `CREATE ROLE` fails on purpose because the role already exists. The reset script redoes only its `GRANT CREATE ON DATABASE`.

### Before you start

- Close everything connected to `resolveai_dev`: the API (`start:dev`), test runs (`pnpm check`, `pnpm test`), database viewers (Drizzle Studio, pgAdmin, DBeaver) and any open `psql` session on it. The script refuses to drop a database that is in use.
- Make sure WSL is running and the cluster is online (`pg_lsclusters`).

### Steps

1. In the Ubuntu terminal, from the repository root (`/mnt/d/Projects/resolveai`):
   ```bash
   sudo -u postgres psql -X -v ON_ERROR_STOP=1 -v confirm=resolveai_dev -p 5433 -d postgres \
     -f packages/database/bootstrap/reset-local-dev-database.sql
   ```
   It ends with `resolveai_dev was reset. Next, ... db:migrate`.
2. On Windows, from the repository root: `pnpm --filter @resolveai/database db:migrate`.
3. Run `pnpm check`. It recreates the fixtures and confirms everything works against the fresh database.

**Run the script exactly like this:**

- **Never with `psql -1` / `--single-transaction`.** `DROP DATABASE` and `CREATE DATABASE` cannot run inside a transaction, and the script contains no `BEGIN`/`COMMIT` for the same reason. With `-1` it fails at the `DROP` and changes nothing.
- **`-d postgres`:** the script must not be connected to the database it drops.
- **`-v confirm=resolveai_dev`:** without it, or with any other value, the script refuses before checking anything else. The database name is written out in the script, so it can never drop another database.

### When it refuses or fails

- **`Permission denied` reading the script from `/mnt/d/...`:** the `postgres` user may not be able to read the Windows drive. Copy the script to `/tmp` and run it from there:
  ```bash
  cp packages/database/bootstrap/reset-local-dev-database.sql /tmp/
  sudo -u postgres psql -X -v ON_ERROR_STOP=1 -v confirm=resolveai_dev -p 5433 -d postgres \
    -f /tmp/reset-local-dev-database.sql
  ```
  A separate warning, `could not change directory to "...": Permission denied`, is harmless: psql runs anyway.
- **`database "resolveai_dev" is being accessed by other users`:** something is still connected and nothing was dropped. Close it (see [Before you start](#before-you-start)) and run the script again.
- **`refusing to reset: ...`:** nothing was changed. The message says which check failed: the confirmation, the superuser, the connected database, or missing roles. With missing roles, use the [first-time setup](#first-time-setup) instead.
- **`CREATE DATABASE` or `GRANT` failed after the `DROP` succeeded:** run the script again. `DROP DATABASE IF EXISTS` skips the database that is already gone.
- **`db:migrate` fails:** stop and read the error before trying anything else. Running a migration is never retried blindly.
