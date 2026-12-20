import { Link, useLocation, useParams } from 'react-router'
import { useDocumentTitle } from '../auth/use-document-title.ts'

/** What the queue's links open until FE-6 builds the detail view. It makes no API call. */
export function TicketDetailPlaceholder() {
  const { orgSlug = '' } = useParams()
  const state: unknown = useLocation().state
  const reference =
    typeof state === 'object' && state !== null && 'reference' in state && typeof state.reference === 'string'
      ? state.reference
      : null
  useDocumentTitle(reference ?? 'Ticket')
  return (
    <section>
      <h1 className="text-2xl font-semibold">{reference ?? 'Ticket'}</h1>
      <p className="mt-2 text-slate-600">The ticket view is coming next.</p>
      <Link to={`/app/${orgSlug}`} className="mt-4 inline-block text-blue-700 underline">
        Back to the queue
      </Link>
    </section>
  )
}
