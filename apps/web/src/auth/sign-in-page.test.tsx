import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeApi, json, signedOut } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const PASSWORD = 'hunter2-correct-horse'
const OK = () => json(200, { user: { id: 'user-1' }, csrfToken: 'csrf-after-sign-in' })

async function openSignIn(fake = signedOut(createFakeApi())) {
  const view = renderApp('/sign-in', fake)
  await screen.findByRole('heading', { name: 'Sign in' })
  return { ...view, fake }
}

async function fill(user: Awaited<ReturnType<typeof openSignIn>>['user'], email = ' Ana@Example.com ', password = PASSWORD) {
  await user.type(screen.getByLabelText('Email'), email)
  await user.type(screen.getByLabelText('Password'), password)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the sign-in form', () => {
  it('has labelled fields with the right autocomplete, and a password that is hidden by default', async () => {
    await openSignIn()
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email')
    expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'email')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password')
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password')
    expect(document.title).toBe('Sign in · ResolveAI')
    // A form that posts, so a failed script load can never put the password in a URL.
    expect(document.querySelector('form')).toHaveAttribute('method', 'post')
  })

  it('shows and hides the password with a button that reports its state', async () => {
    const { user } = await openSignIn()
    const toggle = screen.getByRole('button', { name: 'Show password' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await user.click(toggle)
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await user.click(toggle)
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password')
  })

  it('shows field errors, sends nothing, and focuses the first invalid field', async () => {
    const { user, fake } = await openSignIn()
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    const email = screen.getByLabelText('Email')
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument()
    expect(screen.getByText('Required')).toBeInTheDocument()
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email).toHaveAccessibleDescription('Enter a valid email address')
    expect(email).toHaveFocus()
    expect(fake.callsTo('POST /auth/sign-in')).toHaveLength(0)
  })

  it('signs in: sends the trimmed, lowercased email and the password, then holds the session and the CSRF token', async () => {
    const fake = signedOut(createFakeApi())
      .on('POST /auth/sign-in', OK)
      .on('POST /auth/sign-out', () => new Response(null, { status: 204 }))
    const { user, router } = await openSignIn(fake)
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Signed in')).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/')
    expect(fake.callsTo('POST /auth/sign-in')[0]!.body).toEqual({ email: 'ana@example.com', password: PASSWORD })
    // The token from the sign-in answer is what the next write sends.
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(fake.callsTo('POST /auth/sign-out')).toHaveLength(1))
    expect(fake.callsTo('POST /auth/sign-out')[0]!.headers.get('X-CSRF-Token')).toBe('csrf-after-sign-in')
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it('submits with Enter', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-in', OK)
    const { user } = await openSignIn(fake)
    await user.type(screen.getByLabelText('Email'), 'ana@example.com')
    await user.type(screen.getByLabelText('Password'), `${PASSWORD}{Enter}`)
    expect(await screen.findByText('Signed in')).toBeInTheDocument()
  })

  it('wrong credentials: one message, the password is cleared, the email is kept', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-in', () =>
      json(401, { statusCode: 401, message: 'Invalid email or password' }),
    )
    const { user } = await openSignIn(fake)
    await fill(user, 'ana@example.com')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password.')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(screen.getByLabelText('Email')).toHaveValue('ana@example.com')
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    // The 401 of a sign-in is the answer: no refresh for it (the session check made the only one).
    expect(fake.callsTo('POST /auth/refresh')).toHaveLength(1)
  })

  it.each([
    [
      'an auth outage (503)',
      () => json(503, { statusCode: 503, message: 'Authentication is not available' }),
      'Sign-in is temporarily unavailable. Try again shortly.',
    ],
    [
      'a network failure',
      () => Promise.reject(new TypeError('Failed to fetch')),
      'Could not reach the server. Check your connection and try again.',
    ],
    ['a blocked request (403)', () => json(403, { statusCode: 403, message: 'Forbidden' }), 'Request blocked. Reload the page and try again.'],
  ])('%s shows a message and lets the user try again', async (_name, answer, text) => {
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-in', answer, OK)
    const { user } = await openSignIn(fake)
    await fill(user, 'ana@example.com')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Signed in')).toBeInTheDocument()
  })

  it('a 500 shows the reference number', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-in', () =>
      json(500, { statusCode: 500, error: 'Internal Server Error', message: 'Internal server error', requestId: 'req-42' }),
    )
    const { user } = await openSignIn(fake)
    await fill(user, 'ana@example.com')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Reference: req-42')
  })

  it('a double click sends one request, and the button is disabled with a busy label meanwhile', async () => {
    let release: () => void = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(OK())
    })
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-in', () => pending)
    const { user } = await openSignIn(fake)
    await fill(user, 'ana@example.com')
    await user.dblClick(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('button', { name: 'Signing in…' })).toBeDisabled()
    expect(fake.callsTo('POST /auth/sign-in')).toHaveLength(1)
    release()
    expect(await screen.findByText('Signed in')).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/sign-in')).toHaveLength(1)
  })

  it('never puts the password in a URL, the address bar or the console', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    )
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-in', () =>
      json(401, { statusCode: 401, message: 'Invalid email or password' }),
    )
    const { user, router } = await openSignIn(fake)
    await fill(user, 'ana@example.com')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByRole('alert')
    for (const call of fake.calls) expect(call.url).not.toContain(PASSWORD)
    const { pathname, search, hash } = router.state.location
    expect(`${pathname}${search}${hash}`).not.toContain(PASSWORD)
    expect(window.location.href).not.toContain(PASSWORD)
    for (const spy of consoleSpies) expect(JSON.stringify(spy.mock.calls)).not.toContain(PASSWORD)
    // Only the sign-in request body carries it.
    expect(fake.calls.filter((call) => JSON.stringify(call.body ?? '').includes(PASSWORD)).map((call) => call.key)).toEqual([
      'POST /auth/sign-in',
    ])
  })

  it('links to sign up and tells someone with an unconfirmed email what to do, without naming it as the cause', async () => {
    await openSignIn()
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/sign-up')
    expect(screen.getByText(/Haven't confirmed your email yet\?/)).toBeInTheDocument()
  })
})
