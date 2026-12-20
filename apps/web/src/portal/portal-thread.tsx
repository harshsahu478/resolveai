import type { CustomerTicketMessage } from '@resolveai/validation'
import { formatTime } from '../tickets/labels.ts'

/**
 * The conversation on a request (FE-7; TKT-2, CUS-3), oldest first. The API sends only public
 * messages, and this component reads exactly three fields of each: `body`, `author` and `createdAt`
 * (plus `id` as the key). It has no notion of visibility, so nothing else a response might carry
 * can reach the screen. The author is said in words, never by colour alone. The body is text: React
 * escapes it and CSS keeps the line breaks, so markup in a message is shown, not run.
 */
export function PortalThread({ messages }: { messages: CustomerTicketMessage[] }) {
  if (messages.length === 0) return <p className="text-slate-600">No messages yet.</p>
  return (
    <ol className="space-y-3">
      {messages.map((message) => {
        const mine = message.author === 'you'
        const headingId = `portal-message-${message.id}`
        return (
          <li key={message.id}>
            <article
              aria-labelledby={headingId}
              className={mine ? 'rounded border border-blue-300 bg-blue-50 p-3' : 'rounded border border-slate-300 bg-white p-3'}
            >
              <h3 id={headingId} className="text-sm font-semibold">
                {mine ? 'You' : 'Support'}{' '}
                <span className="font-normal text-slate-700">
                  <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
                </span>
              </h3>
              <p className="mt-2 break-words whitespace-pre-wrap">{message.body}</p>
            </article>
          </li>
        )
      })}
    </ol>
  )
}
