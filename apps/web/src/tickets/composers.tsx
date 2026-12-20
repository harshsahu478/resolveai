import { zodResolver } from '@hookform/resolvers/zod'
import {
  type StaffNoteRequest,
  type StaffReplyRequest,
  staffNoteRequestSchema,
  staffReplyRequestSchema,
  TICKET_BODY_MAX_LENGTH,
} from '@resolveai/validation'
import { useEffect, useId, useRef } from 'react'
import { type UseFormRegisterReturn, useForm, useWatch } from 'react-hook-form'
import { FormAlert } from '../auth/form-fields.tsx'
import type { OfferedActions } from './actions.ts'
import { describeDetailError } from './describe-error.ts'
import { useAddNote, useSendReply } from './ticket-detail.ts'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-700'

function BodyInput({
  label,
  description,
  registration,
  length,
  error,
  onField,
}: {
  label: string
  description: string
  registration: UseFormRegisterReturn
  length: number
  error: string | undefined
  /** Hands the textarea to the composer, which puts focus back in it after a successful post. */
  onField: (element: HTMLTextAreaElement | null) => void
}) {
  const id = useId()
  const { ref, ...field } = registration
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
        rows={5}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${descId} ${errorId}` : descId}
        className={`mt-1 block w-full rounded border border-slate-300 bg-white px-3 py-2 aria-[invalid=true]:border-red-700 ${FOCUS}`}
        {...field}
        ref={(element) => {
          ref(element)
          onField(element)
        }}
      />
      {error ? (
        <p id={errorId} className="mt-1 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/** The submit button. It is disabled while ANY write on the page runs, but only says "Working…" for its own. */
function PostButton({ busy, sending, label }: { busy: boolean; sending: boolean; label: string }) {
  return (
    <button
      type="submit"
      disabled={busy}
      className="rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:bg-slate-400"
    >
      {sending ? 'Working…' : label}
    </button>
  )
}

/** After a successful post the field is cleared and focus returns to it, once the page has re-rendered. */
function useFocusAfterPost() {
  const field = useRef<HTMLTextAreaElement | null>(null)
  const wanted = useRef(false)
  useEffect(() => {
    if (wanted.current && field.current) {
      field.current.focus()
      wanted.current = false
    }
  })
  return { onField: (element: HTMLTextAreaElement | null) => void (field.current = element), focusSoon: () => void (wanted.current = true) }
}

const count = (text: string | undefined): number => Array.from(text ?? '').length

interface ComposerProps {
  slug: string
  ticketId: string
  /** True while any write on the page is in flight. */
  busy: boolean
  /** Said in the page's status region after a successful post. */
  onPosted: (text: string) => void
}

/**
 * A public reply (TKT-2, L3). Separate from the internal note on purpose: two forms with different
 * words and styling, so a staff member does not post publicly by mistake. A draft is cleared only
 * after a success; on any failure it stays, and nothing is stored in the browser.
 */
export function ReplyComposer({
  slug,
  ticketId,
  busy,
  onPosted,
  offered,
  assignedToYou,
}: ComposerProps & { offered: OfferedActions; assignedToYou: boolean }) {
  const send = useSendReply(slug, ticketId)
  const inFlight = useRef(false)
  const { onField, focusSoon } = useFocusAfterPost()
  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors },
  } = useForm<StaffReplyRequest>({
    resolver: zodResolver(staffReplyRequestSchema),
    defaultValues: { body: '', keepInProgress: false },
  })
  const body = useWatch({ control, name: 'body' })

  async function onSubmit(values: StaffReplyRequest) {
    if (inFlight.current) return
    inFlight.current = true
    try {
      await send.mutateAsync(values.keepInProgress ? { body: values.body, keepInProgress: true } : { body: values.body })
      reset({ body: '', keepInProgress: false })
      focusSoon()
      onPosted('Reply sent.')
    } catch {
      // The failure is shown from `send.error`; the draft stays.
    } finally {
      inFlight.current = false
    }
  }

  return (
    <section aria-labelledby="reply-heading" className="rounded border border-slate-300 bg-white p-4">
      <h2 id="reply-heading" className="text-lg font-semibold">
        Reply to the customer
      </h2>
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="mt-3 space-y-3">
        {send.error ? <FormAlert {...describeDetailError(send.error, 'reply')} /> : null}
        <BodyInput
          label="Your reply"
          description="The customer can see this reply."
          registration={register('body')}
          length={count(body)}
          error={errors.body?.message}
          onField={onField}
        />
        {offered.replyMovesToPending ? (
          <div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" aria-describedby="keep-hint" {...register('keepInProgress')} className={FOCUS} />
              Keep the ticket In progress after sending
            </label>
            <p id="keep-hint" className="ml-6 text-sm text-slate-600">
              Sending this reply moves the ticket to Waiting for customer unless you tick this.
              {assignedToYou ? '' : ' It will also be assigned to you.'}
            </p>
          </div>
        ) : null}
        <PostButton busy={busy} sending={send.isPending} label="Send reply (customer can see this)" />
      </form>
    </section>
  )
}

/** An internal note (TKT-2): staff only, never shown to the customer, any ticket, any staff role. */
export function NoteComposer({ slug, ticketId, busy, onPosted }: ComposerProps) {
  const add = useAddNote(slug, ticketId)
  const inFlight = useRef(false)
  const { onField, focusSoon } = useFocusAfterPost()
  const {
    register,
    handleSubmit,
    reset,
    control,
    formState: { errors },
  } = useForm<StaffNoteRequest>({ resolver: zodResolver(staffNoteRequestSchema), defaultValues: { body: '' } })
  const body = useWatch({ control, name: 'body' })

  async function onSubmit(values: StaffNoteRequest) {
    if (inFlight.current) return
    inFlight.current = true
    try {
      await add.mutateAsync({ body: values.body })
      reset({ body: '' })
      focusSoon()
      onPosted('Internal note added.')
    } catch {
      // The failure is shown from `add.error`; the draft stays.
    } finally {
      inFlight.current = false
    }
  }

  return (
    <section aria-labelledby="note-heading" className="rounded border-2 border-dashed border-amber-500 bg-amber-50 p-4">
      <h2 id="note-heading" className="text-lg font-semibold">
        Internal note
      </h2>
      <form method="post" noValidate onSubmit={(event) => void handleSubmit(onSubmit)(event)} className="mt-3 space-y-3">
        {add.error ? <FormAlert {...describeDetailError(add.error, 'note')} /> : null}
        <BodyInput
          label="Your note"
          description="Only staff can see this note. The customer never sees it."
          registration={register('body')}
          length={count(body)}
          error={errors.body?.message}
          onField={onField}
        />
        <PostButton busy={busy} sending={add.isPending} label="Add internal note (staff only)" />
      </form>
    </section>
  )
}
