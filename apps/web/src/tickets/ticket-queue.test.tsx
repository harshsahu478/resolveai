import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn, type FakeApi } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const LIST = 'GET /app/acme/tickets'
const CLAIM = (id: string) => `POST /app/acme/tickets/${id}/claim`

interface Overrides {
  assignment?: 'unassigned' | 'you' | 'other'
  status?: string
  escalated?: boolean
  requester?: string | null
  assignee?: string | null
  category?: string | null
}

const ticket = (n: number, o: Overrides = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  reference: `RAI-${n}`,
  subject: `Subject ${n}`,
  category: o.category === undefined ? null : o.category,
  status: o.status ?? 'open',
  escalated: o.escalated ?? false,
  assignment: o.assignment ?? 'unassigned',
  requester: { email: o.requester === undefined ? `customer${n}@example.com` : o.requester },
  assignee: o.assignment === 'other' ? { email: o.assignee ?? 'colleague@example.com' } : o.assignment === 'you' ? { email: 'me@example.com' } : null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T11:30:00.000Z',
})
const page = (items: unknown[], nextCursor: string | null = null) => () => json(200, { items, nextCursor })
const query = (call: { url: string }) => new URL(call.url, 'http://x').searchParams
const claimed = (n: number) => () => json(200, { ticket: { ...ticket(n, { assignment: 'you', status: 'in_progress' }), firstResponseAt: null, resolvedAt: null } })

function setup(role = 'manager') {
  return inOrganization(signedIn(createFakeApi(), 'user-1', 'csrf-7'), 'staff', 'acme', { role })
}
const withList = (fake: FakeApi, ...answers: Array<() => Response>) => fake.on(LIST, ...answers)

describe('the staff queue: requests', () => {
  it.each([
    ['agent', 'mine'],
    ['manager', 'unassigned'],
    ['admin', 'unassigned'],
  ])('starts a %s on the %s queue', async (role, queue) => {
    const fake = withList(setup(role), page([]))
    renderApp('/app/acme', fake)
    await screen.findByRole('tab', { selected: true, name: queue === 'mine' ? 'Mine' : 'Unassigned' })
    const params = query(fake.callsTo(LIST)[0]!)
    expect(params.get('queue')).toBe(queue)
    expect(params.has('limit')).toBe(false)
    expect(fake.callsTo(LIST)[0]!.headers.has('X-CSRF-Token')).toBe(false)
  })

  it('sends the queue, status and search from the URL, and ignores values it does not know', async () => {
    const fake = withList(setup(), page([]))
    renderApp('/app/acme?queue=all&status=open&q=refund', fake)
    await screen.findByText('No tickets match your filters.')
    const params = query(fake.callsTo(LIST)[0]!)
    expect([params.get('queue'), params.get('status'), params.get('q')]).toEqual(['all', 'open', 'refund'])

    const other = withList(setup(), page([]))
    renderApp('/app/acme?queue=bogus&status=bogus', other)
    await waitFor(() => expect(other.callsTo(LIST).length).toBeGreaterThan(0))
    const bad = query(other.callsTo(LIST)[0]!)
    expect([bad.get('queue'), bad.has('status')]).toEqual(['unassigned', false])
  })

  it('writes nothing and sends no CSRF header on any read', async () => {
    const fake = withList(setup(), page([ticket(1)]))
    renderApp('/app/acme', fake)
    await screen.findByText('Subject 1')
    expect(fake.calls.every((call) => call.key.startsWith('GET '))).toBe(true)
    expect(fake.calls.some((call) => call.headers.has('X-CSRF-Token'))).toBe(false)
  })
})

describe('the staff queue: rows', () => {
  it('shows reference, subject, status, category, requester, assignment and time for each assignment value', async () => {
    const fake = withList(
      setup(),
      page([
        ticket(1, { category: 'Billing' }),
        ticket(2, { assignment: 'you', status: 'in_progress' }),
        ticket(3, { assignment: 'other', assignee: 'sam@example.com', status: 'pending_customer' }),
        ticket(4, { requester: null, escalated: true, status: 'resolved' }),
      ]),
    )
    renderApp('/app/acme', fake)
    const rows = await screen.findAllByRole('listitem')
    expect(rows).toHaveLength(4)
    expect(rows[0]).toHaveTextContent('Subject 1')
    expect(rows[0]).toHaveTextContent('Billing')
    expect(rows[0]).toHaveTextContent('From customer1@example.com')
    expect(rows[0]).toHaveTextContent('Assigned to Unassigned')
    expect(within(rows[0]!).getByText('Open')).toBeInTheDocument()
    expect(rows[1]).toHaveTextContent('Assigned to You')
    expect(rows[1]).toHaveTextContent('In progress')
    expect(rows[2]).toHaveTextContent('Assigned to sam@example.com')
    expect(rows[2]).toHaveTextContent('Waiting for customer')
    expect(rows[3]).toHaveTextContent('Unknown requester')
    expect(rows[3]).toHaveTextContent('Escalated')
    expect(rows[3]).toHaveTextContent('Resolved')
    expect(rows[0]!.querySelector('time')).toHaveAttribute('datetime', '2026-12-02T11:30:00.000Z')
    expect(within(rows[0]!).getByRole('link', { name: 'RAI-1' })).toHaveAttribute('href', '/app/acme/tickets/00000000-0000-4000-8000-000000000001')
  })

  it('offers Claim only on unassigned rows', async () => {
    const fake = withList(setup(), page([ticket(1), ticket(2, { assignment: 'you' }), ticket(3, { assignment: 'other' })]))
    renderApp('/app/acme', fake)
    await screen.findByText('Subject 1')
    expect(screen.getAllByRole('button', { name: /^Claim/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Claim RAI-1' })).toBeInTheDocument()
  })

  it('opens the ticket page from a row, and its Back link returns to the same tab, status and search', async () => {
    const id = ticket(5).id
    const fake = withList(setup(), page([ticket(5)])).on(`GET /app/acme/tickets/${id}`, () =>
      json(200, { ticket: { ...ticket(5), firstResponseAt: null, resolvedAt: null }, messages: [] }),
    )
    const { user, router } = renderApp('/app/acme?queue=all&status=open&q=sub', fake)
    await user.click(await screen.findByRole('link', { name: 'RAI-5' }))
    expect(await screen.findByRole('heading', { level: 1, name: /RAI-5/ })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(`/app/acme/tickets/${id}`)
    await user.click(screen.getByRole('link', { name: 'Back to the queue' }))
    await screen.findByRole('tablist', { name: 'Ticket queues' })
    expect(router.state.location.pathname + router.state.location.search).toBe('/app/acme?queue=all&status=open&q=sub')
  })
})

describe('the staff queue: tabs, filters and search', () => {
  it('has tab semantics and every role sees all four tabs', async () => {
    renderApp('/app/acme', withList(setup('agent'), page([])))
    const tablist = await screen.findByRole('tablist', { name: 'Ticket queues' })
    expect(within(tablist).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Mine', 'Unassigned', 'Escalated', 'All'])
    const selected = screen.getByRole('tab', { selected: true })
    expect(selected).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', selected.id)
  })

  it('changes the queue by click and by keyboard, and keeps the choice in the URL', async () => {
    const fake = withList(setup(), page([]))
    const { user, router } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('tab', { name: 'Escalated' }))
    await waitFor(() => expect(router.state.location.search).toBe('?queue=escalated'))
    expect(query(fake.callsTo(LIST).at(-1)!).get('queue')).toBe('escalated')
    await user.keyboard('{ArrowRight}')
    expect(router.state.location.search).toBe('?queue=all')
    expect(screen.getByRole('tab', { name: 'All' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'Mine' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'All' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'All' })).toHaveFocus()
  })

  it('filters by status', async () => {
    const fake = withList(setup(), page([]))
    const { user, router } = renderApp('/app/acme', fake)
    await user.selectOptions(await screen.findByLabelText('Status'), 'In progress')
    await waitFor(() => expect(router.state.location.search).toContain('status=in_progress'))
    expect(query(fake.callsTo(LIST).at(-1)!).get('status')).toBe('in_progress')
  })

  it('sends one search request for what was typed, not one per keystroke, and none for blank text', async () => {
    const fake = withList(setup(), page([]))
    const { user, router } = renderApp('/app/acme', fake)
    await user.type(await screen.findByLabelText('Search subjects'), 'refund')
    await waitFor(() => expect(fake.callsTo(LIST).map((call) => query(call).get('q'))).toContain('refund'))
    expect(router.state.location.search).toContain('q=refund')
    const sent = fake.callsTo(LIST).map((call) => query(call).get('q'))
    expect(sent.filter((q) => q !== null && q !== 'refund')).toEqual([])
    await user.clear(screen.getByLabelText('Search subjects'))
    await user.type(screen.getByLabelText('Search subjects'), '   ')
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(router.state.location.search).toBe('?queue=unassigned')
    expect(fake.callsTo(LIST).some((call) => (query(call).get('q') ?? '').trim() === '' && query(call).has('q'))).toBe(false)
  })

  it('follows the URL when a different URL is pushed (a pasted link) and does not write it back', async () => {
    const fake = withList(setup(), page([]))
    const { user, router } = renderApp('/app/acme', fake)
    await user.type(await screen.findByLabelText('Search subjects'), 'refund')
    await waitFor(() => expect(router.state.location.search).toContain('q=refund'))
    await router.navigate('/app/acme?queue=unassigned&q=other')
    await waitFor(() => expect(screen.getByLabelText('Search subjects')).toHaveValue('other'))
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(router.state.location.search).toBe('?queue=unassigned&q=other')
  })
})

describe('the staff queue: results', () => {
  it('announces the count in a status region', async () => {
    renderApp('/app/acme', withList(setup(), page([ticket(1), ticket(2)], 'next-cursor')))
    await screen.findByText('Subject 1')
    expect(screen.getByRole('status')).toHaveTextContent('2 tickets loaded, more available.')
  })

  it.each([
    ['mine', 'Nothing is assigned to you.'],
    ['unassigned', 'No unassigned tickets.'],
    ['escalated', 'No escalated tickets.'],
    ['all', 'No tickets yet.'],
  ])('shows an empty state for the %s queue', async (queue, text) => {
    renderApp(`/app/acme?queue=${queue}`, withList(setup(), page([])))
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('No tickets.')
  })

  it('offers to clear filters when a filtered queue is empty', async () => {
    const fake = withList(setup(), page([]))
    const { user, router } = renderApp('/app/acme?queue=all&status=open&q=zzz', fake)
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(router.state.location.search).toBe('?queue=all'))
    expect(screen.getByLabelText('Search subjects')).toHaveValue('')
  })

  it('shows a retry when the first load fails, and recovers', async () => {
    const fake = withList(setup(), () => json(503, { statusCode: 503, message: 'down' }), page([ticket(1)]))
    const { user } = renderApp('/app/acme', fake)
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Subject 1')).toBeInTheDocument()
  })
})

describe('the staff queue: paging', () => {
  it('passes the cursor on unchanged, appends the page, moves focus to the first new row and says so', async () => {
    const cursor = 'MjAyNi0xMi0wMiAxMTozMDowMC4xMjM0NTZ8aWQ_/+='
    const fake = withList(setup(), page([ticket(1), ticket(2)], cursor), page([ticket(3), ticket(4)], null))
    const { user } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('button', { name: 'Load more' }))
    await screen.findByText('Subject 4')
    expect(query(fake.callsTo(LIST)[1]!).get('cursor')).toBe(cursor)
    expect(query(fake.callsTo(LIST)[0]!).has('cursor')).toBe(false)
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('link', { name: 'RAI-3' })).toHaveFocus())
    expect(screen.getByRole('status')).toHaveTextContent('Loaded 2 more tickets.')
  })

  it('keeps the rows and shows an alert with a retry when "Load more" fails', async () => {
    const fake = withList(setup(), page([ticket(1)], 'c1'), () => json(503, { statusCode: 503, message: 'down' }), page([ticket(2)], null))
    const { user } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable')
    expect(screen.getByText('Subject 1')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Subject 2')).toBeInTheDocument()
  })
})

describe('the staff queue: claim', () => {
  it('claims with the CSRF token, shows "You" on the same row, and leaves focus on the ticket link', async () => {
    const fake = withList(setup(), page([ticket(1), ticket(2)])).on(CLAIM(ticket(1).id), claimed(1))
    const { user, queryClient } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('button', { name: 'Claim RAI-1' }))
    const call = fake.callsTo(CLAIM(ticket(1).id))[0]!
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-7')
    expect(call.body).toBeUndefined()
    const row = (await screen.findByRole('link', { name: 'RAI-1' })).closest('li')!
    await waitFor(() => expect(row).toHaveTextContent('Assigned to You'))
    expect(row).toHaveTextContent('In progress')
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Claim RAI-2' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('link', { name: 'RAI-1' })).toHaveFocus())
    expect(document.activeElement).not.toBe(document.body)
    // Every list is stale now, so showing one again fetches it fresh.
    expect(queryClient.getQueryCache().findAll({ queryKey: ['org', 'acme', 'tickets'] }).every((q) => q.state.isInvalidated)).toBe(true)
    expect(fake.callsTo(LIST)).toHaveLength(1)
  })

  it('fetches the list again when another tab is opened after a claim', async () => {
    const fake = withList(setup(), page([ticket(1)])).on(CLAIM(ticket(1).id), claimed(1))
    const { user } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('button', { name: 'Claim RAI-1' }))
    await waitFor(() => expect(screen.getByRole('link', { name: 'RAI-1' })).toHaveFocus())
    await user.click(screen.getByRole('tab', { name: 'Mine' }))
    await waitFor(() => expect(fake.callsTo(LIST)).toHaveLength(2))
  })

  it('sends one request on a double click', async () => {
    let release = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(claimed(1)())
    })
    const fake = withList(setup(), page([ticket(1)])).on(CLAIM(ticket(1).id), () => pending)
    const { user } = renderApp('/app/acme', fake)
    await user.dblClick(await screen.findByRole('button', { name: 'Claim RAI-1' }))
    expect(await screen.findByRole('button', { name: 'Claim RAI-1' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Claim RAI-1' })).toHaveTextContent('Claiming…')
    expect(fake.callsTo(CLAIM(ticket(1).id))).toHaveLength(1)
    release()
    await waitFor(() => expect(screen.getByRole('link', { name: 'RAI-1' })).toHaveFocus())
  })

  it.each([
    ['403 (lost the race)', () => json(403, { statusCode: 403, message: 'This ticket is already assigned' }), 'RAI-1 was already claimed by someone else.', true],
    ['404', () => json(404, { statusCode: 404, message: 'Not Found' }), 'RAI-1 is no longer available.', true],
    ['409', () => json(409, { statusCode: 409, message: 'stale' }), 'RAI-1 changed while you were claiming it. Try again.', true],
    ['503', () => json(503, { statusCode: 503, message: 'down' }), 'could not be claimed', false],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch')), 'Could not reach the server', false],
  ])('on %s tells the user, moves focus to the message and keeps the page usable', async (_name, failure, text, refetches) => {
    const fake = withList(setup(), page([ticket(1)])).on(CLAIM(ticket(1).id), failure)
    const { user } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('button', { name: 'Claim RAI-1' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(text)
    await waitFor(() => expect(alert.parentElement).toHaveFocus())
    expect(document.activeElement).not.toBe(document.body)
    if (refetches) await waitFor(() => expect(fake.callsTo(LIST).length).toBeGreaterThan(1))
    else expect(fake.callsTo(LIST)).toHaveLength(1)
  })
})

describe('the staff queue: organizations', () => {
  it('never shows one organization\'s tickets under another slug while the next one loads', async () => {
    let release = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(json(200, { items: [{ ...ticket(9), subject: 'Globex ticket' }], nextCursor: null }))
    })
    const fake = inOrganization(
      inOrganization(signedIn(createFakeApi()), 'staff', 'acme', { name: 'Acme', role: 'manager' }),
      'staff',
      'globex',
      { name: 'Globex', role: 'manager' },
    )
      .on(LIST, page([{ ...ticket(1), subject: 'Acme secret' }]))
      .on('GET /app/globex/tickets', () => pending)
    const { router } = renderApp('/app/acme', fake)
    await screen.findByText('Acme secret')
    await router.navigate('/app/globex')
    await screen.findByText(/Globex/)
    expect(screen.queryByText('Acme secret')).not.toBeInTheDocument()
    release()
    expect(await screen.findByText('Globex ticket')).toBeInTheDocument()
  })

  it('removes an organization\'s cached tickets when the user leaves it', async () => {
    const fake = withList(setup(), page([ticket(1)])).on('GET /organizations', () => json(200, []))
    const { router, queryClient } = renderApp('/app/acme', fake)
    await screen.findByText('Subject 1')
    await router.navigate('/')
    await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: ['org', 'acme'] })).toHaveLength(0))
  })
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const searchBox = () => screen.getByLabelText('Search subjects')
const qOf = (router: { state: { location: { search: string } } }) => new URLSearchParams(router.state.location.search).get('q')

describe('the staff queue: history', () => {
  it('shows ?q=Refund in the box on a direct load, sends it, and writes nothing', async () => {
    const fake = withList(setup(), page([]))
    const { router } = renderApp('/app/acme?queue=all&q=Refund', fake)
    expect(await screen.findByLabelText('Search subjects')).toHaveValue('Refund')
    await waitFor(() => expect(fake.callsTo(LIST).length).toBeGreaterThan(0))
    expect(query(fake.callsTo(LIST)[0]!).get('q')).toBe('Refund')
    await sleep(450)
    expect(router.state.historyAction).toBe('POP')
    expect(router.state.location.search).toBe('?queue=all&q=Refund')
    expect(fake.calls.every((call) => call.key.startsWith('GET '))).toBe(true)
  })

  it('adds one entry when a search begins, so Back removes it (box empties, still on the queue) and Forward brings it back', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await waitFor(() => expect(qOf(router)).toBe('Refund'))
    expect(router.state.historyAction).toBe('PUSH')

    await router.navigate(-1)
    await waitFor(() => expect(searchBox()).toHaveValue(''))
    expect(router.state.location.pathname).toBe('/app/acme')
    expect(router.state.location.search).toBe('')
    await sleep(450)
    expect(router.state.location.search).toBe('') // the box did not write the old text back

    await router.navigate(1)
    await waitFor(() => expect(searchBox()).toHaveValue('Refund'))
    expect(qOf(router)).toBe('Refund')
  })

  it('replaces the entry while a search is refined, so one Back removes the whole search', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await waitFor(() => expect(qOf(router)).toBe('Refund'))
    await user.type(searchBox(), ' not')
    await waitFor(() => expect(qOf(router)).toBe('Refund not'))
    expect(router.state.historyAction).toBe('REPLACE')

    await router.navigate(-1)
    await waitFor(() => expect(searchBox()).toHaveValue(''))
    expect(router.state.historyAction).toBe('POP')
    expect(router.state.location.search).toBe('')
  })

  it('replaces the entry when a search is cleared, so Back does not bring the old search back', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await waitFor(() => expect(qOf(router)).toBe('Refund'))
    await user.clear(searchBox())
    await waitFor(() => expect(qOf(router)).toBeNull())
    expect(router.state.historyAction).toBe('REPLACE')

    await router.navigate(-1)
    await waitFor(() => expect(router.state.historyAction).toBe('POP'))
    await sleep(450)
    expect(searchBox()).toHaveValue('')
    expect(qOf(router)).toBeNull()
  })

  it('adds an entry for a tab change, and Back and Forward move between the tabs', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.click(await screen.findByRole('tab', { name: 'Escalated' }))
    await waitFor(() => expect(router.state.location.search).toBe('?queue=escalated'))
    expect(router.state.historyAction).toBe('PUSH')

    await router.navigate(-1)
    expect(await screen.findByRole('tab', { selected: true, name: 'Unassigned' })).toBeInTheDocument()
    await router.navigate(1)
    expect(await screen.findByRole('tab', { selected: true, name: 'Escalated' })).toBeInTheDocument()
  })

  it('adds one entry per arrow-key tab change', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.click(await screen.findByRole('tab', { name: 'Escalated' }))
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(router.state.location.search).toBe('?queue=all'))
    expect(router.state.historyAction).toBe('PUSH')

    await router.navigate(-1)
    expect(await screen.findByRole('tab', { selected: true, name: 'Escalated' })).toBeInTheDocument()
    await router.navigate(-1)
    expect(await screen.findByRole('tab', { selected: true, name: 'Unassigned' })).toBeInTheDocument()
  })

  it('adds an entry for a status change, and Back undoes it', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.selectOptions(await screen.findByLabelText('Status'), 'In progress')
    await waitFor(() => expect(router.state.location.search).toContain('status=in_progress'))
    expect(router.state.historyAction).toBe('PUSH')

    await router.navigate(-1)
    await waitFor(() => expect(screen.getByLabelText('Status')).toHaveValue(''))
    expect(router.state.location.search).toBe('')
  })

  it('adds nothing when the tab or status that is already chosen is chosen again', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.click(await screen.findByRole('tab', { name: 'Unassigned' }))
    await user.selectOptions(screen.getByLabelText('Status'), 'Any status')
    await sleep(100)
    expect(router.state.historyAction).toBe('POP')
    expect(router.state.location.search).toBe('')
  })

  it('adds an entry for "Clear filters", and Back restores the filters', async () => {
    const { user, router } = renderApp('/app/acme?queue=all&status=open&q=zzz', withList(setup(), page([])))
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(router.state.location.search).toBe('?queue=all'))
    expect(router.state.historyAction).toBe('PUSH')
    expect(searchBox()).toHaveValue('')

    await router.navigate(-1)
    await waitFor(() => expect(searchBox()).toHaveValue('zzz'))
    expect(screen.getByLabelText('Status')).toHaveValue('open')
  })

  it('keeps a deletion made right after the search was written: the box is not refilled from the URL', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await waitFor(() => expect(qOf(router)).toBe('Refund'))
    await user.clear(searchBox()) // at once: the page may not have shown the new URL yet
    expect(searchBox()).toHaveValue('')
    await waitFor(() => expect(qOf(router)).toBeNull())
    await sleep(450)
    expect(searchBox()).toHaveValue('')
    expect(qOf(router)).toBeNull()
  })

  it('keeps a character typed right after the search was written', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await waitFor(() => expect(qOf(router)).toBe('Refund'))
    await user.type(searchBox(), 's')
    await waitFor(() => expect(qOf(router)).toBe('Refunds'))
    expect(searchBox()).toHaveValue('Refunds')
  })

  it('shows the right box text the moment the router changes, with no waiting: Back and Forward right after the search appears', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await waitFor(() => expect(qOf(router)).toBe('Refund'))
    await act(async () => {
      await router.navigate(-1)
    })
    expect(searchBox()).toHaveValue('') // asserted at once: no waitFor, no sleep
    expect(router.state.location.search).toBe('')
    await act(async () => {
      await router.navigate(1)
    })
    expect(searchBox()).toHaveValue('Refund')
    expect(qOf(router)).toBe('Refund')
  })

  it('follows the URL when several URLs arrive before the page has rendered any of them', async () => {
    const { router } = renderApp('/app/acme', withList(setup(), page([])))
    await screen.findByLabelText('Search subjects')
    await act(async () => {
      await router.navigate('/app/acme?queue=unassigned&q=Alpha')
      await router.navigate('/app/acme?queue=unassigned&q=Beta')
    })
    expect(searchBox()).toHaveValue('Beta')
    await act(async () => {
      await router.navigate(-1)
    })
    expect(searchBox()).toHaveValue('Alpha')
  })

  it('drops a search that is still being typed when the URL changes to something else', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await act(async () => {
      await router.navigate('/app/acme?queue=unassigned&q=Other')
    })
    expect(searchBox()).toHaveValue('Other')
  })

  it('does not write an older tab back when another tab is chosen while a search is still being typed', async () => {
    const { user, router } = renderApp('/app/acme', withList(setup(), page([])))
    await user.type(await screen.findByLabelText('Search subjects'), 'Refund')
    await user.click(screen.getByRole('tab', { name: 'All' })) // within the 300 ms delay
    await waitFor(() => expect(qOf(router)).toBe('Refund'))
    expect(new URLSearchParams(router.state.location.search).get('queue')).toBe('all')
    expect(screen.getByRole('tab', { selected: true, name: 'All' })).toBeInTheDocument()
  })
})
