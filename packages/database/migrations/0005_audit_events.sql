CREATE TYPE "resolveai"."audit_actor_type" AS ENUM('user', 'system');--> statement-breakpoint
CREATE TABLE "resolveai"."audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid DEFAULT resolveai.current_org_id() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"actor_type" "resolveai"."audit_actor_type" NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid,
	"ip" "inet",
	"before" jsonb,
	"after" jsonb,
	CONSTRAINT "audit_events_actor_consistent" CHECK ((actor_type = 'user') = (actor_user_id IS NOT NULL)),
	CONSTRAINT "audit_events_action_format" CHECK (action ~ '^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$' AND char_length(action) <= 100),
	CONSTRAINT "audit_events_target_type_format" CHECK (target_type ~ '^[a-z]+(_[a-z]+)*$' AND char_length(target_type) <= 100),
	CONSTRAINT "audit_events_before_is_object" CHECK ("before" IS NULL OR jsonb_typeof("before") = 'object'),
	CONSTRAINT "audit_events_after_is_object" CHECK ("after" IS NULL OR jsonb_typeof("after") = 'object')
);
--> statement-breakpoint
ALTER TABLE "resolveai"."audit_events" ADD CONSTRAINT "audit_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "resolveai"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_organization_id_occurred_at_idx" ON "resolveai"."audit_events" USING btree ("organization_id","occurred_at");