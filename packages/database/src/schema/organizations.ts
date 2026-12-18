import { sql } from 'drizzle-orm';
import { check, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { resolveai } from './resolveai.js';

/**
 * The tenants. The slug appears in every URL (`/app/{slug}`, `/portal/{slug}`) and is how the
 * server finds the organization a request is for (PRD §3.1, ARCHITECTURE §7.2).
 *
 * The checks are a last line of defence; friendly validation messages belong in the API.
 * Slug format: lowercase letters and digits, single hyphens between them, 3–63 characters.
 */
export const organizations = resolveai.table(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('organizations_slug_key').on(table.slug),
    check('organizations_name_not_blank', sql`btrim(name) <> ''`),
    check(
      'organizations_slug_format',
      sql`slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 63`,
    ),
  ],
);
