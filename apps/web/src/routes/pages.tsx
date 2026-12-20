import { Link, NavLink, Outlet } from 'react-router'
import { describeAuthError } from '../auth/describe-error.ts'
import { FormAlert } from '../auth/form-fields.tsx'
import { useSession, useSignOut } from '../auth/session.ts'
import { OrganizationChooser } from '../organizations/organization-chooser.tsx'
import { useTenant } from '../organizations/organizations.ts'
import { PortalTicketList } from '../portal/portal-ticket-list.tsx'
import { TicketQueue } from '../tickets/ticket-queue.tsx'

// The router shell (FE-2) with the sign-in state (FE-3). The workspace and portal pages are still
// placeholders: the organization chooser, the staff queue and ticket detail, and the portal replace
// them one task at a time.
// The route slug identifies the requested organization but proves nothing: the API checks the
// signed-in user's membership on every request (ARCHITECTURE §5.2).

export function RootLayout() {
  const session = useSession()
  const signOut = useSignOut()
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <nav className="mx-auto flex max-w-5xl items-center gap-4 px-4 py-3" aria-label="Main">
          <NavLink to="/" className="text-lg font-semibold">
            ResolveAI
          </NavLink>
          {session.data ? (
            <div className="ml-auto flex items-center gap-3">
              <span className="text-sm text-slate-600">Signed in</span>
              <button
                type="button"
                disabled={signOut.isPending}
                onClick={() => signOut.mutate()}
                className="rounded border border-slate-300 px-3 py-1 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:text-slate-400"
              >
                {signOut.isPending ? 'Signing out…' : 'Sign out'}
              </button>
            </div>
          ) : null}
        </nav>
        {signOut.error ? (
          <div className="mx-auto max-w-5xl px-4 pb-3">
            <FormAlert {...describeAuthError(signOut.error, 'sign-out')} />
          </div>
        ) : null}
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  )
}

export function HomePage() {
  const session = useSession()
  if (session.data) return <OrganizationChooser />
  return (
    <section>
      <h1 className="text-2xl font-semibold">ResolveAI</h1>
      <p className="mt-2 text-slate-600">Support workspace for your organization.</p>
      {session.data === null ? (
        <p className="mt-4 space-x-4">
          <Link to="/sign-in" className="text-blue-700 underline">
            Sign in
          </Link>
          <Link to="/sign-up" className="text-blue-700 underline">
            Create an account
          </Link>
        </p>
      ) : null}
    </section>
  )
}

export function StaffWorkspacePage() {
  const { organization, role } = useTenant()
  return (
    <section>
      <h1 className="text-2xl font-semibold">Staff workspace</h1>
      <p className="mt-2 text-slate-600">
        {organization.name} <span className="font-mono">{organization.slug}</span> · {role}
      </p>
      <TicketQueue slug={organization.slug} role={role} />
    </section>
  )
}

export function PortalPage() {
  const { organization } = useTenant()
  return (
    <section>
      <h1 className="text-2xl font-semibold">Customer portal</h1>
      <p className="mt-2 text-slate-600">
        {organization.name} <span className="font-mono">{organization.slug}</span>
      </p>
      <PortalTicketList slug={organization.slug} />
    </section>
  )
}

export function NotFoundPage() {
  return (
    <section>
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="mt-2 text-slate-600">There is nothing at this address.</p>
      <NavLink to="/" className="mt-4 inline-block text-blue-700 underline">
        Back to the start
      </NavLink>
    </section>
  )
}
