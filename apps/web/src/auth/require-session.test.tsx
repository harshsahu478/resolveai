import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn, signedOut } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'
import { targetFrom } from './target.ts'

describe('the route guard', () => {
  it.each(['/app/acme', '/portal/acme'])('sends a signed-out visitor from %s to sign-in', async (path) => {
    const { router } = renderApp(path, signedOut(createFakeApi()))
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/sign-in')
    // The wanted page travels in router state, never in the URL.
    expect(router.state.location.search).toBe('')
    expect(router.state.location.state).toEqual({ from: path })
  })

  it('shows a loading status while the session is being checked', () => {
    const fake = createFakeApi().on('GET /auth/session', () => new Promise<Response>(() => {}))
    renderApp('/app/acme', fake)
    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
  })

  it('does not call the API for a page for which the session check says signed out', async () => {
    const fake = signedOut(createFakeApi())
    renderApp('/app/acme', fake)
    await screen.findByRole('heading', { name: 'Sign in' })
    expect(fake.calls.map((call) => call.key).sort()).toEqual(['GET /auth/session', 'POST /auth/refresh'].sort())
  })

  it('sends a signed-in visitor away from sign-in and sign-up, to / by default', async () => {
    for (const path of ['/sign-in', '/sign-up']) {
      const { router, unmount } = renderApp(path, signedIn(createFakeApi()))
      await waitFor(() => expect(router.state.location.pathname).toBe('/'))
      unmount()
    }
  })

  it('goes to the remembered page after sign-in', async () => {
    const fake = inOrganization(signedOut(createFakeApi()), 'staff', 'acme').on('POST /auth/sign-in', () => json(200, { user: { id: 'user-1' }, csrfToken: 'csrf-1' }))
    const { user, router } = renderApp('/app/acme', fake)
    await user.type(await screen.findByLabelText('Email'), 'ana@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { name: 'Staff workspace' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/app/acme')
  })

  it.each([
    ['an address on another site', '//evil.example/app/x'],
    ['an absolute URL', 'https://evil.example/app/x'],
    ['a path outside the app', '/admin'],
    ['a backslash path', '/app/\\evil'],
    ['a path with a space', '/app/a b'],
    ['a number', 42],
    ['nothing', undefined],
  ])('ignores %s as the remembered page and goes to /', async (_name, from) => {
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-in', () => json(200, { user: { id: 'user-1' }, csrfToken: 'csrf-1' }))
    const { user, router } = renderApp({ pathname: '/sign-in', state: { from } }, fake)
    await user.type(await screen.findByLabelText('Email'), 'ana@example.com')
    await user.type(screen.getByLabelText('Password'), 'correct horse')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  })
})

describe('targetFrom', () => {
  it.each([
    [{ from: '/app/acme' }, '/app/acme'],
    [{ from: '/portal/acme/tickets?x=1' }, '/portal/acme/tickets?x=1'],
    [{ from: '/app/' }, '/app/'],
    [null, '/'],
    ['/app/acme', '/'],
    [{}, '/'],
    [{ from: '/' }, '/'],
    [{ from: '/application' }, '/'],
  ])('%j is %s', (state, expected) => {
    expect(targetFrom(state)).toBe(expected)
  })
})
