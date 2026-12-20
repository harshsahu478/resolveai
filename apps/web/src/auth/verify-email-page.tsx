import { type VerifyEmailRequest, type VerifyEmailResponse, verifyEmailRequestSchema } from '@resolveai/validation'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useApi } from '../api/api-context.ts'
import { ApiError } from '../api/errors.ts'
import { describeAuthError } from './describe-error.ts'
import { FormAlert, PageCard, SubmitButton } from './form-fields.tsx'
import { useDocumentTitle } from './use-document-title.ts'

/**
 * The page the confirmation email links to (ARCHITECTURE §6.3, AUTH-1): `/auth/verify-email?token_hash=…&type=signup`.
 *
 * - Opening the page calls nothing. Mail scanners and link previews fetch URLs on their own, and the
 *   token works once, so only the user's click on the button redeems it.
 * - The token is read once into component state and the address bar is replaced with the bare path,
 *   so it is not left in the history, a screenshot or a Referer. (The page also has a no-referrer
 *   policy, see index.html.) A reload therefore loses it: open the email link again.
 * - Confirming creates no session. The user signs in next.
 */
export function VerifyEmailPage() {
  useDocumentTitle('Confirm your email')
  const api = useApi()
  const location = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [link] = useState<VerifyEmailRequest | null>(() => {
    const parsed = verifyEmailRequestSchema.safeParse({ tokenHash: params.get('token_hash'), type: params.get('type') })
    return parsed.success ? parsed.data : null
  })
  const inFlight = useRef(false)

  useEffect(() => {
    if (location.search || location.hash) void navigate(location.pathname, { replace: true })
  }, [location.search, location.hash, location.pathname, navigate])

  const verify = useMutation({
    gcTime: 0,
    mutationFn: (body: VerifyEmailRequest) => api.post<VerifyEmailResponse>('/auth/verify-email', body),
  })

  async function confirm() {
    if (!link || inFlight.current) return
    inFlight.current = true
    try {
      await verify.mutateAsync(link)
    } catch {
      // Shown from `verify.error`.
    } finally {
      inFlight.current = false
    }
  }

  if (!link) {
    return (
      <PageCard title="This link doesn't work">
        <p>The confirmation link is incomplete or not valid. Open the link from your email again, or start from sign up.</p>
        <Link to="/sign-up" className="text-blue-700 underline">
          Create an account
        </Link>
      </PageCard>
    )
  }

  if (verify.isSuccess) {
    return (
      <PageCard title="Email confirmed">
        <p>Your email address is confirmed. You can sign in now.</p>
        <Link to="/sign-in" className="text-blue-700 underline">
          Go to sign in
        </Link>
      </PageCard>
    )
  }

  // A 422 means the link was already used or has expired. The text stays neutral on purpose: there is
  // no resend yet, and the page cannot know which of the two happened.
  if (verify.error instanceof ApiError && verify.error.kind === 'validation') {
    return (
      <PageCard title="This link can't be used">
        <p>This confirmation link has expired or was already used. Links work once and last 24 hours.</p>
        <p>
          If you already confirmed your email,{' '}
          <Link to="/sign-in" className="text-blue-700 underline">
            sign in
          </Link>
          . Otherwise,{' '}
          <Link to="/sign-up" className="text-blue-700 underline">
            start again from sign up
          </Link>
          .
        </p>
      </PageCard>
    )
  }

  return (
    <PageCard title="Confirm your email">
      <p>Press the button to finish confirming your email address.</p>
      {verify.error ? <FormAlert {...describeAuthError(verify.error, 'verify')} /> : null}
      <form
        method="post"
        onSubmit={(event) => {
          event.preventDefault()
          void confirm()
        }}
      >
        <SubmitButton pending={verify.isPending} label="Confirm my email" pendingLabel="Confirming…" />
      </form>
    </PageCard>
  )
}
