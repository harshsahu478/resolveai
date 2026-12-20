import { NavLink, Outlet, useParams } from 'react-router'

// Placeholders for the router shell (FE-2). Each real screen replaces one of these as it is built:
// sign-in first, then the organization chooser, the staff queue and ticket detail, and the portal.
// The route slug identifies the requested organization but proves nothing: the API checks the
// signed-in user's membership on every request (ARCHITECTURE §5.2).

export function RootLayout() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <nav className="mx-auto flex max-w-5xl items-center gap-4 px-4 py-3" aria-label="Main">
          <NavLink to="/" className="text-lg font-semibold">
            ResolveAI
          </NavLink>
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  )
}

export function HomePage() {
  return (
    <section>
      <h1 className="text-2xl font-semibold">ResolveAI</h1>
      <p className="mt-2 text-slate-600">Support workspace for your organization. Sign-in arrives in the next step.</p>
    </section>
  )
}

export function StaffWorkspacePage() {
  const { orgSlug } = useParams()
  return (
    <section>
      <h1 className="text-2xl font-semibold">Staff workspace</h1>
      <p className="mt-2 text-slate-600">
        Organization: <span className="font-mono">{orgSlug}</span>
      </p>
    </section>
  )
}

export function PortalPage() {
  const { orgSlug } = useParams()
  return (
    <section>
      <h1 className="text-2xl font-semibold">Customer portal</h1>
      <p className="mt-2 text-slate-600">
        Organization: <span className="font-mono">{orgSlug}</span>
      </p>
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
