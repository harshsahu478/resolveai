import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const joined = (status: number) => () =>
  json(status, { organization: { id: 'org-acme', name: 'Acme', slug: 'acme' }, role: 'customer' })

async function open(fake = signedIn(createFakeApi())) {
  const rendered = renderApp('/organizations/join', fake)
  const address = await screen.findByLabelText('Portal address')
  return { ...rendered, fake, address }
}

describe('join a customer portal', () => {
  it.each([
    ['a bare slug', 'acme'],
    ['a pasted address', 'https://support.example/portal/acme/'],
    ['a pasted path', '/portal/acme'],
  ])('joins with %s (201), sends no body, and opens the portal', async (_name, typed) => {
    const fake = inOrganization(signedIn(createFakeApi(), 'user-1', 'csrf-3'), 'customer', 'acme', { name: 'Acme' }).on(
      'POST /portal/acme/registration',
      joined(201),
    )
    const { user, router, address } = await open(fake)
    await user.type(address, typed)
    await user.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('heading', { name: 'Customer portal' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/portal/acme')
    const call = fake.callsTo('POST /portal/acme/registration')[0]!
    expect(call.body).toBeUndefined()
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-3')
  })

  it('treats 200 (already a customer) the same as 201', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'customer', 'acme').on('POST /portal/acme/registration', joined(200))
    const { user, address } = await open(fake)
    await user.type(address, 'acme')
    await user.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('heading', { name: 'Customer portal' })).toBeInTheDocument()
  })

  it('invalidates the organization list after joining', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'customer', 'acme').on('POST /portal/acme/registration', joined(201))
    const { user, queryClient, address } = await open(fake)
    queryClient.setQueryData(['organizations'], [])
    await user.type(address, 'acme')
    await user.click(screen.getByRole('button', { name: 'Join' }))
    await screen.findByRole('heading', { name: 'Customer portal' })
    expect(queryClient.getQueryState(['organizations'])?.isInvalidated).toBe(true)
  })

  it.each([['Bad Slug'], ['ab'], ['-acme'], ['']])('validates %j with the shared schema before sending', async (typed) => {
    const { user, fake, address } = await open()
    if (typed) await user.type(address, typed)
    await user.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByText(/.+/, { selector: '#join-address-error' })).toBeInTheDocument()
    expect(fake.calls.some((call) => call.key.startsWith('POST /portal'))).toBe(false)
  })

  it('says only that no organization has that address on a 404', async () => {
    const fake = signedIn(createFakeApi()).on('POST /portal/nope/registration', () => json(404, { statusCode: 404, message: 'Not Found' }))
    const { user, address } = await open(fake)
    await user.type(address, 'nope')
    await user.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No organization has that address')
  })

  it('on a 409 says the user is staff there and links to the workspace', async () => {
    const fake = signedIn(createFakeApi()).on('POST /portal/acme/registration', () => json(409, { statusCode: 409, message: 'staff' }))
    const { user, address } = await open(fake)
    await user.type(address, 'acme')
    await user.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByText('You are already a staff member of this organization.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open its workspace' })).toHaveAttribute('href', '/app/acme')
  })

  it('on a 403 shows a plain refusal', async () => {
    const fake = signedIn(createFakeApi()).on('POST /portal/acme/registration', () => json(403, { statusCode: 403, message: 'no' }))
    const { user, address } = await open(fake)
    await user.type(address, 'acme')
    await user.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You cannot join this organization')
  })

  it.each([
    ['a 503', () => json(503, { statusCode: 503, message: 'down' }), 'Joining is temporarily unavailable'],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch')), 'Could not reach the server'],
  ])('shows %s as an alert and allows another try', async (_name, failure, text) => {
    const fake = signedIn(createFakeApi()).on('POST /portal/acme/registration', failure)
    const { user, address } = await open(fake)
    await user.type(address, 'acme')
    await user.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled()
  })

  it('sends one request on a double click', async () => {
    let release = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(joined(201)())
    })
    const fake = inOrganization(signedIn(createFakeApi()), 'customer', 'acme').on('POST /portal/acme/registration', () => pending)
    const { user, address } = await open(fake)
    await user.type(address, 'acme')
    await user.dblClick(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByRole('button', { name: 'Joining…' })).toBeDisabled()
    expect(fake.callsTo('POST /portal/acme/registration')).toHaveLength(1)
    release()
    await screen.findByRole('heading', { name: 'Customer portal' })
  })
})
