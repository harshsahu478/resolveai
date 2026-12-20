import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

describe('the membership guard', () => {
  it('shows the organization name, slug and role from the context route', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme', { name: 'Acme Support', role: 'manager' })
    renderApp('/app/acme', fake)
    expect(await screen.findByRole('heading', { name: 'Staff workspace' })).toBeInTheDocument()
    expect(screen.getByText(/Acme Support/)).toHaveTextContent('manager')
  })

  it.each([
    ['/app/nope', 'GET /app/nope/context'],
    ['/portal/nope', 'GET /portal/nope/context'],
  ])('shows only the neutral page on a 404 at %s, with no write and no hint about the organization', async (path, key) => {
    const fake = signedIn(createFakeApi()).on(key, () => json(404, { statusCode: 404, message: 'Not Found' }))
    renderApp(path, fake)
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
    expect(screen.queryByText(/nope/)).not.toBeInTheDocument()
    expect(fake.calls.every((call) => call.key.startsWith('GET '))).toBe(true)
  })

  it('tells a customer at a staff address that it is for staff, and links to their portal', async () => {
    const fake = signedIn(createFakeApi()).on('GET /app/acme/context', () => json(403, { statusCode: 403, message: 'Forbidden' }))
    renderApp('/app/acme', fake)
    expect(await screen.findByRole('heading', { name: 'That address is for staff' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the customer portal' })).toHaveAttribute('href', '/portal/acme')
  })

  it('tells staff at a portal address that it is for customers, and links to their workspace', async () => {
    const fake = signedIn(createFakeApi()).on('GET /portal/acme/context', () => json(403, { statusCode: 403, message: 'Forbidden' }))
    renderApp('/portal/acme', fake)
    expect(await screen.findByRole('heading', { name: 'That address is for customers' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the staff workspace' })).toHaveAttribute('href', '/app/acme')
  })

  it('shows a retry on an outage, not the not-found page, and recovers', async () => {
    const fake = signedIn(createFakeApi()).on(
      'GET /app/acme/context',
      () => json(503, { statusCode: 503, message: 'down' }),
      () => json(200, { organization: { id: 'o', name: 'Acme', slug: 'acme' }, role: 'admin' }),
    )
    const { user } = renderApp('/app/acme', fake)
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable')
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Staff workspace' })).toBeInTheDocument()
  })

  it('drops the cached organization data when the user leaves it', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme').on('GET /organizations', () => json(200, []))
    const { router, queryClient } = renderApp('/app/acme', fake)
    await screen.findByRole('heading', { name: 'Staff workspace' })
    queryClient.setQueryData(['org', 'acme', 'tickets'], [{ id: 't-1' }])
    await router.navigate('/')
    await waitFor(() => expect(queryClient.getQueryData(['org', 'acme', 'tickets'])).toBeUndefined())
    expect(queryClient.getQueryData(['org', 'acme', 'staff', 'context'])).toBeUndefined()
  })

  it('does not reuse one organization\'s data under another slug', async () => {
    const fake = inOrganization(inOrganization(signedIn(createFakeApi()), 'staff', 'acme', { name: 'Acme' }), 'staff', 'globex', {
      name: 'Globex',
    })
    const { router } = renderApp('/app/acme', fake)
    await screen.findByText(/Acme/)
    await router.navigate('/app/globex')
    expect(await screen.findByText(/Globex/)).toBeInTheDocument()
    expect(screen.queryByText(/Acme/)).not.toBeInTheDocument()
  })
})
