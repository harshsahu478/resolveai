// Tickets and their messages (M3-2; PRD TKT-1..5, TKT-2, INV-3, CUS-2..4; ARCHITECTURE §7.3).
//
// Every function takes a TenantTransaction and filters by the context organization explicitly
// (TEN-7); RLS is the backstop. The organization is never a parameter: it is read from the same
// transaction setting that RLS uses, so the two can't disagree.
//
// These functions only store and read. The rules (who may do what, which transition follows) live in
// @resolveai/domain, which this file does not import: the API service calls `applyCommand`, then
// passes the resulting plain data to `saveTicketChange`.
//
// Ordering and paging: lists are newest first with the id as the tie-break, written as
// `DESC NULLS LAST` on purpose. Drizzle creates the indexes that way (the columns are NOT NULL),
// and a plain `DESC` sorts NULLS FIRST, which those indexes can't serve.
//
// Never put a subject, a message body or an email into an audit event (AUD-2, DATA-2).
import { and, eq, getTableColumns, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import { type AuditActor, recordAuditEvent } from '../audit.js';
import { memberships, ticketCounters, ticketMessages, tickets } from '../schema/index.js';
import type { TenantTransaction } from '../tenant.js';

export type TicketRecord = typeof tickets.$inferSelect;
export type TicketMessageRecord = typeof ticketMessages.$inferSelect;
export type TicketStatus = TicketRecord['status'];
export type MessageVisibility = TicketMessageRecord['visibility'];

/** The organization of the current transaction (the value RLS compares against). */
const contextOrganization = sql<string>`resolveai.current_org_id()`;
const now = sql`clock_timestamp()`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

/** Who did it, and from where (AUD-2). */
export interface AuditContext {
  readonly actor: AuditActor;
  readonly ip?: string;
}

// --- Creating -------------------------------------------------------------------------------

export interface CreateTicketInput extends AuditContext {
  /** The requester's membership in the context organization (a customer). */
  readonly requesterMembershipId: string;
  /** Already validated and trimmed by the caller (TKT-1: 1–200 characters). */
  readonly subject: string;
  /** Already validated by the caller (TKT-1: 1–20,000 characters). */
  readonly body: string;
  /** Free text, trimmed, at most 100 characters; null or omitted for none. */
  readonly category?: string | null;
}

/**
 * Creates a ticket in status `open` (L1) with the next reference number of the organization and
 * the requester's text as its first public message, and writes `ticket.created`.
 * The counter bump, the ticket and the message share one transaction, so a failure anywhere
 * gives the number back.
 */
export async function createTicket(
  tx: TenantTransaction,
  input: CreateTicketInput,
): Promise<{ ticket: TicketRecord; messageId: string }> {
  const [counter] = await tx
    .insert(ticketCounters)
    .values({ organizationId: contextOrganization, lastNumber: 1 })
    .onConflictDoUpdate({
      target: ticketCounters.organizationId,
      set: { lastNumber: sql`${ticketCounters.lastNumber} + 1` },
    })
    .returning({ lastNumber: ticketCounters.lastNumber });

  const [ticket] = await tx
    .insert(tickets)
    .values({
      organizationId: contextOrganization,
      number: counter!.lastNumber,
      subject: input.subject,
      category: input.category ?? null,
      requesterId: input.requesterMembershipId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  const [message] = await tx
    .insert(ticketMessages)
    .values({
      organizationId: contextOrganization,
      ticketId: ticket!.id,
      authorId: input.requesterMembershipId,
      visibility: 'public',
      body: input.body,
      createdAt: now,
    })
    .returning({ id: ticketMessages.id });

  await recordAuditEvent(tx, {
    actor: input.actor,
    action: 'ticket.created',
    target: { type: 'ticket', id: ticket!.id },
    ...(input.ip ? { ip: input.ip } : {}),
    after: { number: ticket!.number, status: ticket!.status, requesterId: ticket!.requesterId },
  });
  return { ticket: ticket!, messageId: message!.id };
}

// --- Reading one ----------------------------------------------------------------------------

/** A staff read. Another organization's ticket, or a malformed id, is `undefined` (404). */
export async function getTicketById(tx: TenantTransaction, ticketId: string): Promise<TicketRecord | undefined> {
  if (!isUuid(ticketId)) return undefined;
  const [row] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), eq(tickets.organizationId, contextOrganization)))
    .limit(1);
  return row;
}

/** Like `getTicketById`, and locks the row until the transaction ends, so a decision based on it can't race. */
export async function getTicketForUpdate(tx: TenantTransaction, ticketId: string): Promise<TicketRecord | undefined> {
  if (!isUuid(ticketId)) return undefined;
  const [row] = await tx
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, ticketId), eq(tickets.organizationId, contextOrganization)))
    .limit(1)
    .for('update');
  return row;
}

/**
 * A customer's read: the context organization AND the caller's own membership as requester
 * (CUS-2, CUS-3). Someone else's ticket, another organization's ticket and a malformed id are
 * all `undefined`, so the three cases look the same (404). `lock` also locks the row until the
 * transaction ends, as `getTicketForUpdate` does, but only for the requester's own ticket.
 */
export async function getTicketForRequester(
  tx: TenantTransaction,
  ticketId: string,
  requesterMembershipId: string,
  options: { readonly lock?: boolean } = {},
): Promise<TicketRecord | undefined> {
  if (!isUuid(ticketId) || !isUuid(requesterMembershipId)) return undefined;
  const query = tx
    .select()
    .from(tickets)
    .where(
      and(
        eq(tickets.id, ticketId),
        eq(tickets.organizationId, contextOrganization),
        eq(tickets.requesterId, requesterMembershipId),
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  return row;
}

// --- Assignment targets (INV-2) -------------------------------------------------------------

/** A membership as the assignment rules need it; see `getMembershipForAssignment`. */
export interface AssignmentCandidate {
  readonly id: string;
  readonly organizationId: string;
  readonly role: (typeof memberships.$inferSelect)['role'];
  readonly status: (typeof memberships.$inferSelect)['status'];
}

/**
 * Loads a membership that may become a ticket's assignee, for the domain's INV-2 check (an active
 * staff member of the ticket's own organization). A membership of another organization, an unknown
 * ID and a malformed ID are all `undefined`: the caller can't tell them apart.
 *
 * The row is locked `FOR SHARE` until the transaction ends, so a deactivation running at the same
 * time (TEN-10) waits for the assignment and then sees the ticket, instead of both going through.
 * Lock order matters: callers lock this membership BEFORE the ticket row (`getTicketForUpdate`),
 * the same order a deactivation uses (membership first, then its tickets), so they can't deadlock.
 */
export async function getMembershipForAssignment(
  tx: TenantTransaction,
  membershipId: string,
): Promise<AssignmentCandidate | undefined> {
  if (!isUuid(membershipId)) return undefined;
  const [row] = await tx
    .select({
      id: memberships.id,
      organizationId: memberships.organizationId,
      role: memberships.role,
      status: memberships.status,
    })
    .from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.organizationId, contextOrganization)))
    .limit(1)
    .for('share');
  return row;
}

// --- Lists ----------------------------------------------------------------------------------

export type TicketQueue = 'mine' | 'unassigned' | 'escalated' | 'all';

export interface TicketPage {
  readonly items: TicketRecord[];
  /** Pass it back as `cursor` for the next page; null on the last page. */
  readonly nextCursor: string | null;
}

/** Thrown for a cursor that this module did not produce. The API answers 422. */
export class InvalidTicketCursorError extends Error {
  constructor() {
    super('the page cursor is not valid');
    this.name = 'InvalidTicketCursorError';
  }
}

// The text form of a timestamptz, with microseconds and an offset: '2026-12-19 12:00:00.123456+00'.
// A JavaScript Date has only milliseconds, so the cursor carries PostgreSQL's own text instead,
// or rows created within the same millisecond could be skipped or repeated across pages.
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify([createdAt, id])).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: string; id: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(parsed) && parsed.length === 2) {
      const [createdAt, id] = parsed as unknown[];
      if (typeof createdAt === 'string' && CURSOR_TIME.test(createdAt) && isUuid(id)) return { createdAt, id };
    }
  } catch {
    // fall through to the error below
  }
  throw new InvalidTicketCursorError();
}

function pageSize(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
  return Math.min(limit, MAX_PAGE_SIZE);
}

/** `%`, `_` and the escape character itself are matched literally in a subject search. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, '\\$&');
}

interface ListFilters {
  readonly requesterId?: string;
  readonly assigneeId?: string;
  readonly unassigned?: boolean;
  readonly escalated?: boolean;
  readonly status?: TicketStatus;
  readonly subject?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

async function listTickets(tx: TenantTransaction, filters: ListFilters): Promise<TicketPage> {
  const limit = pageSize(filters.limit);
  const conditions: (SQL | undefined)[] = [eq(tickets.organizationId, contextOrganization)];
  if (filters.requesterId !== undefined) conditions.push(eq(tickets.requesterId, filters.requesterId));
  if (filters.assigneeId !== undefined) conditions.push(eq(tickets.assigneeId, filters.assigneeId));
  if (filters.unassigned) conditions.push(isNull(tickets.assigneeId));
  if (filters.escalated) conditions.push(eq(tickets.escalated, true));
  if (filters.status !== undefined) conditions.push(eq(tickets.status, filters.status));
  const term = filters.subject?.trim();
  if (term) conditions.push(sql`${tickets.subject} ilike ${`%${escapeLike(term)}%`} escape '\\'`);
  if (filters.cursor !== undefined) {
    const after = decodeCursor(filters.cursor);
    conditions.push(sql`(${tickets.createdAt}, ${tickets.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`);
  }

  const rows = await tx
    .select({ ...getTableColumns(tickets), createdAtKey: sql<string>`${tickets.createdAt}::text` })
    .from(tickets)
    .where(and(...conditions))
    .orderBy(sql`${tickets.createdAt} desc nulls last`, sql`${tickets.id} desc nulls last`)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  const last = pageRows.at(-1);
  return {
    items: pageRows.map(({ createdAtKey: _key, ...ticket }) => ticket),
    nextCursor: hasMore && last ? encodeCursor(last.createdAtKey, last.id) : null,
  };
}

export interface StaffTicketQuery {
  readonly queue: TicketQueue;
  /** The caller's own membership; required for the `mine` queue. */
  readonly membershipId?: string;
  readonly status?: TicketStatus;
  /** Matched anywhere in the subject, case-insensitively (TKT-5). */
  readonly subject?: string;
  readonly cursor?: string;
  /** Default 25, at most 100. */
  readonly limit?: number;
}

/**
 * The staff queues (TKT-5): Mine (assigned to the caller), Unassigned (no assignee),
 * Escalated (`escalated = true`) and All (every ticket in the organization). Each can be
 * narrowed by status and subject text; the status filter does not change a queue's meaning.
 */
export function listTicketsForStaff(tx: TenantTransaction, query: StaffTicketQuery): Promise<TicketPage> {
  const common = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.subject !== undefined ? { subject: query.subject } : {}),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
  };
  switch (query.queue) {
    case 'mine':
      if (!isUuid(query.membershipId)) throw new Error('the mine queue needs the caller membershipId');
      return listTickets(tx, { ...common, assigneeId: query.membershipId });
    case 'unassigned':
      return listTickets(tx, { ...common, unassigned: true });
    case 'escalated':
      return listTickets(tx, { ...common, escalated: true });
    case 'all':
      return listTickets(tx, common);
  }
}

export interface RequesterTicketQuery {
  readonly status?: TicketStatus;
  readonly cursor?: string;
  readonly limit?: number;
}

/** A customer's own tickets in the context organization (CUS-2, CUS-3). */
export function listTicketsForRequester(
  tx: TenantTransaction,
  requesterMembershipId: string,
  query: RequesterTicketQuery = {},
): Promise<TicketPage> {
  return listTickets(tx, {
    requesterId: requesterMembershipId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
  });
}

// --- Messages -------------------------------------------------------------------------------

/** Every message of a ticket, public and internal, oldest first. Staff only. */
export async function listMessagesForStaff(tx: TenantTransaction, ticketId: string): Promise<TicketMessageRecord[]> {
  if (!isUuid(ticketId)) return [];
  return tx
    .select()
    .from(ticketMessages)
    .where(and(eq(ticketMessages.ticketId, ticketId), eq(ticketMessages.organizationId, contextOrganization)))
    .orderBy(ticketMessages.createdAt, ticketMessages.id);
}

/**
 * The public messages of a ticket, oldest first. This is the only message read a customer-facing
 * endpoint may use: the visibility is fixed in the query and can't be passed in, so an internal
 * note can't be returned by mistake (TKT-2, CUS-3).
 */
export async function listPublicMessages(tx: TenantTransaction, ticketId: string): Promise<TicketMessageRecord[]> {
  if (!isUuid(ticketId)) return [];
  return tx
    .select()
    .from(ticketMessages)
    .where(
      and(
        eq(ticketMessages.ticketId, ticketId),
        eq(ticketMessages.organizationId, contextOrganization),
        eq(ticketMessages.visibility, 'public'),
      ),
    )
    .orderBy(ticketMessages.createdAt, ticketMessages.id);
}

export interface AddTicketMessageInput extends AuditContext {
  readonly ticketId: string;
  /** The author's membership in the context organization. */
  readonly authorMembershipId: string;
  readonly visibility: MessageVisibility;
  /** Already validated by the caller (1–20,000 characters). */
  readonly body: string;
}

/**
 * Appends a message and writes `ticket.message_added` (the message ID and its visibility, never
 * the text). A ticket of another organization can't be matched: the composite foreign key fails.
 */
export async function addTicketMessage(
  tx: TenantTransaction,
  input: AddTicketMessageInput,
): Promise<{ id: string; createdAt: Date }> {
  const [message] = await tx
    .insert(ticketMessages)
    .values({
      organizationId: contextOrganization,
      ticketId: input.ticketId,
      authorId: input.authorMembershipId,
      visibility: input.visibility,
      body: input.body,
      createdAt: now,
    })
    .returning({ id: ticketMessages.id, createdAt: ticketMessages.createdAt });
  await recordAuditEvent(tx, {
    actor: input.actor,
    action: 'ticket.message_added',
    target: { type: 'ticket', id: input.ticketId },
    ...(input.ip ? { ip: input.ip } : {}),
    after: { messageId: message!.id, visibility: input.visibility },
  });
  return message!;
}

// --- Changing -------------------------------------------------------------------------------

/** The new state of a ticket, as decided by @resolveai/domain. */
export interface TicketChange {
  readonly status: TicketStatus;
  readonly assigneeId: string | null;
  readonly escalated: boolean;
  /** True for a public staff reply: `first_response_at` is then set once, if still empty. */
  readonly recordFirstResponse?: boolean;
}

export type SaveTicketChangeResult =
  | { readonly outcome: 'saved'; readonly ticket: TicketRecord }
  /** The row no longer matches `before` (someone else changed it first). Nothing was written. */
  | { readonly outcome: 'conflict' };

/**
 * Stores the new state and writes one audit event per change (TKT-3, TKT-4, INV-5):
 * `ticket.assigned` or `ticket.unassigned`, `ticket.status_changed`, `ticket.escalation_cleared`.
 * `before` is the row as the caller loaded it (use `getTicketForUpdate`); the update only applies
 * if the row still matches it. `resolved_at` is set when the ticket becomes resolved and cleared
 * when it leaves `resolved`, so the first resolution time lives only in the audit trail.
 * Raising the escalation flag is not supported yet (ESC-1 arrives with the AI flow).
 */
export async function saveTicketChange(
  tx: TenantTransaction,
  before: TicketRecord,
  change: TicketChange,
  context: AuditContext,
): Promise<SaveTicketChangeResult> {
  if (change.escalated && !before.escalated) {
    throw new Error('raising the escalation flag is not supported before the AI flow (ESC-1)');
  }
  const assigneeChanged = change.assigneeId !== before.assigneeId;
  const statusChanged = change.status !== before.status;
  const escalationCleared = before.escalated && !change.escalated;
  const firstResponse = change.recordFirstResponse === true && before.firstResponseAt === null;
  if (!assigneeChanged && !statusChanged && !escalationCleared && !firstResponse) {
    return { outcome: 'saved', ticket: before };
  }

  const resolvedAt =
    change.status === 'resolved'
      ? before.resolvedAt === null
        ? { resolvedAt: now }
        : {}
      : before.resolvedAt !== null
        ? { resolvedAt: null }
        : {};
  const [updated] = await tx
    .update(tickets)
    .set({
      status: change.status,
      assigneeId: change.assigneeId,
      escalated: change.escalated,
      updatedAt: now,
      ...resolvedAt,
      ...(firstResponse ? { firstResponseAt: now } : {}),
    })
    .where(
      and(
        eq(tickets.id, before.id),
        eq(tickets.organizationId, contextOrganization),
        eq(tickets.status, before.status),
        before.assigneeId === null ? isNull(tickets.assigneeId) : eq(tickets.assigneeId, before.assigneeId),
        eq(tickets.escalated, before.escalated),
      ),
    )
    .returning();
  if (!updated) return { outcome: 'conflict' };

  const ip = context.ip ? { ip: context.ip } : {};
  const target = { type: 'ticket', id: before.id };
  if (assigneeChanged) {
    await recordAuditEvent(tx, {
      actor: context.actor,
      action: change.assigneeId === null ? 'ticket.unassigned' : 'ticket.assigned',
      target,
      ...ip,
      before: { assigneeId: before.assigneeId },
      after: { assigneeId: change.assigneeId },
    });
  }
  if (statusChanged) {
    await recordAuditEvent(tx, {
      actor: context.actor,
      action: 'ticket.status_changed',
      target,
      ...ip,
      before: { status: before.status },
      after: { status: change.status },
    });
  }
  if (escalationCleared) {
    await recordAuditEvent(tx, {
      actor: context.actor,
      action: 'ticket.escalation_cleared',
      target,
      ...ip,
      before: { escalated: true },
      after: { escalated: false },
    });
  }
  return { outcome: 'saved', ticket: updated };
}

// --- INV-3 ----------------------------------------------------------------------------------

export type UnassignOutcome =
  | { readonly outcome: 'unassigned'; readonly ticketIds: string[] }
  | { readonly outcome: 'membership_not_found' }
  /** The membership is still active: unassigning is only for a deactivated member. */
  | { readonly outcome: 'not_deactivated' };

/**
 * INV-3: when an assignee is deactivated, their tickets are unassigned and the lifecycle rules
 * apply: `in_progress` and `pending_customer` go back to `open` (L8); a `resolved` ticket stays
 * `resolved` with no assignee. Writes `ticket.unassigned` for each ticket, and
 * `ticket.status_changed` where the status changed, both with `reason: 'assignee_deactivated'`.
 *
 * The caller deactivates the membership first, in the same transaction (TEN-10 will do that);
 * an active or unknown membership changes nothing. Other members' tickets are untouched, and
 * running it again finds nothing to do.
 */
export async function unassignTicketsOfDeactivatedMember(
  tx: TenantTransaction,
  membershipId: string,
  context: AuditContext,
): Promise<UnassignOutcome> {
  if (!isUuid(membershipId)) return { outcome: 'membership_not_found' };
  const [member] = await tx
    .select({ status: memberships.status })
    .from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.organizationId, contextOrganization)))
    .limit(1);
  if (!member) return { outcome: 'membership_not_found' };
  if (member.status !== 'deactivated') return { outcome: 'not_deactivated' };

  const assigned = await tx
    .select({ id: tickets.id, status: tickets.status })
    .from(tickets)
    .where(
      and(
        eq(tickets.assigneeId, membershipId),
        eq(tickets.organizationId, contextOrganization),
      ),
    )
    .orderBy(tickets.number)
    .for('update');
  if (assigned.length === 0) return { outcome: 'unassigned', ticketIds: [] };

  await tx
    .update(tickets)
    .set({
      assigneeId: null,
      status: sql`case when ${tickets.status} in ('in_progress', 'pending_customer')
                  then 'open'::resolveai.ticket_status else ${tickets.status} end`,
      updatedAt: now,
    })
    .where(
      and(
        inArray(
          tickets.id,
          assigned.map((ticket) => ticket.id),
        ),
        eq(tickets.organizationId, contextOrganization),
      ),
    );

  const ip = context.ip ? { ip: context.ip } : {};
  const reason = 'assignee_deactivated';
  for (const ticket of assigned) {
    const newStatus: TicketStatus = ticket.status === 'resolved' ? 'resolved' : 'open';
    await recordAuditEvent(tx, {
      actor: context.actor,
      action: 'ticket.unassigned',
      target: { type: 'ticket', id: ticket.id },
      ...ip,
      before: { assigneeId: membershipId, status: ticket.status },
      after: { assigneeId: null, status: newStatus, reason },
    });
    if (newStatus !== ticket.status) {
      await recordAuditEvent(tx, {
        actor: context.actor,
        action: 'ticket.status_changed',
        target: { type: 'ticket', id: ticket.id },
        ...ip,
        before: { status: ticket.status },
        after: { status: newStatus, reason },
      });
    }
  }
  return { outcome: 'unassigned', ticketIds: assigned.map((ticket) => ticket.id) };
}
