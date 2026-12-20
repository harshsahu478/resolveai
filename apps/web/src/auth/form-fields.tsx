import { type ReactNode, useId, useState } from 'react'
import type { UseFormRegisterReturn } from 'react-hook-form'
import type { ErrorText } from './describe-error.ts'

const INPUT =
  'mt-1 block w-full rounded border border-slate-300 bg-white px-3 py-2 text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700 aria-[invalid=true]:border-red-700'

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null
  return (
    <p id={id} className="mt-1 text-sm text-red-700">
      {message}
    </p>
  )
}

/** A labelled text input wired to react-hook-form. The error is linked with `aria-describedby`. */
export function EmailField({ registration, error }: { registration: UseFormRegisterReturn; error: string | undefined }) {
  const id = useId()
  const errorId = `${id}-error`
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">
        Email
      </label>
      <input
        id={id}
        type="email"
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={INPUT}
        {...registration}
      />
      <FieldError id={errorId} message={error} />
    </div>
  )
}

/**
 * A password input with a show/hide button. The button keeps one label and reports its state with
 * `aria-pressed`. `autoComplete` is `current-password` to sign in and `new-password` to sign up, so
 * a password manager fills or offers to save the right thing.
 */
export function PasswordField({
  registration,
  error,
  autoComplete,
  hint,
}: {
  registration: UseFormRegisterReturn
  error: string | undefined
  autoComplete: 'current-password' | 'new-password'
  hint?: string
}) {
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const [visible, setVisible] = useState(false)
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ')
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium">
        Password
      </label>
      {hint ? (
        <p id={hintId} className="text-sm text-slate-600">
          {hint}
        </p>
      ) : null}
      <div className="flex gap-2">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          className={INPUT}
          {...registration}
        />
        <button
          type="button"
          aria-pressed={visible}
          aria-controls={id}
          onClick={() => setVisible((current) => !current)}
          className="mt-1 shrink-0 rounded border border-slate-300 px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700"
        >
          Show password
        </button>
      </div>
      <FieldError id={errorId} message={error} />
    </div>
  )
}

/** A form-level failure. `role="alert"` makes a screen reader announce it when it appears. */
export function FormAlert({ text, reference }: ErrorText) {
  return (
    <div role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-red-900">
      <p>{text}</p>
      {reference ? <p className="mt-1 text-sm">Reference: {reference}</p> : null}
    </div>
  )
}

export function SubmitButton({ pending, label, pendingLabel }: { pending: boolean; label: string; pendingLabel: string }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:bg-slate-400"
    >
      {pending ? pendingLabel : label}
    </button>
  )
}

export function PageCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mx-auto max-w-md rounded border border-slate-200 bg-white p-6">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  )
}
