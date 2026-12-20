import type { StaffTicketDetailTicket } from '@resolveai/validation'
import { Link } from 'react-router'
import { STATUS_LABEL, assignmentLabel, formatTime, requesterLabel } from './labels.ts'

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-slate-600">{term}</dt>
      <dd>{children}</dd>
    </div>
  )
}

export function TicketHeader({
  ticket,
  backTo,
  headingRef,
}: {
  ticket: StaffTicketDetailTicket
  backTo: string
  headingRef: (element: HTMLHeadingElement | null) => void
}) {
  return (
    <header className="space-y-3">
      <Link to={backTo} className="text-sm text-blue-700 underline">
        Back to the queue
      </Link>
      <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
        <span className="font-mono text-lg text-slate-600">{ticket.reference}</span> <span>{ticket.subject}</span>
      </h1>
      <p className="flex flex-wrap gap-2">
        <span className="rounded bg-slate-100 px-2 py-0.5 text-sm text-slate-700">{STATUS_LABEL[ticket.status]}</span>
        {ticket.escalated ? <span className="rounded bg-red-100 px-2 py-0.5 text-sm text-red-900">Escalated</span> : null}
      </p>
      <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
        <Fact term="Assigned to">{assignmentLabel(ticket)}</Fact>
        <Fact term="Requester">{requesterLabel(ticket)}</Fact>
        {ticket.category ? <Fact term="Category">{ticket.category}</Fact> : null}
        <Fact term="Created">
          <time dateTime={ticket.createdAt}>{formatTime(ticket.createdAt)}</time>
        </Fact>
        <Fact term="Updated">
          <time dateTime={ticket.updatedAt}>{formatTime(ticket.updatedAt)}</time>
        </Fact>
        {ticket.firstResponseAt ? (
          <Fact term="First response">
            <time dateTime={ticket.firstResponseAt}>{formatTime(ticket.firstResponseAt)}</time>
          </Fact>
        ) : null}
        {ticket.resolvedAt ? (
          <Fact term="Resolved">
            <time dateTime={ticket.resolvedAt}>{formatTime(ticket.resolvedAt)}</time>
          </Fact>
        ) : null}
      </dl>
    </header>
  )
}
