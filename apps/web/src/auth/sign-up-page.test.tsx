import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeApi, json, signedOut } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const PASSWORD = 'a-long-new-passphrase'
const ACCEPTED = () => json(202, { status: 'verification_sent' })

async function openSignUp(fake = signedOut(createFakeApi())) {
  const view = renderApp('/sign-up', fake)
  await screen.findByRole('heading', { name: 'Create an account' })
  return { ...view, fake }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the sign-up form', () => {
  it('has labelled fields with new-password autocomplete and a hint tied to the password', async () => {
    await openSignUp()
    expect(screen.getByLabelText('Email')).toHaveAttribute('autocomplete', 'email')
    const password = screen.getByLabelText('Password')
    expect(password).toHaveAttribute('autocomplete', 'new-password')
    expect(password).toHaveAttribute('type', 'password')
    expect(password).toHaveAccessibleDescription('At least 8 characters.')
    expect(document.title).toBe('Create an account · ResolveAI')
  })

  it('checks the email and the password rules before sending anything', async () => {
    const { user, fake } = await openSignUp()
    await user.type(screen.getByLabelText('Email'), 'not-an-email')
    await user.type(screen.getByLabelText('Password'), 'short')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument()
    expect(screen.getByText('Must be at least 8 characters')).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/sign-up')).toHaveLength(0)
  })

  it('rejects a password longer than 72 bytes (bcrypt), counting bytes and not characters', async () => {
    const { user, fake } = await openSignUp()
    await user.type(screen.getByLabelText('Email'), 'ana@example.com')
    // 40 two-byte characters is 80 bytes but only 40 characters.
    await user.type(screen.getByLabelText('Password'), 'é'.repeat(40))
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByText('Must be at most 72 bytes')).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/sign-up')).toHaveLength(0)
  })

  it('sends the normalised email and the password, then shows the neutral "check your email" screen without the password', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-up', ACCEPTED)
    const { user } = await openSignUp(fake)
    await user.type(screen.getByLabelText('Email'), '  Ana@Example.com ')
    await user.type(screen.getByLabelText('Password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/sign-up')[0]!.body).toEqual({ email: 'ana@example.com', password: PASSWORD })
    // It promises nothing about this address: the API answers the same for an already registered one.
    expect(screen.getByText(/can be registered, a confirmation link is on its way/)).toHaveTextContent('ana@example.com')
    expect(document.body).not.toHaveTextContent(PASSWORD)
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/sign-in')
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
  })

  it.each([
    [
      'an auth outage (503)',
      () => json(503, { statusCode: 503, message: 'Authentication is not available' }),
      'Sign-up is temporarily unavailable. Try again shortly.',
    ],
    [
      'a network failure',
      () => Promise.reject(new TypeError('Failed to fetch')),
      'Could not reach the server. Check your connection and try again.',
    ],
    [
      'a 422 from the API',
      () => json(422, { statusCode: 422, error: 'Unprocessable Entity', message: ['Must be at least 8 characters'] }),
      'Must be at least 8 characters',
    ],
  ])('%s shows a message and lets the user try again', async (_name, answer, text) => {
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-up', answer, ACCEPTED)
    const { user } = await openSignUp(fake)
    await user.type(screen.getByLabelText('Email'), 'ana@example.com')
    await user.type(screen.getByLabelText('Password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument()
  })

  it('a double click sends one request', async () => {
    let release: () => void = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(ACCEPTED())
    })
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-up', () => pending)
    const { user } = await openSignUp(fake)
    await user.type(screen.getByLabelText('Email'), 'ana@example.com')
    await user.type(screen.getByLabelText('Password'), PASSWORD)
    await user.dblClick(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('button', { name: 'Creating account…' })).toBeDisabled()
    expect(fake.callsTo('POST /auth/sign-up')).toHaveLength(1)
    release()
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/sign-up')).toHaveLength(1)
  })

  it('never puts the password in a URL or the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    )
    const fake = signedOut(createFakeApi()).on('POST /auth/sign-up', ACCEPTED)
    const { user } = await openSignUp(fake)
    await user.type(screen.getByLabelText('Email'), 'ana@example.com')
    await user.type(screen.getByLabelText('Password'), PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    await screen.findByRole('heading', { name: 'Check your email' })
    for (const call of fake.calls) expect(call.url).not.toContain(PASSWORD)
    expect(window.location.href).not.toContain(PASSWORD)
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain(PASSWORD)
  })
})
