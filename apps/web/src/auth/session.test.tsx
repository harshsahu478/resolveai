import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn, signedOut } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

describe('session restore on load (GET /auth/session)', () => {
  it('restores a signed-in user and shows "Signed in" and Sign out', async () => {
    const fake = signedIn(createFakeApi())
    renderApp('/', fake)
    expect(await screen.findByText('Signed in')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    expect(fake.callsTo('GET /auth/session')).toHaveLength(1)
    expect(fake.callsTo('POST /auth/refresh')).toHaveLength(0)
  })

  it('treats a 401 plus a refused refresh as signed out: no "Signed in", links to sign in and sign up', async () => {
    const fake = signedOut(createFakeApi())
    renderApp('/', fake)
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Create an account' })).toBeInTheDocument()
    expect(screen.queryByText('Signed in')).not.toBeInTheDocument()
    // One session check and ONE refresh, never more.
    expect(fake.callsTo('GET /auth/session')).toHaveLength(1)
    expect(fake.callsTo('POST /auth/refresh')).toHaveLength(1)
  })

  it('restores a session whose access token expired, through the one refresh', async () => {
    const fake = createFakeApi()
      .on('GET /auth/session', () => json(401, {}), () => json(200, { user: { id: 'user-1' }, csrfToken: 'csrf-2' }))
      .on('POST /auth/refresh', () => json(200, { csrfToken: 'csrf-2' }))
    renderApp('/', fake)
    expect(await screen.findByText('Signed in')).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/refresh')).toHaveLength(1)
  })

  it('hands the CSRF token to the client: a write after the restore carries it, a read does not', async () => {
    const fake = signedIn(createFakeApi(), 'user-1', 'csrf-restored').on('POST /auth/sign-out', () => new Response(null, { status: 204 }))
    const { user } = renderApp('/', fake)
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(fake.callsTo('POST /auth/sign-out')).toHaveLength(1))
    expect(fake.callsTo('POST /auth/sign-out')[0]!.headers.get('X-CSRF-Token')).toBe('csrf-restored')
    expect(fake.callsTo('GET /auth/session')[0]!.headers.has('X-CSRF-Token')).toBe(false)
  })

  it('keeps nothing in localStorage or sessionStorage', async () => {
    renderApp('/', signedIn(createFakeApi()))
    await screen.findByText('Signed in')
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })
})

describe('an outage while restoring', () => {
  it.each([
    ['a 503', () => json(503, { statusCode: 503, message: 'Authentication is not available' })],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('on a guarded page, %s shows a retry, not a redirect to sign-in, and Try again recovers', async (_name, failure) => {
    const fake = inOrganization(createFakeApi(), 'staff', 'acme').on('GET /auth/session', failure, () => json(200, { user: { id: 'user-1' }, csrfToken: 'csrf-1' }))
    const { user, router } = renderApp('/app/acme', fake)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/app/acme')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Staff workspace' })).toBeInTheDocument()
  })
})
