import { ApiError } from '../api/errors.ts'
import type { ErrorText } from '../auth/describe-error.ts'

export type PortalAction = 'list' | 'load' | 'create' | 'reply'

const PAST: Record<PortalAction, string> = {
  list: 'load your requests',
  load: 'load this request',
  create: 'send your request',
  reply: 'send your reply',
}

/**
 * One place that turns a failed portal call into text. The API decides what is allowed; this only
 * says what happened. What the customer typed is never part of the text.
 */
export function describePortalError(error: unknown, action: PortalAction): ErrorText {
  if (!(error instanceof ApiError)) return { text: 'Something unexpected happened. Try again.' }
  switch (error.kind) {
    case 'network':
      return { text: 'Could not reach the server. Check your connection and try again.' }
    case 'unavailable':
      return { text: `Could not ${PAST[action]}: the service is temporarily unavailable. Try again shortly.` }
    case 'forbidden':
      return { text: `You cannot ${PAST[action]}.` }
    case 'not_found':
      return { text: 'This request is no longer available.' }
    case 'conflict':
      return { text: 'The request changed while you were working. The page was refreshed; try again.' }
    case 'validation':
      return { text: error.messages.join(' ') }
    case 'unauthenticated':
      return { text: 'Your session has ended. Sign in again.' }
    case 'server':
      return { text: 'Something went wrong on our side. Try again.', reference: error.requestId }
    default:
      return { text: error.message }
  }
}
