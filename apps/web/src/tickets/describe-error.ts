import { ApiError } from '../api/errors.ts'
import type { ErrorText } from '../auth/describe-error.ts'

export type DetailAction = 'claim' | 'assign' | 'unassign' | 'resolve' | 'reply' | 'note' | 'load' | 'assignees'

const PAST: Record<DetailAction, string> = {
  claim: 'claim this ticket',
  assign: 'assign this ticket',
  unassign: 'unassign this ticket',
  resolve: 'resolve this ticket',
  reply: 'send the reply',
  note: 'add the note',
  load: 'load this ticket',
  assignees: 'load the people you can assign',
}

/**
 * One place that turns a refused or failed call on the ticket page into text. The API decides what is
 * allowed; this only says what happened. A draft is never part of the text.
 */
export function describeDetailError(error: unknown, action: DetailAction): ErrorText {
  if (!(error instanceof ApiError)) return { text: 'Something unexpected happened. Try again.' }
  switch (error.kind) {
    case 'network':
      return { text: 'Could not reach the server. Check your connection and try again.' }
    case 'unavailable':
      return { text: `Could not ${PAST[action]}: the service is temporarily unavailable. Try again shortly.` }
    case 'forbidden':
      return {
        text:
          action === 'claim'
            ? 'Someone else already holds this ticket. The page was refreshed.'
            : `You cannot ${PAST[action]}. The ticket may have changed; the page was refreshed.`,
      }
    case 'not_found':
      return { text: 'This ticket is no longer available.' }
    case 'conflict':
      return { text: 'The ticket changed while you were working. The page was refreshed; try again.' }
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
