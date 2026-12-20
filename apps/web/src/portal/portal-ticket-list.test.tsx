import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const LIST = 'GET /portal/acme/tickets'

const row = (n: number, status = 'open', category: string | null = 'Billing') => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  reference: `RAI-${n}`,
  subject: `Subject ${n}`,
  category,
  status,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T11:30:00.000Z',
})
const page = (items: unknown[], nextCursor: string | null = null) => () => json(200, { items, nextCursor })
const setup = () => inOrganization(signedIn(createFakeApi()), 'customer', 'acme')

describe('the portal request list', () => {
  it('lists the caller’s requests in customer wording, with no staff labels', async () => {
    const fake = setup().on(LIST, page([row(1, 'open'), row(2, 'in_progress'), row(3, 'pending_customer'), row(4, 'resolved', null)]))
    renderApp('/portal/acme', fake)
    expect(await screen.findByRole('link', { name: 'RAI-1' })).toHaveAttribute('href', '/portal/acme/tickets/00000000-0000-4000-8000-000000000001')
    const list = screen.getByRole('list')
    for (const word of ['Received', 'Being worked on', 'Waiting for your reply', 'Resolved']) {
      expect(within(list).getByText(word)).toBeInTheDocument()
    }
    expect(list).not.toHaveTextContent(/Escalated|Assigned|Claim|Waiting for customer|In progress/)
    expect(within(list).getAllByText(/Billing/)).toHaveLength(3)
  })

  it('offers a link to send a new request, and says so when there are none', async () => {
    renderApp('/portal/acme', setup())
    expect(await screen.findByText(/You have no requests yet/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'New request' })).toHaveAttribute('href', '/portal/acme/tickets/new')
    expect(screen.getByRole('link', { name: 'Send your first request' })).toBeInTheDocument()
  })

  it('pages with "Load more", passes the cursor on untouched and moves focus to the first new row', async () => {
    const fake = setup().on(LIST, page([row(1), row(2)], 'cursor/with+odd=chars'), page([row(3)]))
    const { user } = renderApp('/portal/acme', fake)
    await screen.findByRole('link', { name: 'RAI-1' })
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    const added = await screen.findByRole('link', { name: 'RAI-3' })
    await waitFor(() => expect(added).toHaveFocus())
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(new URL(fake.callsTo(LIST)[1]!.url, 'http://x').searchParams.get('cursor')).toBe('cursor/with+odd=chars')
    expect(fake.callsTo(LIST)[0]!.headers.get('X-CSRF-Token')).toBeNull()
  })

  it('filters by status, kept in the address, and sends it to the API', async () => {
    const fake = setup().on(LIST, page([row(1)]))
    const { user, router } = renderApp('/portal/acme', fake)
    await screen.findByRole('link', { name: 'RAI-1' })
    await user.selectOptions(screen.getByLabelText('Status'), 'Waiting for your reply')
    await waitFor(() => expect(router.state.location.search).toBe('?status=pending_customer'))
    await waitFor(() => expect(fake.callsTo(LIST).some((call) => call.url.includes('status=pending_customer'))).toBe(true))
  })

  it('ignores a status in the address that is not a known one', async () => {
    const fake = setup().on(LIST, page([row(1)]))
    renderApp('/portal/acme?status=hacked', fake)
    await screen.findByRole('link', { name: 'RAI-1' })
    expect(fake.callsTo(LIST).every((call) => !call.url.includes('hacked'))).toBe(true)
  })

  it('shows an error with a retry when the list cannot be loaded', async () => {
    const fake = setup().on(LIST, () => json(503, { statusCode: 503, message: 'down' }), page([row(1)]))
    const { user } = renderApp('/portal/acme', fake)
    expect(await screen.findByRole('alert')).toHaveTextContent(/temporarily unavailable/)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('link', { name: 'RAI-1' })).toBeInTheDocument()
  })
})
