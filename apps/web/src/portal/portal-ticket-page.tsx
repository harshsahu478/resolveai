import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { ApiError } from '../api/errors.ts'
import { FormAlert } from '../auth/form-fields.tsx'
import { LoadingScreen } from '../auth/require-session.tsx'
import { useDocumentTitle } from '../auth/use-document-title.ts'
import { formatTime } from '../tickets/labels.ts'
import { describePortalError } from './describe-portal-error.ts'
import { CUSTOMER_STATUS_LABEL } from './portal-labels.ts'
import { PortalThread } from './portal-thread.tsx'
import { usePortalTicket } from './portal-tickets.ts'
import { ReplyForm } from './reply-form.tsx'

/** True when the ticket was just created (the create page passes it in router state). */
function justCreated(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'created' in state && state.created === true
}

/**
 * One of the customer's own requests (FE-7; TKT-2, CUS-3): the status in plain words, the public
 * conversation and a reply form. A request that is missing, someone else's or in another
 * organization is the same neutral "not found" (404). The page is a convenience; the API decides.
 */
export function PortalTicketPage() {
  const { orgSlug = '', ticketId = '' } = useParams()
  const detail = usePortalTicket(orgSlug, ticketId)
  const created = justCreated(useLocation().state)
  const reference = detail.data?.ticket.reference
  useDocumentTitle(reference ?? 'Request')

  const [notice, setNotice] = useState('')
  const heading = useRef<HTMLHeadingElement | null>(null)
  const focusedOnArrival = useRef(false)
  const loaded = detail.data !== undefined
  useEffect(() => {
    // After creating a request, focus the new page's heading once, so a screen reader starts there.
    if (created && loaded && !focusedOnArrival.current && heading.current) {
      heading.current.focus()
      focusedOnArrival.current = true
    }
  })

  if (detail.isPending) return <LoadingScreen />
  if (detail.isError && !detail.data) {
    if (detail.error instanceof ApiError && detail.error.kind === 'not_found') {
      return (
        <section>
          <h1 className="text-2xl font-semibold">Request not found</h1>
          <p className="mt-2 text-slate-600">There is no such request here.</p>
          <Link to={`/portal/${orgSlug}`} className="mt-4 inline-block text-blue-700 underline">
            Back to your requests
          </Link>
        </section>
      )
    }
    return (
      <section className="space-y-3">
        <FormAlert {...describePortalError(detail.error, 'load')} />
        <button
          type="button"
          onClick={() => void detail.refetch()}
          className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Try again
        </button>
      </section>
    )
  }
  const { ticket, messages } = detail.data!

  return (
    <article className="space-y-6" aria-label={`Request ${ticket.reference}`}>
      <header className="space-y-2">
        <Link to={`/portal/${orgSlug}`} className="text-blue-700 underline">
          Back to your requests
        </Link>
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold break-words outline-none">
          <span className="font-mono text-lg">{ticket.reference}</span> {ticket.subject}
        </h1>
        <p className="text-slate-700">
          <span className="rounded bg-slate-100 px-2 py-0.5 text-sm">{CUSTOMER_STATUS_LABEL[ticket.status]}</span>
          {ticket.category ? <span> · {ticket.category}</span> : null} ·{' '}
          <time dateTime={ticket.createdAt}>Sent {formatTime(ticket.createdAt)}</time>
        </p>
      </header>

      <p role="status" className="text-sm text-slate-700">
        {notice || (created ? 'Your request was sent.' : '')}
      </p>

      <section aria-labelledby="portal-thread-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="portal-thread-heading" className="text-lg font-semibold">
            Conversation
          </h2>
          <button
            type="button"
            disabled={detail.isFetching}
            onClick={() => void detail.refetch().then((result) => result.isSuccess && setNotice('Conversation refreshed.'))}
            className="rounded border border-slate-300 px-3 py-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:text-slate-400"
          >
            {detail.isFetching ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {detail.isError ? <FormAlert {...describePortalError(detail.error, 'load')} /> : null}
        <PortalThread messages={messages} />
      </section>

      <ReplyForm slug={orgSlug} ticketId={ticketId} resolved={ticket.status === 'resolved'} onPosted={setNotice} />
    </article>
  )
}
