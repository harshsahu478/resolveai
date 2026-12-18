import { sql } from 'drizzle-orm';
import { check, index, inet, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations.js';
import { resolveai } from './resolveai.js';

/** Who performed an audited action: a user, or the system (for example a worker job, ESC-1). */
export const auditActorType = resolveai.enum('audit_actor_type', ['user', 'system']);

/**
 * The append-only organization audit log (PRD AUD-1, AUD-2; ARCHITECTURE §7.3, §11.2).
 * resolveai_app may only SELECT and INSERT (migration 0006); RLS limits both to the context org.
 *
 * - `organization_id` defaults to the transaction's org context and RLS checks it, so an event can
 *   never carry a different organization than the transaction that writes it.
 * - `occurred_at` uses clock_timestamp(), so events written in one transaction keep their order.
 * - `actor_user_id` has no foreign key: the ID must survive deleting the user (DATA-2).
 * - `target_id` has no foreign key: the target can be any kind of row.
 * - `before`/`after` hold IDs and changed fields only. Never message bodies, document text,
 *   emails, passwords or tokens.
 */
export const auditEvents = resolveai.table(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .default(sql`resolveai.current_org_id()`)
      .references(() => organizations.id, { onDelete: 'restrict' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    actorType: auditActorType('actor_type').notNull(),
    actorUserId: uuid('actor_user_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id'),
    ip: inet('ip'),
    before: jsonb('before').$type<Record<string, unknown>>(),
    after: jsonb('after').$type<Record<string, unknown>>(),
  },
  (table) => [
    index('audit_events_organization_id_occurred_at_idx').on(table.organizationId, table.occurredAt),
    check('audit_events_actor_consistent', sql`(actor_type = 'user') = (actor_user_id IS NOT NULL)`),
    check(
      'audit_events_action_format',
      sql`action ~ '^[a-z]+(_[a-z]+)*\\.[a-z]+(_[a-z]+)*$' AND char_length(action) <= 100`,
    ),
    check(
      'audit_events_target_type_format',
      sql`target_type ~ '^[a-z]+(_[a-z]+)*$' AND char_length(target_type) <= 100`,
    ),
    check('audit_events_before_is_object', sql`"before" IS NULL OR jsonb_typeof("before") = 'object'`),
    check('audit_events_after_is_object', sql`"after" IS NULL OR jsonb_typeof("after") = 'object'`),
  ],
);
