import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const ID = '00000000-0000-4000-8000-000000000001'
const PATH = `/portal/acme/tickets/${ID}`
const GET = `GET /portal/acme/tickets/${ID}`
const REPLY = `POST /portal/acme/tickets/${ID}/messages`

const ticket = (status = 'open') => ({
  id: ID,
  reference: 'RAI-1',
  subject: 'Refund not received',
  category: 'Billing',
  status,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T11:30:00.000Z',
})
const message = (n: number, author: 'you' | 'support', body = `Message ${n}`) => ({
  id: `m-${n}`,
  body,
  author,
  createdAt: `2026-12-01T10:0${n}:00.000Z`,
})

function setup(status = 'open', messages: unknown[] = [message(1, 'you'), message(2, 'support')]) {
  return inOrganization(signedIn(createFakeApi(), 'user-1', 'csrf-3'), 'customer', 'acme').on(GET, () =>
    json(200, { ticket: ticket(status), messages }),
  )
}
const thread = () => screen.getAllByRole('article').filter((article) => article.closest('ol'))
const heading = () => screen.findByRole('heading', { level: 1, name: /RAI-1/ })

describe('the portal request page: what it shows', () => {
  it('shows the facts in customer wording and the thread oldest first, You and Support', async () => {
    renderApp(PATH, setup('pending_customer'))
    expect(await heading()).toHaveTextContent('Refund not received')
    expect(screen.getByText('Waiting for your reply')).toBeInTheDocument()
    expect(screen.getByText(/Billing/)).toBeInTheDocument()
    const items = thread()
    expect(items[0]).toHaveAccessibleName(/^You/)
    expect(items[1]).toHaveAccessibleName(/^Support/)
    expect(items.map((item) => item.textContent)).toEqual([expect.stringContaining('Message 1'), expect.stringContaining('Message 2')])
    expect(document.body).not.toHaveTextContent(/Internal note|staff only|Escalated|Assigned/)
  })

  it('renders only body, author and time of a message, even if a response carries extra keys', async () => {
    const extra = {
      ...message(1, 'support', 'Visible text'),
      visibility: 'internal',
      isYou: true,
      internalNote: 'LEAKED-NOTE',
      authorEmail: 'agent@example.com',
      authorId: 'membership-77',
    }
    const fake = inOrganization(signedIn(createFakeApi()), 'customer', 'acme').on(GET, () =>
      json(200, { ticket: { ...ticket(), escalated: true, assignee: { email: 'agent@example.com' }, requester: { email: 'me@example.com' } }, messages: [extra] }),
    )
    renderApp(PATH, fake)
    await heading()
    const [only] = thread()
    expect(only).toHaveTextContent('Visible text')
    expect(only).toHaveAccessibleName(/^Support/)
    const page = document.body.textContent ?? ''
    for (const secret of ['LEAKED-NOTE', 'agent@example.com', 'me@example.com', 'membership-77', 'internal', 'Escalated']) {
      expect(page).not.toContain(secret)
    }
  })

  it('shows a body containing markup as plain text', async () => {
    const body = '<script>window.hacked = true</script><b>bold</b> <img src=x onerror="window.hacked = true">'
    renderApp(PATH, setup('open', [message(1, 'you', body)]))
    const [article] = await screen.findAllByRole('article').then((all) => all.filter((a) => a.closest('ol')))
    expect(within(article!).getByText(body)).toBeInTheDocument()
    expect(article!.querySelector('script, b, img')).toBeNull()
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined()
  })

  it('keeps line breaks in a body', async () => {
    renderApp(PATH, setup('open', [message(1, 'you', 'line one\nline two')]))
    const text = await screen.findByText(/line one/)
    expect(text.className).toContain('whitespace-pre-wrap')
    expect(text.textContent).toBe('line one\nline two')
  })

  it('shows the neutral "not found" page for a missing or foreign request (404)', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'customer', 'acme').on(GET, () => json(404, { statusCode: 404, message: 'Not Found' }))
    renderApp(PATH, fake)
    expect(await screen.findByRole('heading', { name: 'Request not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to your requests' })).toHaveAttribute('href', '/portal/acme')
  })

  it('offers a retry when the request cannot be loaded', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'customer', 'acme').on(
      GET,
      () => json(503, { statusCode: 503, message: 'down' }),
      () => json(200, { ticket: ticket(), messages: [] }),
    )
    const { user } = renderApp(PATH, fake)
    expect(await screen.findByRole('alert')).toHaveTextContent(/temporarily unavailable/)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await heading()).toBeInTheDocument()
  })

  it('refreshes the conversation on request', async () => {
    const fake = setup().on(GET, () => json(200, { ticket: ticket(), messages: [message(1, 'you')] }), () =>
      json(200, { ticket: ticket('in_progress'), messages: [message(1, 'you'), message(2, 'support', 'New answer')] }),
    )
    const { user } = renderApp(PATH, fake)
    await heading()
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('New answer')).toBeInTheDocument()
    expect(screen.getByText('Being worked on')).toBeInTheDocument()
    expect(screen.getByText('Conversation refreshed.')).toBeInTheDocument()
  })
})

describe('the portal request page: replying', () => {
  const stored = (status: string, body: string) => () =>
    json(201, { message: { id: 'm-new', body, author: 'you', createdAt: '2026-12-03T09:00:00.000Z' }, ticket: ticket(status) })

  it('sends the reply, appends it, clears and refocuses the box and updates the status from the answer', async () => {
    const fake = setup('resolved').on(REPLY, stored('open', 'Still broken'))
    const { user } = renderApp(PATH, fake)
    await heading()
    expect(screen.getByText(/Replying will reopen this request\./)).toBeInTheDocument()
    const box = screen.getByLabelText('Your reply')
    await user.type(box, 'Still broken')
    await user.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(thread()).toHaveLength(3))
    expect(thread()[2]).toHaveTextContent('Still broken')
    expect(thread()[2]).toHaveAccessibleName(/^You/)
    expect(screen.getByText('Received')).toBeInTheDocument()
    expect(screen.getByText('Reply sent.')).toBeInTheDocument()
    expect(box).toHaveValue('')
    await waitFor(() => expect(box).toHaveFocus())
    const call = fake.callsTo(REPLY)[0]!
    expect(call.body).toEqual({ body: 'Still broken' })
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-3')
  })

  it('shows the reopen hint only on a resolved request', async () => {
    renderApp(PATH, setup('in_progress'))
    await heading()
    expect(screen.queryByText(/Replying will reopen/)).toBeNull()
  })

  it('updates the same request in a cached list, so the list does not contradict the page', async () => {
    const row = { ...ticket('pending_customer') }
    const fake = setup('pending_customer')
      .on('GET /portal/acme/tickets', () => json(200, { items: [row], nextCursor: null }))
      .on(REPLY, stored('in_progress', 'Thanks'))
    const { user, router } = renderApp('/portal/acme', fake)
    await screen.findByText('Waiting for your reply')
    await router.navigate(PATH)
    await heading()
    await user.type(screen.getByLabelText('Your reply'), 'Thanks')
    await user.click(screen.getByRole('button', { name: 'Send reply' }))
    await screen.findByText('Reply sent.')
    await router.navigate('/portal/acme')
    await waitFor(() => expect(screen.getByText('Being worked on')).toBeInTheDocument())
  })

  it('shows an empty reply as a field error and sends nothing', async () => {
    const fake = setup()
    const { user } = renderApp(PATH, fake)
    await heading()
    await user.click(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByText('Required')).toBeInTheDocument()
    expect(fake.callsTo(REPLY)).toHaveLength(0)
  })

  it('keeps the draft and shows the error when the reply fails', async () => {
    const fake = setup().on(REPLY, () => json(503, { statusCode: 503, message: 'down' }))
    const { user } = renderApp(PATH, fake)
    await heading()
    await user.type(screen.getByLabelText('Your reply'), 'Please help')
    await user.click(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/temporarily unavailable/)
    expect(screen.getByLabelText('Your reply')).toHaveValue('Please help')
    expect(thread()).toHaveLength(2)
  })

  it('sends one reply on a double click', async () => {
    let release: (() => void) | undefined
    const fake = setup().on(REPLY, () => new Promise<Response>((resolve) => (release = () => resolve(stored('in_progress', 'Once')()))))
    const { user } = renderApp(PATH, fake)
    await heading()
    await user.type(screen.getByLabelText('Your reply'), 'Once')
    await user.dblClick(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled())
    release?.()
    await screen.findByText('Reply sent.')
    expect(fake.callsTo(REPLY)).toHaveLength(1)
    expect(thread()).toHaveLength(3)
  })

  it('refetches the request after a refusal (404 then the neutral page)', async () => {
    const fake = setup().on(REPLY, () => json(404, { statusCode: 404, message: 'Not Found' }))
    const { user } = renderApp(PATH, fake)
    await heading()
    await user.type(screen.getByLabelText('Your reply'), 'Hello')
    await user.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(fake.callsTo(GET).length).toBeGreaterThan(1))
  })
})
