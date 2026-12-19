-- Organization lookup by slug for a non-member: customer portal registration (M2-4;
-- PRD AUTH-4, CUS-1, D9; ARCHITECTURE §11.2).
--
-- A user who is not yet a member of an organization cannot see it under organizations_select.
-- This policy adds exactly one way: with neither an organization nor a user in the context,
-- an organization is visible when its slug equals the transaction-local app.lookup_org_slug.
-- Only withOrganizationSlugLookup (src/tenant.ts) sets that setting. It reveals one
-- organization per exact slug, the same disclosure as public portal URLs, and nothing from
-- memberships or audit_events (their policies never read this setting).
--
-- RLS works on whole rows: the lookup exposes every column of the row at the database level.
-- The repository selects only id, name and slug, and a test pins the columns of
-- resolveai.organizations, so adding a column forces a review of what non-members can see.

-- Like current_org_id(): a never-set setting gives NULL, and the '' PostgreSQL leaves on a
-- pooled connection after a transaction-local setting ends becomes NULL too, so "no lookup"
-- matches no rows.
CREATE FUNCTION resolveai.current_lookup_slug() RETURNS pg_catalog.text
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(pg_catalog.current_setting('app.lookup_org_slug', true), '') $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION resolveai.current_lookup_slug() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION resolveai.current_lookup_slug() TO resolveai_app;
--> statement-breakpoint

-- Permissive policies are OR-ed with organizations_select. This one never applies while an
-- organization or a user is in the context, so it cannot widen what members, tenant
-- transactions or worker jobs see.
CREATE POLICY organizations_select_by_slug ON resolveai.organizations FOR SELECT TO resolveai_app
  USING (
    (SELECT resolveai.current_org_id()) IS NULL
    AND (SELECT resolveai.current_user_id()) IS NULL
    AND slug = (SELECT resolveai.current_lookup_slug())
  );
