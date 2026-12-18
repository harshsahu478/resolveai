-- Privileges for the runtime role on the identity and tenancy tables from 0002
-- (ARCHITECTURE §11.2, TEN-5). Granted explicitly, table by table; no default privileges.
--
-- SELECT, INSERT and UPDATE only. Nothing in R1-A deletes these rows: deactivating a member is an
-- UPDATE. DELETE is granted later, in its own migration, with member removal (TEN-10) or data
-- deletion (DATA-2). TRUNCATE, REFERENCES and TRIGGER are never needed by the application.
--
-- The enum types keep PostgreSQL's default USAGE for PUBLIC, which the app needs to read and
-- write the role and status columns. RLS for these tables arrives in M1-3.
GRANT SELECT, INSERT, UPDATE ON TABLE resolveai.users TO resolveai_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE resolveai.organizations TO resolveai_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE resolveai.memberships TO resolveai_app;
