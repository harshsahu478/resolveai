import { zodResolver } from '@hookform/resolvers/zod'
import {
  type CreateTicketRequest,
  createTicketRequestSchema,
  TICKET_CATEGORY_MAX_LENGTH,
  TICKET_SUBJECT_MAX_LENGTH,
} from '@resolveai/validation'
import { useId, useRef } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link, useNavigate, useParams } from 'react-router'
import { FormAlert } from '../auth/form-fields.tsx'
import { useDocumentTitle } from '../auth/use-document-title.ts'
import { describePortalError } from './describe-portal-error.ts'
import { characterCount } from './character-count.ts'
import { PortalBodyField } from './portal-body-field.tsx'
import { useCreatePortalTicket } from './portal-tickets.ts'

const INPUT =
  'mt-1 block w-full rounded border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 aria-[invalid=true]:border-red-700'

function TextField({
  label,
  hint,
  registration,
  error,
  maxLength,
}: {
  label: string
  hint: string
  registration: ReturnType<ReturnType<typeof useForm>['register']>
  error: string | undefined
  maxLength: number
}) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <p id={hintId} className="text-sm text-slate-600">
        {hint}
      </p>
      <input
        id={id}
        type="text"
        autoComplete="off"
        maxLength={maxLength * 2}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        className={INPUT}
        {...registration}
      />
      {error ? (
        <p id={errorId} className="mt-1 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Send a new request (TKT-1): a subject, a description and an optional category (free text). The
 * ticket starts as "Received". The create route has no idempotency key, so the button is disabled
 * while the request runs and a ref stops a second submit; a failed submit keeps every field.
 */
export function NewTicketPage() {
  useDocumentTitle('New request')
  const { orgSlug = '' } = useParams()
  const navigate = useNavigate()
  const create = useCreatePortalTicket(orgSlug)
  const inFlight = useRef(false)
  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(createTicketRequestSchema),
    defaultValues: { subject: '', body: '', category: '' },
  })
  const body = useWatch({ control, name: 'body' })

  async function onSubmit(values: CreateTicketRequest) {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const { ticket } = await create.mutateAsync(values)
      await navigate(`/portal/${orgSlug}/tickets/${ticket.id}`, { state: { created: true } })
    } catch {
      // The failure is shown from `create.error`; the form keeps what was typed.
    } finally {
      inFlight.current = false
    }
  }

  return (
    <section className="max-w-2xl space-y-4">
      <Link to={`/portal/${orgSlug}`} className="text-blue-700 underline">
        Back to your requests
      </Link>
      <h1 className="text-2xl font-semibold">New request</h1>
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
        {create.error ? <FormAlert {...describePortalError(create.error, 'create')} /> : null}
        <TextField
          label="Subject"
          hint={`A short summary, up to ${TICKET_SUBJECT_MAX_LENGTH} characters.`}
          registration={register('subject')}
          error={errors.subject?.message}
          maxLength={TICKET_SUBJECT_MAX_LENGTH}
        />
        <PortalBodyField
          label="Description"
          description="Tell support what happened."
          registration={register('body')}
          length={characterCount(body)}
          error={errors.body?.message}
          rows={8}
        />
        <TextField
          label="Category (optional)"
          hint={`For example Billing or Account, up to ${TICKET_CATEGORY_MAX_LENGTH} characters.`}
          registration={register('category')}
          error={errors.category?.message}
          maxLength={TICKET_CATEGORY_MAX_LENGTH}
        />
        <button
          type="submit"
          disabled={create.isPending}
          className="rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:bg-slate-400"
        >
          {create.isPending ? 'Sending…' : 'Send request'}
        </button>
      </form>
    </section>
  )
}
