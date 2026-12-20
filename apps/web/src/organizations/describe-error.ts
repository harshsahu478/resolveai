import { ApiError } from '../api/errors.ts'
import type { ErrorText } from '../auth/describe-error.ts'

export type OrganizationAction = 'list' | 'create' | 'join' | 'open'

const UNAVAILABLE: Record<OrganizationAction, string> = {
  list: 'Your organizations are temporarily unavailable. Try again shortly.',
  create: 'Creating an organization is temporarily unavailable. Try again shortly.',
  join: 'Joining is temporarily unavailable. Try again shortly.',
  open: 'This organization is temporarily unavailable. Try again shortly.',
}

/** The failures every organization screen shares. Screens handle their own special cases first (409, 403, 404). */
export function describeOrganizationError(error: unknown, action: OrganizationAction): ErrorText {
  if (!(error instanceof ApiError)) return { text: 'Something unexpected happened. Try again.' }
  switch (error.kind) {
    case 'network':
      return { text: 'Could not reach the server. Check your connection and try again.' }
    case 'unavailable':
      return { text: UNAVAILABLE[action] }
    case 'forbidden':
      return { text: 'Request blocked. Reload the page and try again.' }
    case 'unauthenticated':
      return { text: 'Your session has ended. Sign in again.' }
    case 'validation':
      return { text: error.messages.join(' ') }
    case 'server':
      return { text: 'Something went wrong on our side. Try again.', reference: error.requestId }
    default:
      return { text: error.message }
  }
}
