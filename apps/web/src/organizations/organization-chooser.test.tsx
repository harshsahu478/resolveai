import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const entry = (slug: string, name: string, role: string, kind: 'staff' | 'customer') => ({
  organization: { id: `org-${slug}`, name, slug },
  role,
  kind,
})

describe('the organization chooser at /', () => {
  it('lists staff workspaces and customer portals in separate groups, sorted by name, each linking by kind', async () => {
    const fake = signedIn(createFakeApi()).on('GET /organizations', () =>
      json(200, [
        entry('zeta', 'Zeta Corp', 'agent', 'staff'),
        entry('alpha', 'Alpha Ltd', 'admin', 'staff'),
        entry('beta-shop', 'Beta Shop', 'customer', 'customer'),
      ]),
    )
    renderApp('/', fake)
    const staff = await screen.findByRole('region', { name: 'Support workspaces' })
    const links = within(staff).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/app/alpha', '/app/zeta'])
    expect(within(links[0]!).getByText('Admin')).toBeInTheDocument()
    const portals = screen.getByRole('region', { name: 'Customer portals' })
    expect(within(portals).getByRole('link')).toHaveAttribute('href', '/portal/beta-shop')
  })

  it('shows a user who is staff in one organization and a customer in another in both groups', async () => {
    const fake = signedIn(createFakeApi()).on('GET /organizations', () =>
      json(200, [entry('acme', 'Acme', 'agent', 'staff'), entry('globex', 'Globex', 'customer', 'customer')]),
    )
    renderApp('/', fake)
    expect(await screen.findByRole('region', { name: 'Support workspaces' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Customer portals' })).toBeInTheDocument()
  })

  it('does not redirect, even with exactly one organization, and keeps create and join in reach', async () => {
    const fake = signedIn(createFakeApi()).on('GET /organizations', () => json(200, [entry('acme', 'Acme', 'admin', 'staff')]))
    const { router } = renderApp('/', fake)
    expect(await screen.findByRole('link', { name: /Acme/ })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/')
    expect(screen.getByRole('link', { name: 'Create an organization' })).toHaveAttribute('href', '/organizations/new')
    expect(screen.getByRole('link', { name: 'Join a customer portal' })).toHaveAttribute('href', '/organizations/join')
  })

  it('explains the empty state and offers both actions', async () => {
    const fake = signedIn(createFakeApi()).on('GET /organizations', () => json(200, []))
    renderApp('/', fake)
    expect(await screen.findByText(/not part of any organization yet/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Create an organization' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Join a customer portal' })).toBeInTheDocument()
  })

  it('shows a retry on an outage and recovers', async () => {
    const fake = signedIn(createFakeApi()).on(
      'GET /organizations',
      () => json(503, { statusCode: 503, message: 'down' }),
      () => json(200, [entry('acme', 'Acme', 'admin', 'staff')]),
    )
    const { user } = renderApp('/', fake)
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('link', { name: /Acme/ })).toBeInTheDocument()
  })

  it('sends a GET only: no CSRF header, nothing written', async () => {
    const fake = signedIn(createFakeApi()).on('GET /organizations', () => json(200, []))
    renderApp('/', fake)
    await screen.findByText(/not part of any organization yet/)
    const call = fake.callsTo('GET /organizations')[0]!
    expect(call.headers.has('X-CSRF-Token')).toBe(false)
    expect(fake.calls.every((c) => c.key.startsWith('GET '))).toBe(true)
  })

  it('does not show the chooser to a signed-out visitor', async () => {
    const fake = createFakeApi()
      .on('GET /auth/session', () => json(401, {}))
      .on('POST /auth/refresh', () => json(401, {}))
    renderApp('/', fake)
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument()
    expect(fake.callsTo('GET /organizations')).toHaveLength(0)
  })
})
