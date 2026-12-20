import { organizationSlugSchema } from '@resolveai/validation'
import { useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate } from 'react-router'
import { ApiError } from '../api/errors.ts'
import { FormAlert, PageCard, SubmitButton } from '../auth/form-fields.tsx'
import { useDocumentTitle } from '../auth/use-document-title.ts'
import { describeOrganizationError } from './describe-error.ts'
import { useJoinOrganization } from './organizations.ts'
import { slugFromInput } from './slugs.ts'

interface JoinForm {
  address: string
}

/** The error text of the shared slug schema for what was typed, or `true` when it is valid. */
function validateAddress(value: string): string | true {
  const parsed = organizationSlugSchema.safeParse(slugFromInput(value))
  return parsed.success ? true : (parsed.error.issues[0]?.message ?? 'Not a valid address')
}

/**
 * Join an organization's customer portal by its address (CUS-1, D9). Accepts a bare slug or a pasted
 * `/portal/<slug>` address; the shared schema validates the slug afterwards and the API decides the rest.
 * Joining is safe to repeat (200 for an existing customer). A 404 never says whether the organization exists.
 */
export function JoinOrganizationPage() {
  useDocumentTitle('Join a customer portal')
  const navigate = useNavigate()
  const join = useJoinOrganization()
  const inFlight = useRef(false)
  const [attempted, setAttempted] = useState('')
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<JoinForm>({ defaultValues: { address: '' } })

  async function onSubmit(values: JoinForm) {
    if (inFlight.current) return
    inFlight.current = true
    const slug = slugFromInput(values.address)
    setAttempted(slug)
    try {
      const joined = await join.mutateAsync(slug)
      await navigate(`/portal/${joined.organization.slug}`)
    } catch {
      // The error is shown from `join.error` below.
    } finally {
      inFlight.current = false
    }
  }

  const error = join.error
  let alert = null
  if (error instanceof ApiError && error.kind === 'not_found') {
    alert = <FormAlert text="No organization has that address. Check it and try again." />
  } else if (error instanceof ApiError && error.kind === 'forbidden') {
    // The API answers 403 for a deactivated membership; a blocked request (CSRF) is also 403.
    alert = <FormAlert text="You cannot join this organization. If you think this is a mistake, reload the page and try again, or contact the organization." />
  } else if (error) {
    alert = <FormAlert {...describeOrganizationError(error, 'join')} />
  }
  const staffThere = error instanceof ApiError && error.kind === 'conflict'

  return (
    <PageCard title="Join a customer portal">
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
        {alert}
        {staffThere ? (
          <div role="alert" className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
            <p>You are already a staff member of this organization.</p>
            <Link to={`/app/${attempted}`} className="text-blue-700 underline">
              Open its workspace
            </Link>
          </div>
        ) : null}
        <div>
          <label htmlFor="join-address" className="block text-sm font-medium">
            Portal address
          </label>
          <p id="join-address-hint" className="text-sm text-slate-600">
            Type the organization's address, or paste its portal link.
          </p>
          <input
            id="join-address"
            type="text"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={errors.address ? true : undefined}
            aria-describedby={errors.address ? 'join-address-hint join-address-error' : 'join-address-hint'}
            className="mt-1 block w-full rounded border border-slate-300 bg-white px-3 py-2 font-mono text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 aria-[invalid=true]:border-red-700"
            {...register('address', { validate: validateAddress })}
          />
          {errors.address ? (
            <p id="join-address-error" className="mt-1 text-sm text-red-700">
              {errors.address.message}
            </p>
          ) : null}
        </div>
        <SubmitButton pending={isSubmitting} label="Join" pendingLabel="Joining…" />
      </form>
      <p className="text-sm">
        <Link to="/" className="text-blue-700 underline">
          Back to your organizations
        </Link>
      </p>
    </PageCard>
  )
}
