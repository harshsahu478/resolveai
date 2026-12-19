import { z } from 'zod';

/**
 * Input rules for customer tickets (PRD TKT-1, CUS-3; M3-3).
 *
 * - Subject, body and category are trimmed. `trim()` removes every Unicode whitespace character,
 *   tabs, newlines and non-breaking spaces included, so a whitespace-only value becomes empty and
 *   is rejected (the category is the exception: empty means "no category").
 * - Lengths count code points (what PostgreSQL's `char_length` counts), not UTF-16 units, so a
 *   value that passes here can never trip the database CHECKs (which would be a 500).
 * - Control characters are rejected, and a NUL would make PostgreSQL fail (22021, a 500). A subject
 *   is one line, so it allows none; a body also allows tab, newline and carriage return.
 * - Lone surrogates (broken UTF-16) are rejected: they can't be stored as valid UTF-8.
 */

/** Must equal TICKET_STATUSES in @resolveai/domain; the API's ticket-literals spec checks it. */
export const TICKET_STATUS_VALUES = ['open', 'in_progress', 'pending_customer', 'resolved'] as const;
export type TicketStatusValue = (typeof TICKET_STATUS_VALUES)[number];

export const TICKET_SUBJECT_MAX_LENGTH = 200;
export const TICKET_BODY_MAX_LENGTH = 20_000;
export const TICKET_CATEGORY_MAX_LENGTH = 100;
export const TICKET_PAGE_SIZE_MAX = 100;

// String.prototype.isWellFormed is ES2024; Node 24 and current browsers have it, the shared
// TypeScript library setting (ES2023) does not declare it.
const isWellFormed = (value: string): boolean => (value as string & { isWellFormed(): boolean }).isWellFormed();

const codePoints = (value: string): number => Array.from(value).length;

// C0 controls (U+0000–U+001F), DEL, and C1 controls (U+0080–U+009F). Matching them is the point.
// oxlint-disable-next-line no-control-regex
const ANY_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// The same, except tab (U+0009), line feed (U+000A) and carriage return (U+000D).
// oxlint-disable-next-line no-control-regex
const CONTROL_EXCEPT_LAYOUT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

function text(maxLength: number, forbidden: RegExp) {
  return z
    .string()
    .trim()
    .refine(isWellFormed, 'Must be valid Unicode text')
    .refine((value) => !forbidden.test(value), 'Must not contain control characters')
    .refine((value) => codePoints(value) <= maxLength, `Must be at most ${maxLength} characters`);
}

/** One line, 1–200 characters (TKT-1). */
export const ticketSubjectSchema = text(TICKET_SUBJECT_MAX_LENGTH, ANY_CONTROL).min(1, 'Required');

/** 1–20,000 characters (TKT-1); tabs and line breaks are allowed inside. */
export const ticketBodySchema = text(TICKET_BODY_MAX_LENGTH, CONTROL_EXCEPT_LAYOUT).min(1, 'Required');

/**
 * Optional, at most 100 characters. Absent, null, empty and whitespace-only all mean "no category"
 * and come out as `null`.
 */
export const ticketCategorySchema = text(TICKET_CATEGORY_MAX_LENGTH, ANY_CONTROL)
  .transform((value) => (value === '' ? null : value))
  .nullish()
  .transform((value) => value ?? null);

/** POST /api/v1/portal/:orgSlug/tickets. Unknown keys are rejected (no status, assignee, requester...). */
export const createTicketRequestSchema = z.strictObject({
  subject: ticketSubjectSchema,
  body: ticketBodySchema,
  category: ticketCategorySchema,
});
export type CreateTicketRequest = z.infer<typeof createTicketRequestSchema>;

/** POST /api/v1/portal/:orgSlug/tickets/:ticketId/messages. A customer's reply is always public. */
export const createTicketMessageRequestSchema = z.strictObject({ body: ticketBodySchema });
export type CreateTicketMessageRequest = z.infer<typeof createTicketMessageRequestSchema>;

/**
 * POST /api/v1/app/:orgSlug/tickets/:ticketId/replies (M3-5b, L3). A public staff reply. The route
 * decides the visibility, so a `visibility`, author or status key is rejected. `keepInProgress`
 * must be a JSON boolean; it only matters when the ticket would otherwise move to
 * `pending_customer`, and is ignored otherwise.
 */
export const staffReplyRequestSchema = z.strictObject({
  body: ticketBodySchema,
  keepInProgress: z.boolean().optional(),
});
export type StaffReplyRequest = z.infer<typeof staffReplyRequestSchema>;

/** POST /api/v1/app/:orgSlug/tickets/:ticketId/notes (M3-5b, TKT-2). An internal note: a body and nothing else. */
export const staffNoteRequestSchema = z.strictObject({ body: ticketBodySchema });
export type StaffNoteRequest = z.infer<typeof staffNoteRequestSchema>;

/**
 * GET /api/v1/portal/:orgSlug/tickets. Not strict: an unknown query key is ignored, so it can't
 * change what the caller sees. The page size is at most 100 (a larger one is 422).
 */
export const listTicketsQuerySchema = z.object({
  status: z.enum(TICKET_STATUS_VALUES).optional(),
  limit: z.coerce.number().int().min(1).max(TICKET_PAGE_SIZE_MAX).optional(),
  cursor: z.string().min(1).max(300).optional(),
});
export type ListTicketsQuery = z.infer<typeof listTicketsQuerySchema>;

/** Must equal TicketQueue in @resolveai/database; the API's ticket-literals spec checks it. */
export const TICKET_QUEUE_VALUES = ['mine', 'unassigned', 'escalated', 'all'] as const;
export type TicketQueueValue = (typeof TICKET_QUEUE_VALUES)[number];

/** Longest search term; a subject is at most 200 characters, so a longer term can never match. */
export const TICKET_SEARCH_MAX_LENGTH = TICKET_SUBJECT_MAX_LENGTH;

/**
 * A subject search term (TKT-5). Trimmed; blank (empty or whitespace-only) means "no search".
 * Control characters, NUL and lone surrogates are rejected: PostgreSQL would fail on them (500).
 * `%`, `_` and `\` are ordinary characters here; the repository escapes them.
 */
export const ticketSearchSchema = text(TICKET_SEARCH_MAX_LENGTH, ANY_CONTROL).transform((value) =>
  value === '' ? undefined : value,
);

/**
 * GET /api/v1/app/:orgSlug/tickets (M3-4; TKT-5). `queue` is required. Not strict: an unknown query
 * key is ignored, so it can't change what the caller sees. The page size is at most 100.
 */
export const staffListTicketsQuerySchema = z.object({
  queue: z.enum(TICKET_QUEUE_VALUES),
  status: z.enum(TICKET_STATUS_VALUES).optional(),
  q: ticketSearchSchema.optional(),
  limit: z.coerce.number().int().min(1).max(TICKET_PAGE_SIZE_MAX).optional(),
  cursor: z.string().min(1).max(300).optional(),
});
export type StaffListTicketsQuery = z.infer<typeof staffListTicketsQuerySchema>;

/**
 * POST /api/v1/app/:orgSlug/tickets/:ticketId/assign (M3-5a; TKT-4). The assignee is a membership
 * ID. Unknown keys are rejected: nothing else (status, escalation, requester) may ride along.
 * Whether that membership may be assigned (INV-2) is decided by the domain, not by this shape.
 */
export const assignTicketRequestSchema = z.strictObject({ assigneeId: z.uuid() });
export type AssignTicketRequest = z.infer<typeof assignTicketRequestSchema>;

/** A ticket ID in a URL. Anything else (a reference number, junk) is not a ticket: 404. */
export const ticketIdSchema = z.uuid();
