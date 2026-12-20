import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const ID = '00000000-0000-4000-8000-000000000009'
const created = {
  id: ID,
  reference: 'RAI-9',
  subject: 'Refund not received',
  category: null,
  status: 'open',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
}
const CREATE = 'POST /portal/acme/tickets'

function setup() {
  return inOrganization(signedIn(createFakeApi(), 'user-1', 'csrf-9'), 'customer', 'acme')
    .on(CREATE, () => json(201, { ticket: created }))
    .on(`GET /portal/acme/tickets/${ID}`, () =>
      json(200, { ticket: created, messages: [{ id: 'm1', body: 'It never came', author: 'you', createdAt: created.createdAt }] }),
    )
}

async function fill(user: ReturnType<typeof renderApp>['user'], values: { subject?: string; body?: string; category?: string }) {
  await screen.findByRole('heading', { name: 'New request' })
  if (values.subject) await user.type(screen.getByLabelText('Subject'), values.subject)
  if (values.body) await user.type(screen.getByLabelText('Description'), values.body)
  if (values.category) await user.type(screen.getByLabelText('Category (optional)'), values.category)
}

describe('the new request form', () => {
  it('shows field errors and sends nothing when subject and description are empty', async () => {
    const fake = setup()
    const { user } = renderApp('/portal/acme/tickets/new', fake)
    await screen.findByRole('heading', { name: 'New request' })
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findAllByText('Required')).toHaveLength(2)
    expect(screen.getByLabelText('Subject')).toHaveAttribute('aria-invalid', 'true')
    expect(fake.callsTo(CREATE)).toHaveLength(0)
  })

  it('sends the request without a category as null, with Origin-safe CSRF headers, and opens the new request', async () => {
    const fake = setup()
    const { user, router } = renderApp('/portal/acme/tickets/new', fake)
    await fill(user, { subject: '  Refund not received ', body: 'It never came' })
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByRole('heading', { level: 1, name: /RAI-9/ })).toHaveFocus()
    expect(router.state.location.pathname).toBe(`/portal/acme/tickets/${ID}`)
    expect(screen.getByText('Your request was sent.')).toBeInTheDocument()
    expect(screen.getByText('Received')).toBeInTheDocument()
    const call = fake.callsTo(CREATE)[0]!
    expect(call.body).toEqual({ subject: 'Refund not received', body: 'It never came', category: null })
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-9')
  })

  it('sends the category when one is typed (free text)', async () => {
    const fake = setup()
    const { user } = renderApp('/portal/acme/tickets/new', fake)
    await fill(user, { subject: 'Hello', body: 'Body', category: 'Billing' })
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    await screen.findByRole('heading', { level: 1, name: /RAI-9/ })
    expect(fake.callsTo(CREATE)[0]!.body).toEqual({ subject: 'Hello', body: 'Body', category: 'Billing' })
  })

  it('keeps every field and shows the message when the API refuses (422)', async () => {
    const fake = setup().on(CREATE, () => json(422, { statusCode: 422, message: ['subject: too odd'] }))
    const { user, router } = renderApp('/portal/acme/tickets/new', fake)
    await fill(user, { subject: 'Hello', body: 'Body', category: 'Billing' })
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('too odd')
    expect(screen.getByLabelText('Subject')).toHaveValue('Hello')
    expect(screen.getByLabelText('Description')).toHaveValue('Body')
    expect(screen.getByLabelText('Category (optional)')).toHaveValue('Billing')
    expect(router.state.location.pathname).toBe('/portal/acme/tickets/new')
  })

  it('keeps the draft when the server is unreachable', async () => {
    const fake = setup().on(CREATE, () => json(503, { statusCode: 503, message: 'down' }))
    const { user } = renderApp('/portal/acme/tickets/new', fake)
    await fill(user, { subject: 'Hello', body: 'Body' })
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/temporarily unavailable/)
    expect(screen.getByLabelText('Description')).toHaveValue('Body')
  })

  it('sends one request on a double click (the route has no idempotency key)', async () => {
    let release: (() => void) | undefined
    const fake = setup().on(CREATE, () => new Promise<Response>((resolve) => (release = () => resolve(json(201, { ticket: created })))))
    const { user } = renderApp('/portal/acme/tickets/new', fake)
    await fill(user, { subject: 'Hello', body: 'Body' })
    const button = screen.getByRole('button', { name: 'Send request' })
    await user.dblClick(button)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled())
    release?.()
    await screen.findByRole('heading', { level: 1, name: /RAI-9/ })
    expect(fake.callsTo(CREATE)).toHaveLength(1)
  })

  it('counts characters against the limit', async () => {
    const { user } = renderApp('/portal/acme/tickets/new', setup())
    await fill(user, { body: 'héllo' })
    expect(screen.getByText(/5 of 20,000 characters/)).toBeInTheDocument()
  })
})
