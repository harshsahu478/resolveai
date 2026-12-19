CREATE TYPE "resolveai"."ticket_message_visibility" AS ENUM('public', 'internal');--> statement-breakpoint
CREATE TYPE "resolveai"."ticket_status" AS ENUM('open', 'in_progress', 'pending_customer', 'resolved');--> statement-breakpoint
CREATE TABLE "resolveai"."ticket_counters" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "ticket_counters_last_number_non_negative" CHECK (last_number >= 0)
);
--> statement-breakpoint
CREATE TABLE "resolveai"."ticket_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"visibility" "resolveai"."ticket_message_visibility" NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_messages_body_length" CHECK (char_length(btrim(body)) between 1 and 20000)
);
--> statement-breakpoint
CREATE TABLE "resolveai"."tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"subject" text NOT NULL,
	"category" text,
	"status" "resolveai"."ticket_status" DEFAULT 'open' NOT NULL,
	"requester_id" uuid NOT NULL,
	"assignee_id" uuid,
	"escalated" boolean DEFAULT false NOT NULL,
	"first_response_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tickets_organization_id_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "tickets_organization_id_number_key" UNIQUE("organization_id","number"),
	CONSTRAINT "tickets_number_positive" CHECK (number > 0),
	CONSTRAINT "tickets_subject_length" CHECK (char_length(btrim(subject)) between 1 and 200),
	CONSTRAINT "tickets_category_format" CHECK (category is null or (category = btrim(category) and char_length(category) between 1 and 100)),
	CONSTRAINT "tickets_status_assignee_consistent" CHECK ((status = 'open' and assignee_id is null)
        or (status in ('in_progress', 'pending_customer') and assignee_id is not null)
        or status = 'resolved'),
	CONSTRAINT "tickets_resolved_at_consistent" CHECK ((status = 'resolved') = (resolved_at is not null))
);
--> statement-breakpoint
ALTER TABLE "resolveai"."ticket_counters" ADD CONSTRAINT "ticket_counters_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "resolveai"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolveai"."ticket_messages" ADD CONSTRAINT "ticket_messages_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "resolveai"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolveai"."ticket_messages" ADD CONSTRAINT "ticket_messages_ticket_fk" FOREIGN KEY ("organization_id","ticket_id") REFERENCES "resolveai"."tickets"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolveai"."ticket_messages" ADD CONSTRAINT "ticket_messages_author_fk" FOREIGN KEY ("organization_id","author_id") REFERENCES "resolveai"."memberships"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolveai"."tickets" ADD CONSTRAINT "tickets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "resolveai"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolveai"."tickets" ADD CONSTRAINT "tickets_requester_fk" FOREIGN KEY ("organization_id","requester_id") REFERENCES "resolveai"."memberships"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resolveai"."tickets" ADD CONSTRAINT "tickets_assignee_fk" FOREIGN KEY ("organization_id","assignee_id") REFERENCES "resolveai"."memberships"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ticket_messages_ticket_idx" ON "resolveai"."ticket_messages" USING btree ("organization_id","ticket_id","created_at","id");--> statement-breakpoint
CREATE INDEX "tickets_all_idx" ON "resolveai"."tickets" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tickets_mine_idx" ON "resolveai"."tickets" USING btree ("organization_id","assignee_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE assignee_id is not null;--> statement-breakpoint
CREATE INDEX "tickets_unassigned_idx" ON "resolveai"."tickets" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE assignee_id is null;--> statement-breakpoint
CREATE INDEX "tickets_escalated_idx" ON "resolveai"."tickets" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE escalated;--> statement-breakpoint
CREATE INDEX "tickets_requester_idx" ON "resolveai"."tickets" USING btree ("organization_id","requester_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);