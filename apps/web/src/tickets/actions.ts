// Which actions the ticket page OFFERS (FE-6; PRD §3.3, TKT-3, TKT-4, INV-4, INV-5).
//
// This is a convenience, not the guard: the API asks `@resolveai/domain` on every call and answers
// 403 or 422 when it refuses, and the page shows that refusal. The rules below are a copy of the
// domain's, written from the ticket's state as the staff API shows it (`assignment` is relative
// to the caller). KEEP THEM IN SYNC with `packages/domain` (`permissions.ts`, `lifecycle.ts`) and the
// API's TEN-11 grid (`apps/api/src/testing/route-matrix.integration.spec.ts`). `actions.test.ts`
// writes every cell out by hand, from PRD §3.3, never computed from this file.
import type { StaffAssignment, TicketStatusValue } from '@resolveai/validation'

export interface TicketFacts {
  readonly status: TicketStatusValue
  readonly escalated: boolean
  readonly assignment: StaffAssignment
}

export type ReplyHint = 'claim' | 'assigned_to_other'

export interface OfferedActions {
  readonly claim: boolean
  readonly unassign: boolean
  /** Assign or reassign: Manager and Admin only. */
  readonly assign: boolean
  readonly resolve: boolean
  /** Resolving is possible by status, but an escalated ticket is for Manager and above (INV-5). */
  readonly resolveNeedsManager: boolean
  readonly reply: boolean
  /** Why there is no reply form, when there is none. */
  readonly replyHint: ReplyHint | null
  /** Sending a reply would end with the ticket Waiting for customer (L3), so the option to keep it In progress applies. */
  readonly replyMovesToPending: boolean
  /** An internal note is open to every staff role on every ticket. */
  readonly note: boolean
}

export const isManagerOrAbove = (role: string): boolean => role === 'admin' || role === 'manager'

export function offeredActions(role: string, ticket: TicketFacts): OfferedActions {
  const manager = isManagerOrAbove(role)
  const mine = ticket.assignment === 'you'
  const resolvableStatus = ticket.status === 'in_progress' || ticket.status === 'pending_customer'
  const canReply = manager || (role === 'agent' && mine)
  return {
    claim: ticket.assignment === 'unassigned',
    unassign: mine || (manager && ticket.assignment === 'other'),
    assign: manager,
    resolve: resolvableStatus && (manager || (mine && !ticket.escalated)),
    resolveNeedsManager: resolvableStatus && mine && ticket.escalated && !manager,
    reply: canReply,
    replyHint: canReply ? null : ticket.assignment === 'unassigned' ? 'claim' : 'assigned_to_other',
    replyMovesToPending: ticket.status === 'in_progress' || ticket.status === 'open',
    note: true,
  }
}
