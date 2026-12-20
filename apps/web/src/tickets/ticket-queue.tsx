import type { StaffTicketSummary, TicketQueueValue, TicketStatusValue } from '@resolveai/validation'
import { TICKET_QUEUE_VALUES, TICKET_STATUS_VALUES } from '@resolveai/validation'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router'
import { ApiError } from '../api/errors.ts'
import { FormAlert } from '../auth/form-fields.tsx'
import { describeOrganizationError } from '../organizations/describe-error.ts'
import { QUEUE_LABEL, EMPTY_TEXT, STATUS_LABEL } from './labels.ts'
import { SEARCH_MAX_LENGTH, defaultQueueFor, filtersToParams, parseFilters, type QueueFilters } from './queue-filters.ts'
import { TicketRow } from './ticket-row.tsx'
import { useClaimTicket, useTicketQueue } from './tickets.ts'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700'
const SEARCH_DELAY_MS = 300

function claimFailure(error: unknown, reference: string): string {
  if (error instanceof ApiError) {
    if (error.kind === 'forbidden') return `${reference} was already claimed by someone else.`
    if (error.kind === 'not_found') return `${reference} is no longer available.`
    if (error.kind === 'conflict') return `${reference} changed while you were claiming it. Try again.`
  }
  return `${reference} could not be claimed. ${describeOrganizationError(error, 'open').text}`
}

/**
 * The staff queue (TKT-5): four queues as tabs, a status filter and a subject search, newest first,
 * paged with "Load more". Every staff role may open every queue; the role only chooses the starting
 * tab. What a user may do is decided by the API on each call, so this page offers actions from the
 * answers it gets and holds no permission rules of its own.
 */
export function TicketQueue({ slug, role }: { slug: string; role: string }) {
  const [params, setParams] = useSearchParams()
  const filters = parseFilters(params, defaultQueueFor(role))
  const queue = useTicketQueue(slug, filters)
  const claim = useClaimTicket(slug)

  // Changing the tab or the status, and "Clear filters", add a history entry, so Back undoes them.
  // Choosing what is already chosen adds nothing. (A search is written below, with its own rule.)
  const update = (patch: Partial<QueueFilters>) => {
    const next = filtersToParams({ ...filters, ...patch }).toString()
    if (next === filtersToParams(filters).toString()) return
    setParams(new URLSearchParams(next), { flushSync: true })
  }

  // The newest filters, for the search timer below: a timer started earlier must not write an older tab
  // or status back into the URL (type, then click another tab within the delay).
  const latest = useRef(filters)
  useEffect(() => {
    latest.current = filters
  })

  // --- search. The box shows the URL's search value, except while the user is editing it: then it shows
  // the `draft`. `base` is the URL's search when the editing started. The draft ends (and the box
  // follows the URL again) when the URL has caught up with what was typed, or when the URL moves to
  // anything else (Back, Forward, a pasted link). Our own writes are rendered at once (`flushSync`),
  // so a keystroke can never land between the router's new URL and the page showing it.
  // Starting a search adds ONE history entry; refining or clearing it replaces that entry, so a single
  // Back removes the whole search.
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null)
  if (draft !== null) {
    const trimmed = draft.text.trim()
    if (filters.q !== draft.base && filters.q !== trimmed) {
      setDraft(null) // the URL moved elsewhere
    } else if (filters.q === trimmed && filters.q !== draft.base) {
      // The URL caught up. Keep the typed text if it differs only by spaces ("Refund " before the next word).
      setDraft(draft.text === trimmed ? null : { text: draft.text, base: filters.q })
    }
  }
  const boxText = draft === null ? filters.q : draft.text
  useEffect(() => {
    if (draft === null) return
    const q = draft.text.trim()
    if (q === filters.q) return
    const timer = setTimeout(() => {
      const current = latest.current
      if (q === current.q) return // the URL already says this
      const begins = current.q === '' && q !== ''
      setParams(filtersToParams({ ...current, q }), { replace: !begins, flushSync: true })
    }, SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
    // The timer restarts when the draft or the URL's search changes; `filters` and `setParams` change
    // with every URL update and are read through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, filters.q])

  // --- focus: after "Load more" the first new row's link, after a claim the claimed row's link.
  const links = useRef(new Map<string, HTMLAnchorElement>())
  const focusId = useRef<string | null>(null)
  const alertRef = useRef<HTMLDivElement | null>(null)
  const focusAlert = useRef(false)
  useEffect(() => {
    if (focusId.current) {
      const link = links.current.get(focusId.current)
      if (link) {
        link.focus()
        focusId.current = null
      }
    } else if (focusAlert.current && alertRef.current) {
      alertRef.current.focus()
      focusAlert.current = false
    }
  })

  // --- claim: one request per ticket at a time.
  const inFlight = useRef(new Set<string>())
  const [claimingId, setClaimingId] = useState<string | null>(null)
  const [claimError, setClaimError] = useState<string | null>(null)
  async function onClaim(ticket: StaffTicketSummary) {
    if (inFlight.current.has(ticket.id)) return
    inFlight.current.add(ticket.id)
    setClaimingId(ticket.id)
    setClaimError(null)
    try {
      await claim.mutateAsync(ticket.id)
      focusId.current = ticket.id
    } catch (error) {
      setClaimError(claimFailure(error, ticket.reference))
      focusAlert.current = true
    } finally {
      inFlight.current.delete(ticket.id)
      setClaimingId(null)
    }
  }

  // --- paging
  const [loadedNote, setLoadedNote] = useState<{ filters: string; text: string } | null>(null)
  const filterKey = JSON.stringify(filters)
  async function onLoadMore() {
    const before = queue.data?.pages.flatMap((page) => page.items).length ?? 0
    const result = await queue.fetchNextPage()
    const all = result.data?.pages.flatMap((page) => page.items) ?? []
    if (result.isError || all.length <= before) return
    focusId.current = all[before]?.id ?? null
    setLoadedNote({ filters: filterKey, text: `Loaded ${all.length - before} more tickets.` })
  }

  // --- tabs
  const tabs = useRef(new Map<TicketQueueValue, HTMLButtonElement>())
  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = TICKET_QUEUE_VALUES.indexOf(filters.queue)
    let next: number | null = null
    if (event.key === 'ArrowRight') next = (index + 1) % TICKET_QUEUE_VALUES.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + TICKET_QUEUE_VALUES.length) % TICKET_QUEUE_VALUES.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = TICKET_QUEUE_VALUES.length - 1
    if (next === null) return
    event.preventDefault()
    const target = TICKET_QUEUE_VALUES[next]
    if (!target) return
    update({ queue: target })
    tabs.current.get(target)?.focus()
  }

  const items = queue.data?.pages.flatMap((page) => page.items) ?? []
  let summary = ''
  if (queue.isPending) summary = 'Loading tickets…'
  else if (queue.data) {
    summary = items.length === 0 ? 'No tickets.' : `${items.length} tickets loaded${queue.hasNextPage ? ', more available' : ''}.`
  }
  const announcement = loadedNote?.filters === filterKey ? loadedNote.text : summary
  const loadMoreFailed = queue.isError && items.length > 0

  return (
    <section className="mt-6 space-y-4" aria-label="Tickets">
      <div role="tablist" aria-label="Ticket queues" onKeyDown={onTabKeyDown} className="flex flex-wrap gap-2 border-b border-slate-200">
        {TICKET_QUEUE_VALUES.map((value) => {
          const selected = value === filters.queue
          return (
            <button
              key={value}
              ref={(element) => {
                if (element) tabs.current.set(value, element)
                else tabs.current.delete(value)
              }}
              type="button"
              role="tab"
              id={`queue-tab-${value}`}
              aria-selected={selected}
              aria-controls="queue-panel"
              tabIndex={selected ? 0 : -1}
              onClick={() => update({ queue: value })}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${FOCUS} ${selected ? 'border-blue-700 font-semibold text-blue-900' : 'border-transparent text-slate-700 hover:text-slate-900'}`}
            >
              {QUEUE_LABEL[value]}
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="queue-status" className="block text-sm font-medium">
            Status
          </label>
          <select
            id="queue-status"
            value={filters.status ?? ''}
            onChange={(event) => update({ status: (event.target.value || undefined) as TicketStatusValue | undefined })}
            className={`mt-1 rounded border border-slate-300 bg-white px-3 py-2 ${FOCUS}`}
          >
            <option value="">Any status</option>
            {TICKET_STATUS_VALUES.map((value) => (
              <option key={value} value={value}>
                {STATUS_LABEL[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="grow">
          <label htmlFor="queue-search" className="block text-sm font-medium">
            Search subjects
          </label>
          <input
            id="queue-search"
            type="search"
            value={boxText}
            maxLength={SEARCH_MAX_LENGTH}
            autoComplete="off"
            onChange={(event) => setDraft({ text: event.target.value, base: draft?.base ?? filters.q })}
            className={`mt-1 block w-full max-w-md rounded border border-slate-300 bg-white px-3 py-2 ${FOCUS}`}
          />
        </div>
      </div>

      <p role="status" className="sr-only">
        {announcement}
      </p>

      {claimError ? (
        <div ref={alertRef} tabIndex={-1} className="outline-none">
          <FormAlert text={claimError} />
        </div>
      ) : null}

      <div
        role="tabpanel"
        id="queue-panel"
        aria-labelledby={`queue-tab-${filters.queue}`}
        aria-busy={queue.isPlaceholderData || queue.isFetching}
      >
        {queue.isPending ? (
          <p className="text-slate-600">Loading tickets…</p>
        ) : queue.isError && items.length === 0 ? (
          <div className="space-y-3">
            <FormAlert {...describeOrganizationError(queue.error, 'list')} />
            <button
              type="button"
              onClick={() => void queue.refetch()}
              className={`rounded bg-blue-700 px-4 py-2 text-white ${FOCUS}`}
            >
              Try again
            </button>
          </div>
        ) : items.length === 0 ? (
          <p className="text-slate-700">
            {filters.q || filters.status ? 'No tickets match your filters.' : EMPTY_TEXT[filters.queue]}{' '}
            {filters.q || filters.status ? (
              <button type="button" onClick={() => { setDraft(null); update({ status: undefined, q: '' }) }} className="text-blue-700 underline">
                Clear filters
              </button>
            ) : null}
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
            {items.map((ticket) => (
              <TicketRow
                key={ticket.id}
                slug={slug}
                queueSearch={`?${filtersToParams(filters).toString()}`}
                ticket={ticket}
                claiming={claimingId === ticket.id}
                onClaim={(row) => void onClaim(row)}
                linkRef={(element) => {
                  if (element) links.current.set(ticket.id, element)
                  else links.current.delete(ticket.id)
                }}
              />
            ))}
          </ul>
        )}
        {loadMoreFailed ? (
          <div className="mt-3">
            <FormAlert {...describeOrganizationError(queue.error, 'list')} />
          </div>
        ) : null}
        {queue.hasNextPage || loadMoreFailed ? (
          <button
            type="button"
            disabled={queue.isFetchingNextPage}
            onClick={() => void onLoadMore()}
            className={`mt-3 rounded border border-slate-300 px-4 py-2 disabled:cursor-not-allowed disabled:text-slate-400 ${FOCUS}`}
          >
            {queue.isFetchingNextPage ? 'Loading…' : loadMoreFailed ? 'Try again' : 'Load more'}
          </button>
        ) : null}
      </div>
    </section>
  )
}
