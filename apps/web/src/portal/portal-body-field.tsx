import { TICKET_BODY_MAX_LENGTH } from '@resolveai/validation'
import { useId } from 'react'
import type { UseFormRegisterReturn } from 'react-hook-form'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700'

/** A labelled textarea with a character count against the body limit; the error is linked with `aria-describedby`. */
export function PortalBodyField({
  label,
  description,
  registration,
  length,
  error,
  rows = 6,
}: {
  label: string
  description: string
  registration: UseFormRegisterReturn
  length: number
  error: string | undefined
  rows?: number
}) {
  const id = useId()
  const descId = `${id}-desc`
  const errorId = `${id}-error`
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <p id={descId} className="text-sm text-slate-600">
        {description} {length} of {TICKET_BODY_MAX_LENGTH.toLocaleString('en')} characters.
      </p>
      <textarea
        id={id}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${descId} ${errorId}` : descId}
        className={`mt-1 block w-full rounded border border-slate-300 bg-white px-3 py-2 aria-[invalid=true]:border-red-700 ${FOCUS}`}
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
