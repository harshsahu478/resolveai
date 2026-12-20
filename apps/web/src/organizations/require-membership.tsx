import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, Outlet, useParams } from 'react-router'
import { ApiError } from '../api/errors.ts'
import { FormAlert } from '../auth/form-fields.tsx'
import { LoadingScreen } from '../auth/require-session.tsx'
import { describeOrganizationError } from './describe-error.ts'
import { type TenantKind, tenantPath, useTenantContext } from './organizations.ts'

function Neutral() {
  return (
    <section>
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="mt-2 text-slate-600">There is nothing at this address.</p>
      <Link to="/" className="mt-4 inline-block text-blue-700 underline">
        Back to your organizations
      </Link>
    </section>
  )
}

/**
 * Sits inside `RequireSession`. Proves the membership with the API's own context route; hiding a
 * page is UX, not security (ARCHITECTURE §5.3). A 404 (unknown slug, or not a member) is always the
 * neutral page. A 403 means an active member of the other kind (staff at a portal address, or the
 * reverse), so only then does the page say so and link to the right side. An outage offers a retry.
 */
export function RequireMembership({ kind }: { kind: TenantKind }) {
  const { orgSlug = '' } = useParams()
  const queryClient = useQueryClient()
  const context = useTenantContext(kind, orgSlug)

  // Leaving this organization (another slug, or away from its pages) drops what was cached for it.
  useEffect(
    () => () => {
      queryClient.removeQueries({ queryKey: ['org', orgSlug] })
    },
    [queryClient, orgSlug],
  )

  if (context.isPending) return <LoadingScreen />
  if (context.isError) {
    const error = context.error
    if (error instanceof ApiError && error.kind === 'not_found') return <Neutral />
    if (error instanceof ApiError && error.kind === 'forbidden') {
      const other: TenantKind = kind === 'staff' ? 'customer' : 'staff'
      return (
        <section>
          <h1 className="text-2xl font-semibold">That address is for {kind === 'staff' ? 'staff' : 'customers'}</h1>
          <p className="mt-2 text-slate-600">
            You are signed in as {kind === 'staff' ? 'a customer' : 'a member of staff'} of this organization.
          </p>
          <Link to={tenantPath(other, orgSlug)} className="mt-4 inline-block text-blue-700 underline">
            Open the {kind === 'staff' ? 'customer portal' : 'staff workspace'}
          </Link>
        </section>
      )
    }
    return (
      <section className="space-y-3">
        <FormAlert {...describeOrganizationError(error, 'open')} />
        <button
          type="button"
          onClick={() => void context.refetch()}
          className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Try again
        </button>
      </section>
    )
  }
  return <Outlet context={context.data} />
}
