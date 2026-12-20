import type { StaffTicketSummary } from '@resolveai/validation'
import { Link } from 'react-router'
import { STATUS_LABEL, assignmentLabel, formatTime, requesterLabel } from './labels.ts'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700'

export function TicketRow({
  slug,
  queueSearch,
  ticket,
  claiming,
  onClaim,
  linkRef,
}: {
  slug: string
  /** The queue's search string, so the ticket page can send the user back to the same tab and filters. */
  queueSearch: string
  ticket: StaffTicketSummary
  claiming: boolean
  onClaim: (ticket: StaffTicketSummary) => void
  linkRef: (element: HTMLAnchorElement | null) => void
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0 space-y-1">
        <p className="flex flex-wrap items-center gap-2">
          <Link
            ref={linkRef}
            to={`/app/${slug}/tickets/${ticket.id}`}
            state={{ queueSearch }}
            className={`font-mono text-sm text-blue-700 underline ${FOCUS}`}
          >
            {ticket.reference}
          </Link>
          <span className="font-medium break-words">{ticket.subject}</span>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{STATUS_LABEL[ticket.status]}</span>
          {ticket.escalated ? (
            <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-900">Escalated</span>
          ) : null}
        </p>
        <p className="text-sm text-slate-600">
          {ticket.category ? <span>{ticket.category} · </span> : null}
          <span>From {requesterLabel(ticket)}</span> · <span>Assigned to {assignmentLabel(ticket)}</span> ·{' '}
          <time dateTime={ticket.updatedAt}>Updated {formatTime(ticket.updatedAt)}</time>
        </p>
      </div>
      {ticket.assignment === 'unassigned' ? (
        <button
          type="button"
          disabled={claiming}
          onClick={() => onClaim(ticket)}
          aria-label={`Claim ${ticket.reference}`}
          className={`rounded border border-slate-300 px-3 py-1 text-sm disabled:cursor-not-allowed disabled:text-slate-400 ${FOCUS}`}
        >
          {claiming ? 'Claiming…' : 'Claim'}
        </button>
      ) : null}
    </li>
  )
}
