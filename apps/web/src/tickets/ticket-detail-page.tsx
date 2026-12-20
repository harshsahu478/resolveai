import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { ApiError } from '../api/errors.ts'
import { type ErrorText } from '../auth/describe-error.ts'
import { FormAlert } from '../auth/form-fields.tsx'
import { LoadingScreen } from '../auth/require-session.tsx'
import { useDocumentTitle } from '../auth/use-document-title.ts'
import { useTenant } from '../organizations/organizations.ts'
import { ActionBar } from './action-bar.tsx'
import { offeredActions } from './actions.ts'
import { NoteComposer, ReplyComposer } from './composers.tsx'
import { describeDetailError } from './describe-error.ts'
import { MessageThread } from './message-thread.tsx'
import { TicketHeader } from './ticket-header.tsx'
import { type TicketCommand, useTicketCommand, useTicketDetail, useTicketWriting } from './ticket-detail.ts'

/** The queue's search string, handed over by the queue's link, so "Back" restores the filters. Anything odd is dropped. */
function queueSearchFrom(state: unknown): string {
  if (typeof state !== 'object' || state === null || !('queueSearch' in state)) return ''
  const value = state.queueSearch
  return typeof value === 'string' && value.length <= 400 && /^\?[\x21-\x7e]*$/.test(value) ? value : ''
}

/**
 * The staff ticket page (TKT-2, TKT-3, TKT-4, INV-4, INV-5): header, the whole thread with public
 * replies and internal notes told apart, the actions and the two composers. What is offered comes
 * from `offeredActions` and is only a convenience; the API decides, and its refusals are shown here.
 */
export function TicketDetailPage() {
  const { orgSlug = '', ticketId = '' } = useParams()
  const { role } = useTenant()
  const queueSearch = queueSearchFrom(useLocation().state)
  const backTo = `/app/${orgSlug}${queueSearch}`
  const detail = useTicketDetail(orgSlug, ticketId)
  const command = useTicketCommand(orgSlug, ticketId)
  const writing = useTicketWriting(orgSlug, ticketId)
  const reference = detail.data?.ticket.reference
  useDocumentTitle(reference ?? 'Ticket')

  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState<ErrorText | null>(null)
  const inFlight = useRef(false)
  const heading = useRef<HTMLHeadingElement | null>(null)
  const failureBox = useRef<HTMLDivElement | null>(null)
  const focusHeading = useRef(false)
  const focusFailure = useRef(false)
  useEffect(() => {
    if (focusHeading.current && heading.current) {
      heading.current.focus()
      focusHeading.current = false
    } else if (focusFailure.current && failureBox.current) {
      failureBox.current.focus()
      focusFailure.current = false
    }
  })

  /** Runs one command. Resolves true on success. The button that was pressed may be gone afterwards, so focus goes to the heading. */
  async function run(input: TicketCommand, success: string): Promise<boolean> {
    if (inFlight.current) return false
    inFlight.current = true
    setFailure(null)
    setNotice('')
    try {
      await command.mutateAsync(input)
      setNotice(success)
      focusHeading.current = true
      return true
    } catch (error) {
      setFailure(describeDetailError(error, input.command))
      focusFailure.current = true
      return false
    } finally {
      inFlight.current = false
    }
  }

  if (detail.isPending) return <LoadingScreen />
  if (detail.isError && !detail.data) {
    if (detail.error instanceof ApiError && detail.error.kind === 'not_found') {
      return (
        <section>
          <h1 className="text-2xl font-semibold">Ticket not found</h1>
          <p className="mt-2 text-slate-600">There is no such ticket here.</p>
          <Link to={backTo} className="mt-4 inline-block text-blue-700 underline">
            Back to the queue
          </Link>
        </section>
      )
    }
    return (
      <section className="space-y-3">
        <FormAlert {...describeDetailError(detail.error, 'load')} />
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
  const offered = offeredActions(role, ticket)

  return (
    <article className="space-y-6" aria-label={`Ticket ${ticket.reference}`}>
      <TicketHeader ticket={ticket} backTo={backTo} headingRef={(element) => (heading.current = element)} />

      <p role="status" className="text-sm text-slate-700">
        {notice}
      </p>
      {failure ? (
        <div ref={failureBox} tabIndex={-1} className="outline-none">
          <FormAlert {...failure} />
        </div>
      ) : null}

      <ActionBar slug={orgSlug} offered={offered} busy={writing} onCommand={run} />

      <section aria-labelledby="thread-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="thread-heading" className="text-lg font-semibold">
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
        {detail.isError ? <FormAlert {...describeDetailError(detail.error, 'load')} /> : null}
        <MessageThread messages={messages} />
      </section>

      {offered.reply ? (
        <ReplyComposer
          slug={orgSlug}
          ticketId={ticketId}
          busy={writing}
          onPosted={setNotice}
          offered={offered}
          assignedToYou={ticket.assignment === 'you'}
        />
      ) : (
        <p className="rounded border border-slate-200 bg-white p-3 text-slate-700">
          {offered.replyHint === 'claim'
            ? 'Claim this ticket to reply to the customer.'
            : `This ticket is assigned to ${ticket.assignee?.email ?? 'another member'}. Only the assignee, a Manager or an Admin can reply to the customer.`}
        </p>
      )}
      <NoteComposer slug={orgSlug} ticketId={ticketId} busy={writing} onPosted={setNotice} />
    </article>
  )
}
