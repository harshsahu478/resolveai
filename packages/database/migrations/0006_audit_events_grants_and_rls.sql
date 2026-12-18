-- Privileges and row-level security for the audit log from 0005 (PRD AUD-1; ARCHITECTURE §7.3,
-- §11.2).
--
-- Append-only for the runtime role: SELECT and INSERT only, never UPDATE, DELETE or TRUNCATE.
-- RLS limits both to the context organization; who may read the log (Admins, PRD §3.3) is
-- enforced in the application layer. Retention (DATA-3) will need its own reviewed mechanism.
GRANT SELECT, INSERT ON TABLE resolveai.audit_events TO resolveai_app;
--> statement-breakpoint
REVOKE USAGE ON TYPE resolveai.audit_actor_type FROM PUBLIC;
--> statement-breakpoint
ALTER TABLE resolveai.audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.audit_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_events_select ON resolveai.audit_events FOR SELECT TO resolveai_app
  USING (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
-- organization_id defaults to the context org; this check also rejects an explicit other org,
-- and rejects every insert when no org is set (NULL = NULL is not true).
CREATE POLICY audit_events_insert ON resolveai.audit_events FOR INSERT TO resolveai_app
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
