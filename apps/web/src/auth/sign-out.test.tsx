import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const NO_CONTENT = () => new Response(null, { status: 204 })

describe('signing out', () => {
  it('ends the session: the CSRF token is sent, the user lands on /, signed out, and cached answers are gone', async () => {
    const fake = inOrganization(signedIn(createFakeApi(), 'user-1', 'csrf-1'), 'staff', 'acme').on('POST /auth/sign-out', NO_CONTENT)
    const { user, router, queryClient } = renderApp('/app/acme', fake)
    await screen.findByRole('heading', { name: 'Staff workspace' })
    // Something another user must never see: an answer cached while signed in.
    queryClient.setQueryData(['tickets', 'acme'], [{ id: 't-1' }])
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.queryByText('Signed in')).not.toBeInTheDocument()
    expect(fake.callsTo('POST /auth/sign-out')[0]!.headers.get('X-CSRF-Token')).toBe('csrf-1')
    expect(queryClient.getQueryData(['tickets', 'acme'])).toBeUndefined()
    expect(queryClient.getQueryData(['session'])).toBeNull()
  })

  it('leaves the page without remembering it, so the next sign-in does not return to the old session', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme').on('POST /auth/sign-out', NO_CONTENT)
    const { user, router } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(router.state.location.state).toBeNull()
  })

  it.each([
    ['an outage (503)', () => json(503, { statusCode: 503, message: 'Authentication is not available' })],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('%s: says so and stays signed in, because the provider session may still be alive', async (_name, failure) => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme').on('POST /auth/sign-out', failure, NO_CONTENT)
    const { user, router } = renderApp('/app/acme', fake)
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not (sign out|reach the server)/)
    expect(screen.getByText('Signed in')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/app/acme')
    // The token is kept, so trying again works.
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(fake.callsTo('POST /auth/sign-out')[1]!.headers.get('X-CSRF-Token')).toBe('csrf-1')
  })

  it('the Sign out button is disabled while the request is in flight', async () => {
    let release: () => void = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(NO_CONTENT())
    })
    const fake = signedIn(createFakeApi()).on('POST /auth/sign-out', () => pending)
    const { user } = renderApp('/', fake)
    await user.dblClick(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('button', { name: 'Signing out…' })).toBeDisabled()
    expect(fake.callsTo('POST /auth/sign-out')).toHaveLength(1)
    release()
    await screen.findByRole('link', { name: 'Sign in' })
  })
})

describe('a session that ends while the app is open', () => {
  it('sends the user to sign-in when the API refuses the session and the refresh', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme')
      .on('GET /app/acme/tickets', () => json(401, {}))
      .on('POST /auth/refresh', () => json(401, {}))
    const { router, api, queryClient } = renderApp('/app/acme', fake)
    await screen.findByRole('heading', { name: 'Staff workspace' })
    await expect(api.get('/app/acme/tickets')).rejects.toMatchObject({ kind: 'unauthenticated' })
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
    expect(router.state.location.state).toEqual({ from: '/app/acme' })
    expect(queryClient.getQueryData(['session'])).toBeNull()
  })
})
