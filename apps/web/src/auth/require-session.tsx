import { Navigate, Outlet, useLocation } from 'react-router'
import { describeAuthError } from './describe-error.ts'
import { useSession } from './session.ts'
import { type RememberedTarget, targetFrom } from './target.ts'

export function LoadingScreen() {
  return (
    <p role="status" className="text-slate-600">
      Loading…
    </p>
  )
}

function SessionUnavailable({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { text } = describeAuthError(error, 'session')
  return (
    <section>
      <h1 className="text-2xl font-semibold">Can't check your session</h1>
      <p role="alert" className="mt-2 text-slate-700">
        {text}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
      >
        Try again
      </button>
    </section>
  )
}

/**
 * Wraps the staff and portal routes. Hiding a page is UX, not security: the API checks the session
 * and the membership on every request (ARCHITECTURE §5.3). A signed-out visitor goes to sign-in with
 * the page they wanted remembered; an outage shows a retry, never a redirect.
 */
export function RequireSession() {
  const session = useSession()
  const location = useLocation()
  if (session.isPending) return <LoadingScreen />
  if (session.isError) return <SessionUnavailable error={session.error} onRetry={() => void session.refetch()} />
  if (!session.data) {
    const remembered: RememberedTarget = { from: `${location.pathname}${location.search}` }
    return <Navigate to="/sign-in" replace state={remembered} />
  }
  return <Outlet />
}

/** Wraps sign-in and sign-up: someone who is signed in has no use for them. */
export function RedirectIfSignedIn() {
  const session = useSession()
  const location = useLocation()
  if (session.isPending) return <LoadingScreen />
  if (session.data) return <Navigate to={targetFrom(location.state)} replace />
  return <Outlet />
}
