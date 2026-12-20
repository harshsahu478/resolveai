import { ApiError } from '../api/errors.ts'

export type AuthAction = 'sign-in' | 'sign-up' | 'verify' | 'sign-out' | 'session'

export interface ErrorText {
  readonly text: string
  /** A 500's request ID, so a user's report can be matched to a server log line. */
  readonly reference?: string
}

const UNAVAILABLE: Record<AuthAction, string> = {
  'sign-in': 'Sign-in is temporarily unavailable. Try again shortly.',
  'sign-up': 'Sign-up is temporarily unavailable. Try again shortly.',
  verify: 'Confirming your email is temporarily unavailable. Try again shortly.',
  'sign-out': 'Could not sign out. Try again.',
  session: 'The service is temporarily unavailable. Try again shortly.',
}

/**
 * One place that turns a failed auth call into text. A wrong password and an unverified account are
 * the same 401 on purpose (AUTH-6), so the sign-in text names neither. Nothing here includes what
 * the user typed.
 */
export function describeAuthError(error: unknown, action: AuthAction): ErrorText {
  if (!(error instanceof ApiError)) return { text: 'Something unexpected happened. Try again.' }
  switch (error.kind) {
    case 'network':
      return { text: 'Could not reach the server. Check your connection and try again.' }
    case 'unavailable':
      return { text: UNAVAILABLE[action] }
    case 'forbidden':
      return { text: 'Request blocked. Reload the page and try again.' }
    case 'unauthenticated':
      return { text: action === 'sign-in' ? 'Invalid email or password.' : 'Your session has ended. Sign in again.' }
    case 'validation':
      return { text: error.messages.join(' ') }
    case 'server':
      return { text: 'Something went wrong on our side. Try again.', reference: error.requestId }
    default:
      return { text: error.message }
  }
}
