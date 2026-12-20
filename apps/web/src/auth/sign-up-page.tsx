import { zodResolver } from '@hookform/resolvers/zod'
import { type SignUpRequest, signUpRequestSchema } from '@resolveai/validation'
import { useRef } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { describeAuthError } from './describe-error.ts'
import { EmailField, FormAlert, PageCard, PasswordField, SubmitButton } from './form-fields.tsx'
import { useSignUp } from './session.ts'
import { useDocumentTitle } from './use-document-title.ts'

/**
 * Sign up (AUTH-1). The API answers 202 the same way whether or not the email is already
 * registered (AUTH-6), so the confirmation screen says what happens "if" the address can be
 * registered and never reveals which case it was. No session is created: the user confirms the
 * email first, then signs in.
 */
export function SignUpPage() {
  useDocumentTitle('Create an account')
  const signUp = useSignUp()
  const inFlight = useRef(false)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignUpRequest>({ resolver: zodResolver(signUpRequestSchema), defaultValues: { email: '', password: '' } })

  async function onSubmit(values: SignUpRequest) {
    if (inFlight.current) return
    inFlight.current = true
    try {
      await signUp.mutateAsync(values)
    } catch {
      // The failure is shown from `signUp.error`.
    } finally {
      inFlight.current = false
    }
  }

  if (signUp.isSuccess) {
    return (
      <PageCard title="Check your email">
        <p>
          If <strong>{signUp.variables.email}</strong> can be registered, a confirmation link is on its way. Open it to finish
          creating your account, then sign in.
        </p>
        <p className="text-sm text-slate-600">The link works once and expires after 24 hours.</p>
        <Link to="/sign-in" className="text-blue-700 underline">
          Go to sign in
        </Link>
      </PageCard>
    )
  }

  return (
    <PageCard title="Create an account">
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
        {signUp.error ? <FormAlert {...describeAuthError(signUp.error, 'sign-up')} /> : null}
        <EmailField registration={register('email')} error={errors.email?.message} />
        <PasswordField
          registration={register('password')}
          error={errors.password?.message}
          autoComplete="new-password"
          hint="At least 8 characters."
        />
        <SubmitButton pending={isSubmitting} label="Create account" pendingLabel="Creating account…" />
      </form>
      <p className="text-sm">
        Already have an account?{' '}
        <Link to="/sign-in" className="text-blue-700 underline">
          Sign in
        </Link>
      </p>
    </PageCard>
  )
}
