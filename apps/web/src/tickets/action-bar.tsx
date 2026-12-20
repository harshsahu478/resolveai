import { useState } from 'react'
import { FormAlert } from '../auth/form-fields.tsx'
import { describeDetailError } from './describe-error.ts'
import type { OfferedActions } from './actions.ts'
import { type TicketCommand, useAssignees } from './ticket-detail.ts'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700'
const BUTTON = `rounded border border-slate-300 bg-white px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:text-slate-400 ${FOCUS}`

/**
 * Claim, assign, unassign and resolve. What is offered comes from `offeredActions` and is only a
 * convenience: the API decides, and its refusal is shown by the page. While any write is in flight
 * (`busy`) every button is disabled.
 */
export function ActionBar({
  slug,
  offered,
  busy,
  onCommand,
}: {
  slug: string
  offered: OfferedActions
  busy: boolean
  onCommand: (input: TicketCommand, success: string) => Promise<boolean>
}) {
  const [picking, setPicking] = useState(false)
  const [choice, setChoice] = useState('')
  const assignees = useAssignees(slug, picking)
  const nothing = !offered.claim && !offered.unassign && !offered.assign && !offered.resolve && !offered.resolveNeedsManager

  async function assign() {
    const person = assignees.data?.items.find((item) => item.id === choice)
    if (!person) return
    const done = await onCommand(
      { command: 'assign', assigneeId: person.id },
      `Assigned to ${person.isYou ? 'you' : (person.email ?? 'that member')}.`,
    )
    if (done) {
      setPicking(false)
      setChoice('')
    } else {
      void assignees.refetch() // a bad target is usually someone who was just deactivated: show the current list
    }
  }

  if (nothing) return null
  return (
    <section aria-label="Actions" className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {offered.claim ? (
          <button type="button" disabled={busy} onClick={() => void onCommand({ command: 'claim' }, 'You claimed this ticket.')} className={BUTTON}>
            Claim
          </button>
        ) : null}
        {offered.unassign ? (
          <button type="button" disabled={busy} onClick={() => void onCommand({ command: 'unassign' }, 'Ticket unassigned.')} className={BUTTON}>
            Unassign
          </button>
        ) : null}
        {offered.assign ? (
          <button type="button" aria-expanded={picking} disabled={busy} onClick={() => setPicking((open) => !open)} className={BUTTON}>
            Assign…
          </button>
        ) : null}
        {offered.resolve ? (
          <button type="button" disabled={busy} onClick={() => void onCommand({ command: 'resolve' }, 'Ticket resolved.')} className={BUTTON}>
            Resolve
          </button>
        ) : null}
      </div>
      {offered.resolveNeedsManager ? (
        <p className="text-sm text-slate-700">Only a Manager or Admin can resolve an escalated ticket.</p>
      ) : null}
      {offered.assign && picking ? (
        <div className="space-y-2 rounded border border-slate-200 bg-white p-3">
          {assignees.isPending ? <p className="text-slate-600">Loading people…</p> : null}
          {assignees.isError ? <FormAlert {...describeDetailError(assignees.error, 'assignees')} /> : null}
          {assignees.data ? (
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="assign-to" className="block text-sm font-medium">
                  Assign to
                </label>
                <select
                  id="assign-to"
                  value={choice}
                  onChange={(event) => setChoice(event.target.value)}
                  className={`mt-1 rounded border border-slate-300 bg-white px-3 py-2 ${FOCUS}`}
                >
                  <option value="">Choose a person</option>
                  {assignees.data.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.email ?? 'Unknown email'} ({item.role}){item.isYou ? ' — you' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <button type="button" disabled={busy || !choice} onClick={() => void assign()} className={BUTTON}>
                Assign
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
