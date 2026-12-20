import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, signedIn, signedOut } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

describe('router shell', () => {
  it('shows the start page with the main navigation at /', async () => {
    renderApp('/', signedOut(createFakeApi()))
    expect(await screen.findByRole('heading', { level: 1, name: 'ResolveAI' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument()
  })

  it('shows the staff workspace for /app/:orgSlug when signed in, with the slug from the URL', async () => {
    renderApp('/app/acme-support', inOrganization(signedIn(createFakeApi()), 'staff', 'acme-support'))
    expect(await screen.findByRole('heading', { name: 'Staff workspace' })).toBeInTheDocument()
    expect(screen.getByText('acme-support')).toBeInTheDocument()
  })

  it('shows the customer portal for /portal/:orgSlug when signed in, with the slug from the URL', async () => {
    renderApp('/portal/acme-support', inOrganization(signedIn(createFakeApi()), 'customer', 'acme-support'))
    expect(await screen.findByRole('heading', { name: 'Customer portal' })).toBeInTheDocument()
    expect(screen.getByText('acme-support')).toBeInTheDocument()
  })

  it.each(['/nope', '/app', '/portal', '/app/acme/unknown'])('shows the not-found page for %s', async (path) => {
    renderApp(path, signedIn(createFakeApi()))
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the start' })).toHaveAttribute('href', '/')
  })
})
