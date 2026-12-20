// The staff queue's filters live in the URL (`?queue=mine&status=open&q=refund`): a link can be shared,
// and nothing is stored in the browser. Changing the tab or the status, "Clear filters" and the start of
// a search each add a history entry; refining or clearing a search replaces its entry, so one Back
// undoes a whole search. Back, Forward and pasted links are read from the URL. Whatever the URL holds is
// checked against the shared lists, so a hand-edited address cannot send an unknown value to the API.
import { TICKET_QUEUE_VALUES, TICKET_STATUS_VALUES, type TicketQueueValue, type TicketStatusValue } from '@resolveai/validation'

export interface QueueFilters {
  readonly queue: TicketQueueValue
  readonly status: TicketStatusValue | undefined
  /** The subject search, trimmed; empty means no search. */
  readonly q: string
}

/** The longest search the API accepts (code points); an input's `maxLength` counts UTF-16 units, so it is never looser. */
export const SEARCH_MAX_LENGTH = 200

/**
 * Where a member starts: an Agent works their own tickets, Manager and Admin triage the unassigned
 * ones. A convenience only: every staff role may open every queue (PRD §3.3).
 */
export function defaultQueueFor(role: string): TicketQueueValue {
  return role === 'agent' ? 'mine' : 'unassigned'
}

const isQueue = (value: string | null): value is TicketQueueValue =>
  value !== null && (TICKET_QUEUE_VALUES as readonly string[]).includes(value)
const isStatus = (value: string | null): value is TicketStatusValue =>
  value !== null && (TICKET_STATUS_VALUES as readonly string[]).includes(value)

export function parseFilters(params: URLSearchParams, defaultQueue: TicketQueueValue): QueueFilters {
  const queue = params.get('queue')
  const status = params.get('status')
  return {
    queue: isQueue(queue) ? queue : defaultQueue,
    status: isStatus(status) ? status : undefined,
    q: (params.get('q') ?? '').trim().slice(0, SEARCH_MAX_LENGTH),
  }
}

/** The search string for a set of filters. An empty status or search is left out. */
export function filtersToParams(filters: QueueFilters): URLSearchParams {
  const params = new URLSearchParams({ queue: filters.queue })
  if (filters.status) params.set('status', filters.status)
  if (filters.q) params.set('q', filters.q)
  return params
}
