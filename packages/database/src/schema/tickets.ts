import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships } from './memberships.js';
import { organizations } from './organizations.js';
import { resolveai } from './resolveai.js';

/**
 * Ticket status (PRD §4.1). `closed` arrives with TKT-9 (R1.1). The values must equal
 * TICKET_STATUSES in @resolveai/domain; domain-alignment.integration.spec.ts checks it.
 */
export const ticketStatus = resolveai.enum('ticket_status', ['open', 'in_progress', 'pending_customer', 'resolved']);

/** Internal notes are never shown to customers (TKT-2). */
export const ticketMessageVisibility = resolveai.enum('ticket_message_visibility', ['public', 'internal']);

/**
 * The per-organization reference-number counter (TKT-1). The API shows `number` as `RAI-<n>`.
 * It is a table of its own, not a column on `organizations`: non-members can read an organization
 * row through the slug lookup (migration 0007), and a test pins that table's columns.
 *
 * A ticket is created with `INSERT … ON CONFLICT (organization_id) DO UPDATE SET last_number =
 * last_number + 1` in the same transaction as the ticket insert. The row lock serializes
 * creations in one organization, and a rolled-back creation gives its number back (no gaps).
 */
export const ticketCounters = resolveai.table(
  'ticket_counters',
  {
    organizationId: uuid('organization_id')
      .primaryKey()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    lastNumber: integer('last_number').notNull().default(0),
  },
  () => [check('ticket_counters_last_number_non_negative', sql`last_number >= 0`)],
);

/**
 * A support ticket (PRD §4, TKT-1..5). Tenant-owned.
 *
 * - `requester_id` and `assignee_id` are membership IDs. The composite foreign keys include
 *   `organization_id`, so a ticket can never point at a membership of another organization
 *   (ARCHITECTURE §7.2). A NULL `assignee_id` skips its foreign key (MATCH SIMPLE).
 * - The database cannot check that the assignee is active staff or that the requester is a
 *   customer (INV-2): `isEligibleAssignee` in @resolveai/domain does, and repository tests cover it.
 * - `tickets_status_assignee_consistent` mirrors `isConsistent` in @resolveai/domain.
 * - Limits (TKT-1): subject 1–200 characters, category (free text, trimmed) at most 100. Postgres
 *   counts code points and the API's Zod limits count UTF-16 units, so the API is the stricter
 *   gate for emoji; the database is the backstop.
 * - `resolved_at` is set when the ticket is resolved and cleared when a customer reply reopens
 *   it; the first resolution time then lives only in the audit trail (retention: DATA-3).
 * - `first_response_at` is set once, by the first public staff reply.
 * - `escalated` is a flag independent of status (D11); no code sets it before M5, tests use fixtures.
 * - The text of the first message is in `ticket_messages`, not here.
 */
export const tickets = resolveai.table(
  'tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    number: integer('number').notNull(),
    subject: text('subject').notNull(),
    category: text('category'),
    status: ticketStatus('status').notNull().default('open'),
    requesterId: uuid('requester_id').notNull(),
    assigneeId: uuid('assignee_id'),
    escalated: boolean('escalated').notNull().default(false),
    firstResponseAt: timestamp('first_response_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('tickets_organization_id_id_key').on(table.organizationId, table.id),
    unique('tickets_organization_id_number_key').on(table.organizationId, table.number),
    foreignKey({
      name: 'tickets_requester_fk',
      columns: [table.organizationId, table.requesterId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'tickets_assignee_fk',
      columns: [table.organizationId, table.assigneeId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete('restrict'),
    check('tickets_number_positive', sql`number > 0`),
    check('tickets_subject_length', sql`char_length(btrim(subject)) between 1 and 200`),
    check(
      'tickets_category_format',
      sql`category is null or (category = btrim(category) and char_length(category) between 1 and 100)`,
    ),
    check(
      'tickets_status_assignee_consistent',
      sql`(status = 'open' and assignee_id is null)
        or (status in ('in_progress', 'pending_customer') and assignee_id is not null)
        or status = 'resolved'`,
    ),
    check('tickets_resolved_at_consistent', sql`(status = 'resolved') = (resolved_at is not null)`),
    // One index per staff queue and one for the customer's own list; all in keyset order
    // (newest first, id as the tie-break). Filtering by status is applied on top of these.
    index('tickets_all_idx').on(table.organizationId, table.createdAt.desc(), table.id.desc()),
    index('tickets_mine_idx')
      .on(table.organizationId, table.assigneeId, table.createdAt.desc(), table.id.desc())
      .where(sql`assignee_id is not null`),
    index('tickets_unassigned_idx')
      .on(table.organizationId, table.createdAt.desc(), table.id.desc())
      .where(sql`assignee_id is null`),
    index('tickets_escalated_idx')
      .on(table.organizationId, table.createdAt.desc(), table.id.desc())
      .where(sql`escalated`),
    index('tickets_requester_idx').on(
      table.organizationId,
      table.requesterId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
  ],
);

/**
 * One message on a ticket: the customer's text, a staff public reply, or an internal note
 * (TKT-2). Append-only: the runtime role may only SELECT and INSERT. `author_id` is a membership
 * ID. Body 1–20,000 characters, the same for the ticket body, replies and notes (TKT-1).
 * Never write a body into an audit event or a log.
 */
export const ticketMessages = resolveai.table(
  'ticket_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    ticketId: uuid('ticket_id').notNull(),
    authorId: uuid('author_id').notNull(),
    visibility: ticketMessageVisibility('visibility').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'ticket_messages_ticket_fk',
      columns: [table.organizationId, table.ticketId],
      foreignColumns: [tickets.organizationId, tickets.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'ticket_messages_author_fk',
      columns: [table.organizationId, table.authorId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete('restrict'),
    check('ticket_messages_body_length', sql`char_length(btrim(body)) between 1 and 20000`),
    index('ticket_messages_ticket_idx').on(table.organizationId, table.ticketId, table.createdAt, table.id),
  ],
);
