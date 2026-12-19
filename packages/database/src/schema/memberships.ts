import { sql } from 'drizzle-orm';
import { check, index, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations.js';
import { resolveai } from './resolveai.js';
import { users } from './users.js';

/** Staff roles are cumulative, admin ⊇ manager ⊇ agent (D10); customer is separate (PRD §3.2). */
export const membershipRole = resolveai.enum('membership_role', ['admin', 'manager', 'agent', 'customer']);

/** Only an active membership grants access (PRD §3.1). Deactivation is TEN-10. */
export const membershipStatus = resolveai.enum('membership_status', ['active', 'deactivated']);

/**
 * Links one user to one organization with exactly one role: the only source of organization
 * access (PRD §3.1, TEN-8). Tenant-owned, so it carries `organization_id`.
 *
 * - One membership per user per organization, so a user has one role in each org.
 * - `(organization_id, id)` is unique so that later tables can reference a membership of the
 *   same organization with a composite foreign key (ARCHITECTURE §7.2).
 * - Foreign keys restrict deletes: removing users or organizations is DATA-2 (R1.1).
 * - RLS arrives in M1-3.
 */
export const memberships = resolveai.table(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    role: membershipRole('role').notNull(),
    status: membershipStatus('status').notNull().default('active'),
    /**
     * A display copy of the account's verified email, copied once when the membership is created
     * (M3-5a-2). Null for older rows and for anything that fails the check. Shown to staff of this
     * organization only; never logged, never in audit events, never taken from a request body;
     * not refreshed when the account's email changes. Erasure must clear it (DATA-2/DATA-3).
     */
    email: text('email'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('memberships_organization_id_user_id_key').on(table.organizationId, table.userId),
    unique('memberships_organization_id_id_key').on(table.organizationId, table.id),
    index('memberships_user_id_idx').on(table.userId),
    check(
      'memberships_email_format',
      sql`${table.email} is null or (${table.email} = lower(btrim(${table.email})) and char_length(${table.email}) between 3 and 254 and ${table.email} ~ '^[^@\\s]+@[^@\\s]+$')`,
    ),
  ],
);
