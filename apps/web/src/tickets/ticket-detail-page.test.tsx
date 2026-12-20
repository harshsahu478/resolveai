import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const ID = '00000000-0000-4000-8000-000000000001'
const PATH = `/app/acme/tickets/${ID}`
const GET = `GET /app/acme/tickets/${ID}`
const post = (name: string) => `POST /app/acme/tickets/${ID}/${name}`

interface Facts {
  assignment?: 'unassigned' | 'you' | 'other'
  status?: string
  escalated?: boolean
  assignee?: string | null
}

const ticket = (o: Facts = {}) => {
  const assignment = o.assignment ?? 'unassigned'
  return {
    id: ID,
    reference: 'RAI-1',
    subject: 'Refund not received',
    category: 'Billing',
    status: o.status ?? 'open',
    escalated: o.escalated ?? false,
    assignment,
    requester: { email: 'ana@example.com' },
    assignee: assignment === 'unassigned' ? null : { email: o.assignee ?? (assignment === 'you' ? 'me@example.com' : 'sam@example.com') },
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T11:30:00.000Z',
    firstResponseAt: null,
    resolvedAt: null,
  }
}

const message = (n: number, o: { visibility?: 'public' | 'internal'; author?: 'customer' | 'staff'; isYou?: boolean; body?: string } = {}) => ({
  id: `m-${n}`,
  body: o.body ?? `Message ${n}`,
  visibility: o.visibility ?? 'public',
  author: o.author ?? 'customer',
  isYou: o.isYou ?? false,
  createdAt: `2026-12-01T10:0${n}:00.000Z`,
})

const THREAD = [message(1), message(2, { visibility: 'internal', author: 'staff', isYou: true, body: 'Check the ledger' })]

function setup(role: string, facts: Facts = {}, messages: unknown[] = THREAD) {
  return inOrganization(signedIn(createFakeApi(), 'user-1', 'csrf-7'), 'staff', 'acme', { role }).on(GET, () =>
    json(200, { ticket: ticket(facts), messages }),
  )
}
const answer = (facts: Facts) => () => json(200, { ticket: ticket(facts) })
const stored = (n: number, o: Parameters<typeof message>[1], facts: Facts) => () =>
  json(201, { message: message(n, { author: 'staff', isYou: true, ...o }), ticket: ticket(facts) })
const refusal = (status: number, text = 'x') => () => json(status, { statusCode: status, message: text })

const heading = () => screen.findByRole('heading', { level: 1, name: /RAI-1/ })

describe('the ticket page: what it shows', () => {
  it('shows the header, the facts and the thread oldest first', async () => {
    renderApp(PATH, setup('manager', { assignment: 'other', status: 'in_progress', escalated: true }))
    const h1 = await heading()
    expect(h1).toHaveTextContent('Refund not received')
    expect(screen.getByText('In progress')).toBeInTheDocument()
    expect(screen.getByText('Escalated')).toBeInTheDocument()
    const facts = screen.getByText('Assigned to').closest('dl')!
    expect(facts).toHaveTextContent('Assigned tosam@example.com')
    expect(facts).toHaveTextContent('Requesterana@example.com')
    expect(facts).toHaveTextContent('CategoryBilling')
    const items = screen.getAllByRole('article').filter((a) => a.closest('ol'))
    expect(items.map((a) => a.textContent)).toEqual([
      expect.stringContaining('Message 1'),
      expect.stringContaining('Check the ledger'),
    ])
  })

  it('tells a public reply from an internal note in words, not only colour', async () => {
    renderApp(PATH, setup('agent'))
    await heading()
    const [publicReply, note] = screen.getAllByRole('article').filter((a) => a.closest('ol'))
    expect(publicReply).toHaveAccessibleName(/Public reply · visible to the customer — from Customer/)
    expect(note).toHaveAccessibleName(/Internal note · staff only — from You/)
    expect(publicReply!.className).toContain('border-solid')
    expect(note!.className).toContain('border-dashed')
  })

  it('shows a body containing markup as plain text', async () => {
    const body = '<script>window.hacked = true</script><b>bold</b> <img src=x onerror="window.hacked = true">'
    renderApp(PATH, setup('agent', {}, [message(1, { body })]))
    const article = (await screen.findAllByRole('article')).find((a) => a.closest('ol'))!
    expect(within(article).getByText(body)).toBeInTheDocument()
    expect(article.querySelector('script, b, img')).toBeNull()
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined()
  })

  it('keeps line breaks in a body', async () => {
    renderApp(PATH, setup('agent', {}, [message(1, { body: 'line one\nline two' })]))
    const text = await screen.findByText(/line one/)
    expect(text.className).toContain('whitespace-pre-wrap')
    expect(text.textContent).toBe('line one\nline two')
  })

  it('says so when there are no messages', async () => {
    renderApp(PATH, setup('agent', {}, []))
    expect(await screen.findByText('No messages yet.')).toBeInTheDocument()
  })
})

describe('the ticket page: states', () => {
  it('shows a neutral page for a ticket that is not there, whoever it belongs to', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme').on(GET, refusal(404))
    renderApp(PATH, fake)
    expect(await screen.findByRole('heading', { name: 'Ticket not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the queue' })).toHaveAttribute('href', '/app/acme')
  })

  it('shows a retry on an outage and recovers', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme').on(GET, refusal(503), () => json(200, { ticket: ticket(), messages: [] }))
    const { user } = renderApp(PATH, fake)
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await heading()
  })

  it('refreshes the thread on request and says so', async () => {
    const fake = setup('agent').on(GET, () => json(200, { ticket: ticket(), messages: [message(1)] }), () =>
      json(200, { ticket: ticket(), messages: [message(1), message(3, { body: 'A new customer reply' })] }),
    )
    const { user } = renderApp(PATH, fake)
    await heading()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('A new customer reply')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Conversation refreshed.')
    expect(fake.callsTo(GET)).toHaveLength(2)
  })

  it('goes back to the queue with its filters, and ignores a link state it does not trust', async () => {
    const { router } = renderApp({ pathname: PATH, search: '' }, setup('agent'))
    await heading()
    expect(screen.getByRole('link', { name: 'Back to the queue' })).toHaveAttribute('href', '/app/acme')
    await router.navigate(PATH, { state: { queueSearch: '?queue=all&q=x' } })
    await waitFor(() => expect(screen.getByRole('link', { name: 'Back to the queue' })).toHaveAttribute('href', '/app/acme?queue=all&q=x'))
    await router.navigate(PATH, { state: { queueSearch: '//evil.example' } })
    await waitFor(() => expect(screen.getByRole('link', { name: 'Back to the queue' })).toHaveAttribute('href', '/app/acme'))
  })

  it('sends only reads while it is just being looked at', async () => {
    const fake = setup('manager')
    renderApp(PATH, fake)
    await heading()
    expect(fake.calls.every((call) => call.key.startsWith('GET '))).toBe(true)
    expect(fake.calls.some((call) => call.key.includes('assignees'))).toBe(false)
  })
})

describe('the ticket page: what is offered', () => {
  it('offers an Agent on an unassigned ticket Claim and notes, but no Assign and no reply form', async () => {
    renderApp(PATH, setup('agent'))
    await heading()
    expect(screen.getByRole('button', { name: 'Claim' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Assign/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Resolve|Unassign/ })).not.toBeInTheDocument()
    expect(screen.getByText('Claim this ticket to reply to the customer.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Send reply/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add internal note (staff only)' })).toBeInTheDocument()
  })

  it('tells an Agent that another member holds the ticket, and still allows a note', async () => {
    renderApp(PATH, setup('agent', { assignment: 'other', status: 'in_progress' }))
    await heading()
    expect(screen.getByText(/assigned to sam@example.com\. Only the assignee, a Manager or an Admin can reply/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Actions' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add internal note (staff only)' })).toBeInTheDocument()
  })

  it('offers the assigned Agent Unassign, Resolve and the reply form', async () => {
    renderApp(PATH, setup('agent', { assignment: 'you', status: 'in_progress' }))
    await heading()
    expect(screen.getByRole('button', { name: 'Unassign' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send reply (customer can see this)' })).toBeInTheDocument()
  })

  it('tells the assigned Agent that an escalated ticket is for a Manager or Admin to resolve (INV-5)', async () => {
    renderApp(PATH, setup('agent', { assignment: 'you', status: 'in_progress', escalated: true }))
    await heading()
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument()
    expect(screen.getByText('Only a Manager or Admin can resolve an escalated ticket.')).toBeInTheDocument()
  })

  it.each(['manager', 'admin'])('offers a %s Assign, Unassign and Resolve on another member\'s escalated ticket', async (role) => {
    renderApp(PATH, setup(role, { assignment: 'other', status: 'in_progress', escalated: true }))
    await heading()
    for (const name of ['Assign…', 'Unassign', 'Resolve']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send reply (customer can see this)' })).toBeInTheDocument()
  })

  it('offers no Resolve on a resolved ticket', async () => {
    renderApp(PATH, setup('manager', { assignment: 'other', status: 'resolved' }))
    await heading()
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Keep the ticket In progress/)).not.toBeInTheDocument()
  })
})

describe('the ticket page: commands', () => {
  it('claims with the CSRF token, shows the new state, says so, and puts focus on the heading', async () => {
    const fake = setup('agent').on(post('claim'), answer({ assignment: 'you', status: 'in_progress' }))
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Claim' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('You claimed this ticket.'))
    const call = fake.callsTo(post('claim'))[0]!
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-7')
    expect(call.body).toBeUndefined()
    expect(screen.getByText('In progress')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Claim' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
    expect(document.activeElement).not.toBe(document.body)
    expect(fake.callsTo(GET)).toHaveLength(1)
  })

  it('unassigns and resolves', async () => {
    const fake = setup('manager', { assignment: 'other', status: 'in_progress' })
      .on(post('unassign'), answer({ assignment: 'unassigned', status: 'open' }))
      .on(post('resolve'), answer({ assignment: 'other', status: 'resolved' }))
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Resolve' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Ticket resolved.'))
    expect(screen.getByText('Resolved')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Unassign' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Ticket unassigned.'))
    expect(fake.callsTo(post('unassign'))).toHaveLength(1)
  })

  it('loads the assignee list only when the picker opens, and assigns the chosen person', async () => {
    const fake = setup('manager', { assignment: 'unassigned' })
      .on('GET /app/acme/assignees', () =>
        json(200, {
          items: [
            { id: 'm-1', role: 'agent', email: 'sam@example.com', isYou: false },
            { id: 'm-2', role: 'admin', email: null, isYou: true },
          ],
        }),
      )
      .on(post('assign'), answer({ assignment: 'other', status: 'in_progress', assignee: 'sam@example.com' }))
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Assign…' }))
    const select = await screen.findByLabelText('Assign to')
    expect(fake.callsTo('GET /app/acme/assignees')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Assign' })).toBeDisabled()
    expect(within(select).getByRole('option', { name: 'Unknown email (admin) — you' })).toBeInTheDocument()
    await user.selectOptions(select, 'sam@example.com (agent)')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Assigned to sam@example.com.'))
    const call = fake.callsTo(post('assign'))[0]!
    expect(call.body).toEqual({ assigneeId: 'm-1' })
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-7')
    expect(screen.queryByLabelText('Assign to')).not.toBeInTheDocument()
  })

  it('shows the API\'s message when the assignee is refused (422) and reloads the people', async () => {
    const fake = setup('manager')
      .on('GET /app/acme/assignees', () => json(200, { items: [{ id: 'm-1', role: 'agent', email: 'sam@example.com', isYou: false }] }))
      .on(post('assign'), () => json(422, { statusCode: 422, message: 'That member cannot be assigned' }))
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Assign…' }))
    await user.selectOptions(await screen.findByLabelText('Assign to'), 'sam@example.com (agent)')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That member cannot be assigned')
    await waitFor(() => expect(fake.callsTo('GET /app/acme/assignees').length).toBeGreaterThan(1))
    expect(screen.getByLabelText('Assign to')).toBeInTheDocument()
  })

  it.each([
    ['403, a lost claim', refusal(403, 'This ticket is already assigned'), 'Someone else already holds this ticket.', true],
    ['404', refusal(404), 'This ticket is no longer available.', true],
    ['409', refusal(409), 'The ticket changed while you were working.', true],
    ['503', refusal(503), 'temporarily unavailable', false],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch')), 'Could not reach the server', false],
  ])('on %s says so, moves focus to the message and keeps the page usable', async (_name, failure, text, refetches) => {
    const fake = setup('agent').on(post('claim'), failure)
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Claim' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(text)
    await waitFor(() => expect(alert.parentElement).toHaveFocus())
    if (refetches) await waitFor(() => expect(fake.callsTo(GET).length).toBeGreaterThan(1))
    else expect(fake.callsTo(GET)).toHaveLength(1)
  })

  it('shows the API\'s message for an impossible transition (422)', async () => {
    const fake = setup('manager', { assignment: 'other', status: 'in_progress' }).on(
      post('resolve'),
      () => json(422, { statusCode: 422, message: 'That change is not possible for this ticket' }),
    )
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Resolve' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That change is not possible for this ticket')
  })

  it('sends one request on a double click and disables every write while it runs', async () => {
    let release = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(answer({ assignment: 'you', status: 'in_progress' })())
    })
    const fake = setup('agent').on(post('claim'), () => pending)
    const { user } = renderApp(PATH, fake)
    await user.dblClick(await screen.findByRole('button', { name: 'Claim' }))
    expect(screen.getByRole('button', { name: 'Claim' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add internal note (staff only)' })).toBeDisabled()
    expect(fake.callsTo(post('claim'))).toHaveLength(1)
    release()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
    expect(screen.getByRole('button', { name: 'Add internal note (staff only)' })).toBeEnabled()
  })

  it('patches the ticket\'s row in every cached queue list and marks the lists stale, without refetching them', async () => {
    const row = { ...ticket({ assignment: 'unassigned' }) }
    const fake = setup('agent').on(post('claim'), answer({ assignment: 'you', status: 'in_progress' }))
    const { user, queryClient } = renderApp(PATH, fake)
    const listKey = ['org', 'acme', 'tickets', 'list', { queue: 'unassigned', status: null, q: '' }]
    queryClient.setQueryData(listKey, { pages: [{ items: [row], nextCursor: null }], pageParams: [undefined] })
    await user.click(await screen.findByRole('button', { name: 'Claim' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('You claimed this ticket.'))
    const cached = queryClient.getQueryData<{ pages: Array<{ items: Array<{ assignment: string; status: string }> }> }>(listKey)!
    expect(cached.pages[0]!.items[0]).toMatchObject({ assignment: 'you', status: 'in_progress' })
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true)
    expect(fake.calls.some((call) => call.key === 'GET /app/acme/tickets')).toBe(false)
  })
})

describe('the ticket page: the reply composer', () => {
  const writable = (facts: Facts = { assignment: 'you', status: 'in_progress' }) => setup('agent', facts)

  it('labels the field, says who sees it, and counts characters', async () => {
    const { user } = renderApp(PATH, writable())
    const field = await screen.findByLabelText('Your reply')
    expect(field).toHaveAccessibleDescription(/The customer can see this reply\. 0 of 20,000 characters\./)
    await user.type(field, 'héllo 👍')
    expect(field).toHaveAccessibleDescription(/7 of 20,000 characters/)
  })

  it('sends only the body by default, appends the message, clears the draft and puts focus back in the field', async () => {
    const fake = writable().on(
      post('replies'),
      stored(3, { body: 'We refunded you.' }, { assignment: 'you', status: 'pending_customer' }),
    )
    const { user } = renderApp(PATH, fake)
    const field = await screen.findByLabelText('Your reply')
    await user.type(field, 'We refunded you.')
    await user.click(screen.getByRole('button', { name: 'Send reply (customer can see this)' }))
    expect(await screen.findByText('We refunded you.', { selector: 'p' })).toBeInTheDocument()
    const call = fake.callsTo(post('replies'))[0]!
    expect(call.body).toEqual({ body: 'We refunded you.' })
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-7')
    expect(screen.getByRole('status')).toHaveTextContent('Reply sent.')
    expect(screen.getByText('Waiting for customer')).toBeInTheDocument()
    expect(field).toHaveValue('')
    await waitFor(() => expect(field).toHaveFocus())
    expect(screen.queryByLabelText(/Keep the ticket In progress/)).not.toBeInTheDocument()
    expect(fake.callsTo(GET)).toHaveLength(1)
  })

  it('explains the status change and sends keepInProgress only when it is ticked', async () => {
    const fake = writable().on(post('replies'), stored(3, {}, { assignment: 'you', status: 'in_progress' }))
    const { user } = renderApp(PATH, fake)
    const box = await screen.findByLabelText('Keep the ticket In progress after sending')
    expect(box).toHaveAccessibleDescription(/moves the ticket to Waiting for customer unless you tick this\.$/)
    await user.type(screen.getByLabelText('Your reply'), 'Still looking.')
    await user.click(box)
    await user.click(screen.getByRole('button', { name: 'Send reply (customer can see this)' }))
    await waitFor(() => expect(fake.callsTo(post('replies'))).toHaveLength(1))
    expect(fake.callsTo(post('replies'))[0]!.body).toEqual({ body: 'Still looking.', keepInProgress: true })
  })

  it('says a Manager\'s reply on an unassigned ticket also assigns it', async () => {
    renderApp(PATH, setup('manager', { assignment: 'unassigned', status: 'open' }))
    const box = await screen.findByLabelText('Keep the ticket In progress after sending')
    expect(box).toHaveAccessibleDescription(/It will also be assigned to you\./)
  })

  it('rejects an empty or too long reply before sending, with the shared schema\'s messages', async () => {
    const fake = writable()
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Send reply (customer can see this)' }))
    expect(await screen.findByText('Required')).toBeInTheDocument()
    const field = screen.getByLabelText('Your reply')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(field, { target: { value: 'a'.repeat(20_001) } })
    await user.click(screen.getByRole('button', { name: 'Send reply (customer can see this)' }))
    expect(await screen.findByText('Must be at most 20000 characters')).toBeInTheDocument()
    expect(fake.callsTo(post('replies'))).toHaveLength(0)
  })

  it.each([
    ['403', refusal(403), 'You cannot send the reply'],
    ['409', refusal(409), 'The ticket changed while you were working.'],
    ['422', () => json(422, { statusCode: 422, message: ['Must not contain control characters'] }), 'Must not contain control characters'],
    ['503', refusal(503), 'temporarily unavailable'],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch')), 'Could not reach the server'],
  ])('keeps the draft when the API answers %s, and allows another try', async (_name, failure, text) => {
    const fake = writable().on(post('replies'), failure)
    const { user } = renderApp(PATH, fake)
    const field = await screen.findByLabelText('Your reply')
    await user.type(field, 'My careful draft')
    await user.click(screen.getByRole('button', { name: 'Send reply (customer can see this)' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(text)
    expect(field).toHaveValue('My careful draft')
    expect(screen.getByRole('button', { name: 'Send reply (customer can see this)' })).toBeEnabled()
  })

  it('sends one request on a double submit', async () => {
    let release = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(stored(3, {}, { assignment: 'you', status: 'pending_customer' })())
    })
    const fake = writable().on(post('replies'), () => pending)
    const { user } = renderApp(PATH, fake)
    await user.type(await screen.findByLabelText('Your reply'), 'Hello')
    await user.dblClick(screen.getByRole('button', { name: 'Send reply (customer can see this)' }))
    expect(fake.callsTo(post('replies'))).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Working…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add internal note (staff only)' })).toBeDisabled()
    release()
    await waitFor(() => expect(screen.getByLabelText('Your reply')).toHaveValue(''))
  })
})

describe('the ticket page: the note composer', () => {
  it('sends only the body to the notes route, shows the note as internal, and puts focus back in the field', async () => {
    const fake = setup('agent', { assignment: 'other', status: 'in_progress' }, []).on(
      post('notes'),
      stored(3, { visibility: 'internal', body: 'Customer is a partner' }, { assignment: 'other', status: 'in_progress' }),
    )
    const { user } = renderApp(PATH, fake)
    const field = await screen.findByLabelText('Your note')
    expect(field).toHaveAccessibleDescription(/Only staff can see this note\. The customer never sees it\./)
    await user.type(field, 'Customer is a partner')
    await user.click(screen.getByRole('button', { name: 'Add internal note (staff only)' }))
    const note = (await screen.findByText('Customer is a partner', { selector: 'p' })).closest('article')!
    expect(note).toHaveAccessibleName(/Internal note · staff only — from You/)
    const call = fake.callsTo(post('notes'))[0]!
    expect(call.body).toEqual({ body: 'Customer is a partner' })
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-7')
    expect(screen.getByRole('status')).toHaveTextContent('Internal note added.')
    expect(field).toHaveValue('')
    await waitFor(() => expect(field).toHaveFocus())
    expect(fake.callsTo(post('replies'))).toHaveLength(0)
  })

  it('keeps the draft when the note fails', async () => {
    const fake = setup('agent').on(post('notes'), refusal(503))
    const { user } = renderApp(PATH, fake)
    const field = await screen.findByLabelText('Your note')
    await user.type(field, 'Do not lose this')
    await user.click(screen.getByRole('button', { name: 'Add internal note (staff only)' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable')
    expect(field).toHaveValue('Do not lose this')
  })

  it('rejects an empty note before sending', async () => {
    const fake = setup('agent')
    const { user } = renderApp(PATH, fake)
    await user.click(await screen.findByRole('button', { name: 'Add internal note (staff only)' }))
    expect(await screen.findByText('Required')).toBeInTheDocument()
    expect(fake.callsTo(post('notes'))).toHaveLength(0)
  })
})

describe('the ticket page: nothing is stored in the browser', () => {
  it('leaves local and session storage empty after a full reply flow', async () => {
    const fake = setup('agent', { assignment: 'you', status: 'in_progress' }).on(
      post('replies'),
      stored(3, {}, { assignment: 'you', status: 'pending_customer' }),
    )
    const { user } = renderApp(PATH, fake)
    await user.type(await screen.findByLabelText('Your reply'), 'Draft text')
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0)
    await user.click(screen.getByRole('button', { name: 'Send reply (customer can see this)' }))
    await waitFor(() => expect(screen.getByLabelText('Your reply')).toHaveValue(''))
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0)
  })
})
