import { render, screen } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import { createQueryClient } from '../api/query-client.ts'
import { routes } from './routes.tsx'

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

describe('router shell', () => {
  it('shows the start page with the main navigation at /', () => {
    renderAt('/')
    expect(screen.getByRole('heading', { level: 1, name: 'ResolveAI' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument()
  })

  it('shows the staff workspace for /app/:orgSlug, with the slug from the URL', () => {
    renderAt('/app/acme-support')
    expect(screen.getByRole('heading', { name: 'Staff workspace' })).toBeInTheDocument()
    expect(screen.getByText('acme-support')).toBeInTheDocument()
  })

  it('shows the customer portal for /portal/:orgSlug, with the slug from the URL', () => {
    renderAt('/portal/acme-support')
    expect(screen.getByRole('heading', { name: 'Customer portal' })).toBeInTheDocument()
    expect(screen.getByText('acme-support')).toBeInTheDocument()
  })

  it.each(['/nope', '/app', '/portal', '/app/acme/unknown'])('shows the not-found page for %s', (path) => {
    renderAt(path)
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the start' })).toHaveAttribute('href', '/')
  })
})
