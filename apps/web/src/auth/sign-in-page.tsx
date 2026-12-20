import { zodResolver } from '@hookform/resolvers/zod'
import { type SignInRequest, signInRequestSchema } from '@resolveai/validation'
import { useRef } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { ApiError } from '../api/errors.ts'
import { describeAuthError } from './describe-error.ts'
import { EmailField, FormAlert, PageCard, PasswordField, SubmitButton } from './form-fields.tsx'
import { useSignIn } from './session.ts'
import { useDocumentTitle } from './use-document-title.ts'

/**
 * Sign in (AUTH-1). On success the session query holds the signed-in user, and the route guard
 * around this page sends them on (to the page they wanted, or `/`). A wrong password and an
 * unverified account are the same 401 on purpose, so one message covers both.
 */
export function SignInPage() {
  useDocumentTitle('Sign in')
  const signIn = useSignIn()
  const inFlight = useRef(false)
  const {
    register,
    handleSubmit,
    resetField,
    formState: { errors, isSubmitting },
  } = useForm<SignInRequest>({ resolver: zodResolver(signInRequestSchema), defaultValues: { email: '', password: '' } })

  async function onSubmit(values: SignInRequest) {
    if (inFlight.current) return // a second click or Enter before the first request has settled
    inFlight.current = true
    try {
      await signIn.mutateAsync(values)
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'unauthenticated') resetField('password')
    } finally {
      inFlight.current = false
    }
  }

  return (
    <PageCard title="Sign in">
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="space-y-4">
        {signIn.error ? <FormAlert {...describeAuthError(signIn.error, 'sign-in')} /> : null}
        <EmailField registration={register('email')} error={errors.email?.message} />
        <PasswordField registration={register('password')} error={errors.password?.message} autoComplete="current-password" />
        <SubmitButton pending={isSubmitting} label="Sign in" pendingLabel="Signing in…" />
      </form>
      <p className="text-sm text-slate-600">Haven't confirmed your email yet? Open the link we emailed you, then sign in.</p>
      <p className="text-sm">
        New here?{' '}
        <Link to="/sign-up" className="text-blue-700 underline">
          Create an account
        </Link>
      </p>
    </PageCard>
  )
}
