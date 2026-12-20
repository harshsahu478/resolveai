import { type TicketStatusValue, TICKET_STATUS_VALUES } from '@resolveai/validation'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { FormAlert } from '../auth/form-fields.tsx'
import { formatTime } from '../tickets/labels.ts'
import { describePortalError } from './describe-portal-error.ts'
import { CUSTOMER_STATUS_LABEL } from './portal-labels.ts'
import { usePortalTickets } from './portal-tickets.ts'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700'

/** The status in the address, only if it is one of the known values (a hand-edited address cannot send anything else). */
function statusFrom(value: string | null): TicketStatusValue | undefined {
  return TICKET_STATUS_VALUES.find((status) => status === value)
}

/**
 * "My requests" (FE-7; TKT-1, CUS-3): the caller's own tickets, newest first, with an optional
 * status filter kept in the URL and "Load more" paging. The API returns only this customer's
 * tickets, and nothing here is decided by the page.
 */
export function PortalTicketList({ slug }: { slug: string }) {
  const [params, setParams] = useSearchParams()
  const status = statusFrom(params.get('status'))
  const tickets = usePortalTickets(slug, status)

  const links = useRef(new Map<string, HTMLAnchorElement>())
  const focusId = useRef<string | null>(null)
  useEffect(() => {
    if (focusId.current) {
      const link = links.current.get(focusId.current)
      if (link) {
        link.focus()
        focusId.current = null
      }
    }
  })
  const [loadedNote, setLoadedNote] = useState<{ status: string; text: string } | null>(null)

  const items = tickets.data?.pages.flatMap((page) => page.items) ?? []
  async function onLoadMore() {
    const before = items.length
    const result = await tickets.fetchNextPage()
    const all = result.data?.pages.flatMap((page) => page.items) ?? []
    if (result.isError || all.length <= before) return
    focusId.current = all[before]?.id ?? null
    setLoadedNote({ status: status ?? '', text: `Loaded ${all.length - before} more requests.` })
  }

  let summary = ''
  if (tickets.isPending) summary = 'Loading your requests…'
  else if (tickets.data) {
    summary = items.length === 0 ? 'No requests.' : `${items.length} requests loaded${tickets.hasNextPage ? ', more available' : ''}.`
  }
  const announcement = loadedNote?.status === (status ?? '') ? loadedNote.text : summary
  const loadMoreFailed = tickets.isError && items.length > 0

  return (
    <section className="mt-6 space-y-4" aria-label="Your requests">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <label htmlFor="portal-status" className="block text-sm font-medium">
            Status
          </label>
          <select
            id="portal-status"
            value={status ?? ''}
            onChange={(event) => setParams(event.target.value ? { status: event.target.value } : {})}
            className={`mt-1 rounded border border-slate-300 bg-white px-3 py-2 ${FOCUS}`}
          >
            <option value="">Any status</option>
            {TICKET_STATUS_VALUES.map((value) => (
              <option key={value} value={value}>
                {CUSTOMER_STATUS_LABEL[value]}
              </option>
            ))}
          </select>
        </div>
        <Link to={`/portal/${slug}/tickets/new`} className={`rounded bg-blue-700 px-4 py-2 font-medium text-white ${FOCUS}`}>
          New request
        </Link>
      </div>

      <p role="status" className="sr-only">
        {announcement}
      </p>

      <div aria-busy={tickets.isPlaceholderData || tickets.isFetching}>
        {tickets.isPending ? (
          <p className="text-slate-600">Loading your requests…</p>
        ) : tickets.isError && items.length === 0 ? (
          <div className="space-y-3">
            <FormAlert {...describePortalError(tickets.error, 'list')} />
            <button type="button" onClick={() => void tickets.refetch()} className={`rounded bg-blue-700 px-4 py-2 text-white ${FOCUS}`}>
              Try again
            </button>
          </div>
        ) : items.length === 0 ? (
          <p className="text-slate-700">
            {status ? 'No requests have that status.' : 'You have no requests yet.'}{' '}
            {status ? (
              <button type="button" onClick={() => setParams({})} className="text-blue-700 underline">
                Clear filter
              </button>
            ) : (
              <Link to={`/portal/${slug}/tickets/new`} className="text-blue-700 underline">
                Send your first request
              </Link>
            )}
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
            {items.map((ticket) => (
              <li key={ticket.id} className="space-y-1 px-4 py-3">
                <p className="flex flex-wrap items-center gap-2">
                  <Link
                    ref={(element) => {
                      if (element) links.current.set(ticket.id, element)
                      else links.current.delete(ticket.id)
                    }}
                    to={`/portal/${slug}/tickets/${ticket.id}`}
                    className={`font-mono text-sm text-blue-700 underline ${FOCUS}`}
                  >
                    {ticket.reference}
                  </Link>
                  <span className="font-medium break-words">{ticket.subject}</span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{CUSTOMER_STATUS_LABEL[ticket.status]}</span>
                </p>
                <p className="text-sm text-slate-600">
                  {ticket.category ? <span>{ticket.category} · </span> : null}
                  <time dateTime={ticket.updatedAt}>Updated {formatTime(ticket.updatedAt)}</time>
                </p>
              </li>
            ))}
          </ul>
        )}
        {loadMoreFailed ? (
          <div className="mt-3">
            <FormAlert {...describePortalError(tickets.error, 'list')} />
          </div>
        ) : null}
        {tickets.hasNextPage || loadMoreFailed ? (
          <button
            type="button"
            disabled={tickets.isFetchingNextPage}
            onClick={() => void onLoadMore()}
            className={`mt-3 rounded border border-slate-300 px-4 py-2 disabled:cursor-not-allowed disabled:text-slate-400 ${FOCUS}`}
          >
            {tickets.isFetchingNextPage ? 'Loading…' : loadMoreFailed ? 'Try again' : 'Load more'}
          </button>
        ) : null}
      </div>
    </section>
  )
}
