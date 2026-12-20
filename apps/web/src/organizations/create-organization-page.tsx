import { zodResolver } from '@hookform/resolvers/zod'
import { type CreateOrganizationRequest, createOrganizationRequestSchema } from '@resolveai/validation'
import { useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate } from 'react-router'
import { ApiError } from '../api/errors.ts'
import { FormAlert, PageCard, SubmitButton } from '../auth/form-fields.tsx'
import { useDocumentTitle } from '../auth/use-document-title.ts'
import { describeOrganizationError } from './describe-error.ts'
import { useCreateOrganization } from './organizations.ts'
import { suggestSlug } from './slugs.ts'

const INPUT =
  'mt-1 block w-full rounded border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 aria-[invalid=true]:border-red-700'

/**
 * Create an organization (J1, TEN-8): the creator becomes its Admin. The slug is suggested from the
 * name until the user types in the slug field; it is only a suggestion, and the shared schema and
 * the API decide what is valid. A taken slug (409) is a field error and keeps what was typed.
 */
export function CreateOrganizationPage() {
  useDocumentTitle('Create an organization')
  const navigate = useNavigate()
  const create = useCreateOrganization()
  const inFlight = useRef(false)
  const [slugEdited, setSlugEdited] = useState(false)
  const {
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<CreateOrganizationRequest>({
    resolver: zodResolver(createOrganizationRequestSchema),
    defaultValues: { name: '', slug: '' },
  })

  async function onSubmit(values: CreateOrganizationRequest) {
    if (inFlight.current) return // a second click or Enter before the first request has settled
    inFlight.current = true
    try {
      const created = await create.mutateAsync(values)
      await navigate(`/app/${created.organization.slug}`)
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'conflict') {
        setError('slug', { type: 'server', message: 'That slug is already taken. Choose another.' })
      }
    } finally {
      inFlight.current = false
    }
  }

  const conflict = create.error instanceof ApiError && create.error.kind === 'conflict'
  const nameRegistration = register('name', {
    onChange: (event: { target: { value: string } }) => {
      if (!slugEdited) setValue('slug', suggestSlug(event.target.value), { shouldValidate: false })
    },
  })
  const slugRegistration = register('slug', {
    onChange: () => {
      setSlugEdited(true)
    },
  })

  return (
    <PageCard title="Create an organization">
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
        {create.error && !conflict ? <FormAlert {...describeOrganizationError(create.error, 'create')} /> : null}
        <div>
          <label htmlFor="org-name" className="block text-sm font-medium">
            Organization name
          </label>
          <input
            id="org-name"
            type="text"
            autoComplete="organization"
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? 'org-name-error' : undefined}
            className={INPUT}
            {...nameRegistration}
          />
          {errors.name ? (
            <p id="org-name-error" className="mt-1 text-sm text-red-700">
              {errors.name.message}
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor="org-slug" className="block text-sm font-medium">
            Address
          </label>
          <p id="org-slug-hint" className="text-sm text-slate-600">
            Lowercase letters and digits, single hyphens between them, 3 to 63 characters. It appears in your
            workspace and portal addresses.
          </p>
          <input
            id="org-slug"
            type="text"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={errors.slug ? true : undefined}
            aria-describedby={errors.slug ? 'org-slug-hint org-slug-error' : 'org-slug-hint'}
            className={`${INPUT} font-mono`}
            {...slugRegistration}
          />
          {errors.slug ? (
            <p id="org-slug-error" className="mt-1 text-sm text-red-700">
              {errors.slug.message}
            </p>
          ) : null}
        </div>
        <SubmitButton pending={isSubmitting} label="Create organization" pendingLabel="Creating…" />
      </form>
      <p className="text-sm">
        <Link to="/" className="text-blue-700 underline">
          Back to your organizations
        </Link>
      </p>
    </PageCard>
  )
}
