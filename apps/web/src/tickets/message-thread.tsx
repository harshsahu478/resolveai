import type { StaffTicketMessage } from '@resolveai/validation'
import { formatTime } from './labels.ts'

function authorLabel(message: StaffTicketMessage): string {
  if (message.author === 'customer') return 'Customer'
  return message.isYou ? 'You' : 'Staff member'
}

/**
 * The whole thread, oldest first (TKT-2). A public reply and an internal note differ in words, border
 * style and background, never in colour alone: the label says who may see it. The body is text:
 * React escapes it, and line breaks are kept with CSS, so markup in a message is shown, not run.
 */
export function MessageThread({ messages }: { messages: StaffTicketMessage[] }) {
  if (messages.length === 0) return <p className="text-slate-600">No messages yet.</p>
  return (
    <ol className="space-y-3">
      {messages.map((message) => {
        const internal = message.visibility === 'internal'
        const label = internal ? 'Internal note · staff only' : 'Public reply · visible to the customer'
        const headingId = `message-${message.id}`
        return (
          <li key={message.id}>
            <article
              aria-labelledby={headingId}
              className={
                internal
                  ? 'rounded border-2 border-dashed border-amber-500 bg-amber-50 p-3'
                  : 'rounded border border-solid border-slate-300 bg-white p-3'
              }
            >
              <h3 id={headingId} className="text-sm font-semibold">
                {label}{' '}
                <span className="font-normal text-slate-700">
                  — from {authorLabel(message)},{' '}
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
