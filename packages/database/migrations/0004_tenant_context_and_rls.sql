-- Tenant context functions and row-level security for organizations and memberships
-- (ARCHITECTURE §7.3, §11.2; PRD TEN-2, TEN-3, TEN-4, TEN-8).
--
-- RLS enforces the tenant boundary only; role-based restrictions are the application's job.
-- Policies are for resolveai_app only. FORCE also applies RLS to the table owner, so
-- resolveai_owner sees 0 rows: a future data migration needs its own reviewed plan.
-- No DELETE policies: resolveai_app has no DELETE privilege on these tables.

-- Context functions. current_setting(name, true) gives NULL when the setting was never set.
-- After a transaction-local setting ends, PostgreSQL leaves '' on the pooled connection;
-- nullif turns that into NULL, so "no context" means no rows instead of a uuid cast error.
CREATE FUNCTION resolveai.current_org_id() RETURNS pg_catalog.uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(pg_catalog.current_setting('app.current_org_id', true), '')::pg_catalog.uuid $$;
--> statement-breakpoint
CREATE FUNCTION resolveai.current_user_id() RETURNS pg_catalog.uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(pg_catalog.current_setting('app.current_user_id', true), '')::pg_catalog.uuid $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION resolveai.current_org_id(), resolveai.current_user_id() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolveai.current_org_id(), resolveai.current_user_id() TO resolveai_app;
--> statement-breakpoint

-- Enum types. Correction to the comment in 0003: USAGE on a type only controls creating
-- objects that depend on it (such as tables and functions); it is not needed to read or write
-- values of the type in queries. The app creates no objects, so PUBLIC loses USAGE and the app
-- gets no grant.
REVOKE USAGE ON TYPE resolveai.membership_role, resolveai.membership_status FROM PUBLIC;
--> statement-breakpoint

ALTER TABLE resolveai.organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Memberships: the active org's rows; or, only when no org is set, the current user's own
-- (TEN-8, for membership resolution and the org chooser). Writes need the active org.
-- (SELECT ...) around each call lets PostgreSQL evaluate it once per query, not once per row.
CREATE POLICY memberships_select ON resolveai.memberships FOR SELECT TO resolveai_app
  USING (
    organization_id = (SELECT resolveai.current_org_id())
    OR ((SELECT resolveai.current_org_id()) IS NULL
        AND user_id = (SELECT resolveai.current_user_id()))
  );
--> statement-breakpoint
CREATE POLICY memberships_insert ON resolveai.memberships FOR INSERT TO resolveai_app
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY memberships_update ON resolveai.memberships FOR UPDATE TO resolveai_app
  USING (organization_id = (SELECT resolveai.current_org_id()))
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint

-- Organizations (the tenant root: its id is its organization key): the active org; or, only
-- when no org is set, the orgs where the current user has an active membership. This reads
-- memberships under that table's own policy; the memberships policy never reads organizations,
-- so the policies cannot loop. An organization is created by first setting its new id as the
-- context, so every write has one.
CREATE POLICY organizations_select ON resolveai.organizations FOR SELECT TO resolveai_app
  USING (
    id = (SELECT resolveai.current_org_id())
    OR ((SELECT resolveai.current_org_id()) IS NULL
        AND id IN (SELECT m.organization_id FROM resolveai.memberships AS m
                   WHERE m.user_id = (SELECT resolveai.current_user_id())
                     AND m.status = 'active'))
  );
--> statement-breakpoint
CREATE POLICY organizations_insert ON resolveai.organizations FOR INSERT TO resolveai_app
  WITH CHECK (id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY organizations_update ON resolveai.organizations FOR UPDATE TO resolveai_app
  USING (id = (SELECT resolveai.current_org_id()))
  WITH CHECK (id = (SELECT resolveai.current_org_id()));
