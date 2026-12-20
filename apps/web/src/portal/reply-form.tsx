import { zodResolver } from '@hookform/resolvers/zod'
import { type CreateTicketMessageRequest, createTicketMessageRequestSchema } from '@resolveai/validation'
import { useEffect, useRef } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { FormAlert } from '../auth/form-fields.tsx'
import { describePortalError } from './describe-portal-error.ts'
import { characterCount } from './character-count.ts'
import { PortalBodyField } from './portal-body-field.tsx'
import { usePortalReply } from './portal-tickets.ts'

/**
 * A customer's reply (TKT-2, L4, L6, L7). The reply is always public. On a resolved request it
 * reopens it, and the form says so. The draft is cleared only after a success; on any failure it
 * stays, and nothing is stored in the browser. The route has no idempotency key, so the button is
 * disabled while the request runs and a ref stops a second submit before the first has settled.
 */
export function ReplyForm({
  slug,
  ticketId,
  resolved,
  onPosted,
}: {
  slug: string
  ticketId: string
  resolved: boolean
  onPosted: (text: string) => void
}) {
  const send = usePortalReply(slug, ticketId)
  const inFlight = useRef(false)
  const focusWanted = useRef(false)
  const {
    register,
    handleSubmit,
    reset,
    setFocus,
    control,
    formState: { errors },
  } = useForm<CreateTicketMessageRequest>({
    resolver: zodResolver(createTicketMessageRequestSchema),
    defaultValues: { body: '' },
  })
  const body = useWatch({ control, name: 'body' })
  // After a successful post the box was cleared; focus goes back to it once the page has re-rendered.
  useEffect(() => {
    if (focusWanted.current) {
      focusWanted.current = false
      setFocus('body')
    }
  })

  async function onSubmit(values: CreateTicketMessageRequest) {
    if (inFlight.current) return
    inFlight.current = true
    try {
      await send.mutateAsync({ body: values.body })
      reset({ body: '' })
      focusWanted.current = true
      onPosted('Reply sent.')
    } catch {
      // The failure is shown from `send.error`; the draft stays.
    } finally {
      inFlight.current = false
    }
  }

  return (
    <section aria-labelledby="portal-reply-heading" className="rounded border border-slate-300 bg-white p-4">
      <h2 id="portal-reply-heading" className="text-lg font-semibold">
        Reply
      </h2>
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="mt-3 space-y-3">
        {send.error ? <FormAlert {...describePortalError(send.error, 'reply')} /> : null}
        <PortalBodyField
          label="Your reply"
          description={resolved ? 'Replying will reopen this request.' : 'Support can see this reply.'}
          registration={register('body')}
          length={characterCount(body)}
          error={errors.body?.message}
        />
        <button
          type="submit"
          disabled={send.isPending}
          className="rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:bg-slate-400"
        >
          {send.isPending ? 'Sending…' : 'Send reply'}
        </button>
      </form>
    </section>
  )
}
