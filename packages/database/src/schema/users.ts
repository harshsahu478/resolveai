import { timestamp, uuid } from 'drizzle-orm/pg-core';
import { resolveai } from './resolveai.js';

/**
 * One row per person, across all organizations (PRD §3.1). A global identity table, so it has no
 * `organization_id` and belongs on the TEN-1 allowlist. A user gets no organization data on their
 * own: access comes only from an active membership.
 *
 * Credentials, email and verification state live in Supabase Auth (ARCHITECTURE §6.3).
 * `auth_user_id` links to that identity. It has no foreign key into Supabase's `auth` schema,
 * and every other ResolveAI table references `id`, so the schema does not depend on the vendor.
 */
export const users = resolveai.table('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  authUserId: uuid('auth_user_id').notNull().unique('users_auth_user_id_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
