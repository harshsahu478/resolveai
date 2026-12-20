import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, json, signedOut } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const LINK = '/auth/verify-email?token_hash=hash-from-the-email&type=signup'
const VERIFIED = () => json(200, { status: 'verified' })

async function openLink(path = LINK, fake = signedOut(createFakeApi())) {
  const view = renderApp(path, fake)
  await screen.findByRole('heading')
  return { ...view, fake }
}

describe('the email confirmation page', () => {
  it('calls nothing when it opens, so a link scanner cannot use up the token', async () => {
    const { fake } = await openLink()
    expect(screen.getByRole('heading', { name: 'Confirm your email' })).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/verify-email')).toHaveLength(0)
  })

  it('removes the token from the address bar once it has read it', async () => {
    const { router } = await openLink()
    expect(router.state.location.pathname).toBe('/auth/verify-email')
    expect(router.state.location.search).toBe('')
    expect(router.state.location.hash).toBe('')
  })

  it('still sends the token it read when the user clicks, although the address bar no longer has it', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/verify-email', VERIFIED)
    const { user, router } = await openLink(LINK, fake)
    expect(router.state.location.search).toBe('')
    await user.click(screen.getByRole('button', { name: 'Confirm my email' }))
    expect(await screen.findByRole('heading', { name: 'Email confirmed' })).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/verify-email')).toHaveLength(1)
    expect(fake.callsTo('POST /auth/verify-email')[0]!.body).toEqual({ tokenHash: 'hash-from-the-email', type: 'signup' })
    expect(fake.callsTo('POST /auth/verify-email')[0]!.url).not.toContain('hash-from-the-email')
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/sign-in')
  })

  it('creates no session: the visitor is still signed out afterwards', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/verify-email', VERIFIED)
    const { user } = await openLink(LINK, fake)
    await user.click(screen.getByRole('button', { name: 'Confirm my email' }))
    await screen.findByRole('heading', { name: 'Email confirmed' })
    expect(screen.queryByText('Signed in')).not.toBeInTheDocument()
  })

  it('a link that was already used or has expired (422) gets a neutral explanation with ways forward', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/verify-email', () =>
      json(422, { statusCode: 422, error: 'Unprocessable Entity', message: 'The verification link is invalid or has expired' }),
    )
    const { user } = await openLink(LINK, fake)
    await user.click(screen.getByRole('button', { name: 'Confirm my email' }))
    expect(await screen.findByRole('heading', { name: "This link can't be used" })).toBeInTheDocument()
    expect(screen.getByText(/expired or was already used/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'sign in' })).toHaveAttribute('href', '/sign-in')
    expect(screen.getByRole('link', { name: 'start again from sign up' })).toHaveAttribute('href', '/sign-up')
  })

  it.each([
    [
      'an outage (503)',
      () => json(503, { statusCode: 503, message: 'Authentication is not available' }),
      'Confirming your email is temporarily unavailable. Try again shortly.',
    ],
    [
      'a network failure',
      () => Promise.reject(new TypeError('Failed to fetch')),
      'Could not reach the server. Check your connection and try again.',
    ],
  ])('%s keeps the token, shows a message, and a second click can still confirm', async (_name, answer, text) => {
    const fake = signedOut(createFakeApi()).on('POST /auth/verify-email', answer, VERIFIED)
    const { user } = await openLink(LINK, fake)
    await user.click(screen.getByRole('button', { name: 'Confirm my email' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    await user.click(screen.getByRole('button', { name: 'Confirm my email' }))
    expect(await screen.findByRole('heading', { name: 'Email confirmed' })).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/verify-email').map((call) => call.body)).toEqual([
      { tokenHash: 'hash-from-the-email', type: 'signup' },
      { tokenHash: 'hash-from-the-email', type: 'signup' },
    ])
  })

  it.each([
    ['no parameters', '/auth/verify-email'],
    ['no token', '/auth/verify-email?type=signup'],
    ['no type', '/auth/verify-email?token_hash=abc'],
    ['another link type', '/auth/verify-email?token_hash=abc&type=recovery'],
    ['an empty token', '/auth/verify-email?token_hash=&type=signup'],
  ])('%s: says the link is not valid and calls nothing', async (_name, path) => {
    const { fake } = await openLink(path)
    expect(screen.getByRole('heading', { name: "This link doesn't work" })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm my email' })).not.toBeInTheDocument()
    expect(fake.callsTo('POST /auth/verify-email')).toHaveLength(0)
  })

  it('a double click sends one request', async () => {
    let release: () => void = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(VERIFIED())
    })
    const fake = signedOut(createFakeApi()).on('POST /auth/verify-email', () => pending)
    const { user } = await openLink(LINK, fake)
    await user.dblClick(screen.getByRole('button', { name: 'Confirm my email' }))
    expect(await screen.findByRole('button', { name: 'Confirming…' })).toBeDisabled()
    expect(fake.callsTo('POST /auth/verify-email')).toHaveLength(1)
    release()
    expect(await screen.findByRole('heading', { name: 'Email confirmed' })).toBeInTheDocument()
    expect(fake.callsTo('POST /auth/verify-email')).toHaveLength(1)
  })

  it('keeps the token out of storage and of the page text', async () => {
    const fake = signedOut(createFakeApi()).on('POST /auth/verify-email', VERIFIED)
    const { user } = await openLink(LINK, fake)
    await user.click(screen.getByRole('button', { name: 'Confirm my email' }))
    await screen.findByRole('heading', { name: 'Email confirmed' })
    expect(localStorage).toHaveLength(0)
    expect(sessionStorage).toHaveLength(0)
    expect(document.body).not.toHaveTextContent('hash-from-the-email')
  })
})
