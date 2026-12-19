-- Privileges and row-level security for the ticket tables from 0008 (PRD TKT-1..5, TKT-2,
-- TEN-2, TEN-5; ARCHITECTURE §7.3, §11.2).
--
-- Grants are explicit, table by table; no default privileges. Nobody deletes tickets in R1-A, so
-- there is no DELETE, TRUNCATE, REFERENCES or TRIGGER anywhere (DATA-2 adds its own reviewed
-- mechanism). Messages are append-only: SELECT and INSERT only.
--
-- tickets: the runtime role may UPDATE only the columns that change over a ticket's life. The
-- organization, the reference number, the requester, the subject, the category and the creation
-- time are fixed once the row exists, whatever the application code does. (An INSERT needs no
-- column list: it is granted for the whole table.)
GRANT SELECT, INSERT ON TABLE resolveai.tickets TO resolveai_app;
--> statement-breakpoint
GRANT UPDATE (status, assignee_id, escalated, first_response_at, resolved_at, updated_at)
  ON TABLE resolveai.tickets TO resolveai_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE resolveai.ticket_messages TO resolveai_app;
--> statement-breakpoint
-- The counter is bumped with INSERT ... ON CONFLICT DO UPDATE, which needs all three.
GRANT SELECT, INSERT, UPDATE ON TABLE resolveai.ticket_counters TO resolveai_app;
--> statement-breakpoint

-- As for the other enum types (0004): the app creates no objects, so PUBLIC loses USAGE and the
-- app needs no grant to read or write values of the type.
REVOKE USAGE ON TYPE resolveai.ticket_status, resolveai.ticket_message_visibility FROM PUBLIC;
--> statement-breakpoint

ALTER TABLE resolveai.tickets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.tickets FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.ticket_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.ticket_messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.ticket_counters ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE resolveai.ticket_counters FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- RLS enforces the tenant boundary only. Who may see which ticket (a customer sees only their
-- own, internal notes are staff-only) is the application layer's job (ARCHITECTURE §11.2).
-- No DELETE policies: resolveai_app has no DELETE privilege. A missing context gives NULL, which
-- matches no rows. (SELECT ...) lets PostgreSQL evaluate the function once per query.
CREATE POLICY tickets_select ON resolveai.tickets FOR SELECT TO resolveai_app
  USING (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY tickets_insert ON resolveai.tickets FOR INSERT TO resolveai_app
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY tickets_update ON resolveai.tickets FOR UPDATE TO resolveai_app
  USING (organization_id = (SELECT resolveai.current_org_id()))
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY ticket_messages_select ON resolveai.ticket_messages FOR SELECT TO resolveai_app
  USING (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY ticket_messages_insert ON resolveai.ticket_messages FOR INSERT TO resolveai_app
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY ticket_counters_select ON resolveai.ticket_counters FOR SELECT TO resolveai_app
  USING (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY ticket_counters_insert ON resolveai.ticket_counters FOR INSERT TO resolveai_app
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
--> statement-breakpoint
CREATE POLICY ticket_counters_update ON resolveai.ticket_counters FOR UPDATE TO resolveai_app
  USING (organization_id = (SELECT resolveai.current_org_id()))
  WITH CHECK (organization_id = (SELECT resolveai.current_org_id()));
