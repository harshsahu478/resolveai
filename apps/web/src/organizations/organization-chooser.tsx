import type { MembershipEntry, MembershipRoleName } from '@resolveai/validation'
import { Link } from 'react-router'
import { FormAlert } from '../auth/form-fields.tsx'
import { describeOrganizationError } from './describe-error.ts'
import { tenantPath, useOrganizations } from './organizations.ts'

const ROLE_LABEL: Record<MembershipRoleName, string> = {
  admin: 'Admin',
  manager: 'Manager',
  agent: 'Agent',
  customer: 'Customer',
}

const byName = (a: MembershipEntry, b: MembershipEntry) =>
  a.organization.name.localeCompare(b.organization.name) || a.organization.slug.localeCompare(b.organization.slug)

function Group({ title, entries }: { title: string; entries: MembershipEntry[] }) {
  if (entries.length === 0) return null
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <ul className="divide-y divide-slate-200 rounded border border-slate-200 bg-white">
        {entries.map((entry) => (
          <li key={entry.organization.id}>
            <Link
              to={tenantPath(entry.kind, entry.organization.slug)}
              className="flex items-baseline justify-between gap-4 px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700"
            >
              <span>
                <span className="font-medium">{entry.organization.name}</span>{' '}
                <span className="font-mono text-sm text-slate-600">{entry.organization.slug}</span>
              </span>
              <span className="text-sm text-slate-600">{ROLE_LABEL[entry.role]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The organization chooser (TEN-8). A user can be staff in one organization and a customer in
 * another, so entries are grouped by `kind`, which decides the link: `/app/…` or `/portal/…`.
 * There is no automatic redirect, even with one organization: the create and join actions stay in reach.
 */
export function OrganizationChooser() {
  const organizations = useOrganizations()

  if (organizations.isPending) {
    return (
      <p role="status" className="text-slate-600">
        Loading your organizations…
      </p>
    )
  }
  if (organizations.isError) {
    return (
      <div className="space-y-3">
        <FormAlert {...describeOrganizationError(organizations.error, 'list')} />
        <button
          type="button"
          onClick={() => void organizations.refetch()}
          className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
        >
          Try again
        </button>
      </div>
    )
  }

  const entries = [...organizations.data].sort(byName)
  const staff = entries.filter((entry) => entry.kind === 'staff')
  const customer = entries.filter((entry) => entry.kind === 'customer')
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Your organizations</h1>
      {entries.length === 0 ? (
        <p className="text-slate-700">
          You are not part of any organization yet. Create one for your support team, or join the customer portal of an
          organization you buy from.
        </p>
      ) : null}
      <Group title="Support workspaces" entries={staff} />
      <Group title="Customer portals" entries={customer} />
      <p className="space-x-4">
        <Link to="/organizations/new" className="text-blue-700 underline">
          Create an organization
        </Link>
        <Link to="/organizations/join" className="text-blue-700 underline">
          Join a customer portal
        </Link>
      </p>
    </div>
  )
}
