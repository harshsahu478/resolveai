import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createFakeApi, inOrganization, json, signedIn } from '../test/fake-api.ts'
import { renderApp } from '../test/render-app.tsx'

const created = (slug: string, name: string) => () => json(201, { organization: { id: 'org-1', name, slug }, role: 'admin' })

async function open(fake = signedIn(createFakeApi())) {
  const rendered = renderApp('/organizations/new', fake)
  const name = await screen.findByLabelText('Organization name')
  return { ...rendered, fake, name, slug: screen.getByLabelText('Address') as HTMLInputElement }
}

describe('create an organization', () => {
  it('suggests the slug from the name until the user edits the slug', async () => {
    const { user, name, slug } = await open()
    await user.type(name, 'Acme Support')
    expect(slug.value).toBe('acme-support')
    await user.clear(slug)
    await user.type(slug, 'my-own')
    await user.type(name, ' Team')
    expect(slug.value).toBe('my-own')
  })

  it('creates the organization, sends exactly name and slug with the CSRF token, and opens its workspace', async () => {
    const fake = inOrganization(signedIn(createFakeApi(), 'user-1', 'csrf-9'), 'staff', 'acme-support', { name: 'Acme Support' }).on(
      'POST /organizations',
      created('acme-support', 'Acme Support'),
    )
    const { user, router, name } = await open(fake)
    await user.type(name, 'Acme Support')
    await user.click(screen.getByRole('button', { name: 'Create organization' }))
    expect(await screen.findByRole('heading', { name: 'Staff workspace' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/app/acme-support')
    const call = fake.callsTo('POST /organizations')[0]!
    expect(call.body).toEqual({ name: 'Acme Support', slug: 'acme-support' })
    expect(call.headers.get('X-CSRF-Token')).toBe('csrf-9')
    expect(call.url).not.toContain('acme')
  })

  it('refreshes the organization list after creating', async () => {
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme-support')
      .on('POST /organizations', created('acme-support', 'Acme Support'))
      .on('GET /organizations', () => json(200, []))
    const { user, queryClient, name } = await open(fake)
    queryClient.setQueryData(['organizations'], [])
    await user.type(name, 'Acme Support')
    await user.click(screen.getByRole('button', { name: 'Create organization' }))
    await screen.findByRole('heading', { name: 'Staff workspace' })
    expect(queryClient.getQueryState(['organizations'])?.isInvalidated).toBe(true)
  })

  it('rejects a reserved slug, a bad slug and an empty name before sending anything', async () => {
    const { user, fake, name, slug } = await open()
    await user.click(screen.getByRole('button', { name: 'Create organization' }))
    expect(await screen.findByText('Required')).toBeInTheDocument()
    await user.type(name, 'Support Team')
    await user.clear(slug)
    await user.type(slug, 'support')
    await user.click(screen.getByRole('button', { name: 'Create organization' }))
    expect(await screen.findByText('This slug is reserved')).toBeInTheDocument()
    await user.clear(slug)
    await user.type(slug, 'Bad_Slug')
    await user.click(screen.getByRole('button', { name: 'Create organization' }))
    expect(await screen.findByText(/lowercase letters and digits, with single hyphens/i)).toBeInTheDocument()
    expect(fake.callsTo('POST /organizations')).toHaveLength(0)
  })

  it('shows a taken slug (409) as a field error and keeps what was typed', async () => {
    const fake = signedIn(createFakeApi()).on('POST /organizations', () => json(409, { statusCode: 409, message: 'That slug is already taken' }))
    const { user, name, slug } = await open(fake)
    await user.type(name, 'Acme Support')
    await user.click(screen.getByRole('button', { name: 'Create organization' }))
    expect(await screen.findByText('That slug is already taken. Choose another.')).toBeInTheDocument()
    expect(name).toHaveValue('Acme Support')
    expect(slug.value).toBe('acme-support')
    expect(slug).toHaveAttribute('aria-invalid', 'true')
  })

  it.each([
    ['a 422', () => json(422, { statusCode: 422, message: ['name is not valid'] }), 'name is not valid'],
    ['a 503', () => json(503, { statusCode: 503, message: 'down' }), 'temporarily unavailable'],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch')), 'Could not reach the server'],
  ])('shows %s as an alert and allows another try', async (_name, failure, text) => {
    const fake = signedIn(createFakeApi()).on('POST /organizations', failure)
    const { user, name } = await open(fake)
    await user.type(name, 'Acme Support')
    await user.click(screen.getByRole('button', { name: 'Create organization' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(screen.getByRole('button', { name: 'Create organization' })).toBeEnabled()
  })

  it('sends one request on a double click', async () => {
    let release = () => {}
    const pending = new Promise<Response>((resolve) => {
      release = () => resolve(created('acme-support', 'Acme Support')())
    })
    const fake = inOrganization(signedIn(createFakeApi()), 'staff', 'acme-support').on('POST /organizations', () => pending)
    const { user, name } = await open(fake)
    await user.type(name, 'Acme Support')
    await user.dblClick(screen.getByRole('button', { name: 'Create organization' }))
    expect(await screen.findByRole('button', { name: 'Creating…' })).toBeDisabled()
    expect(fake.callsTo('POST /organizations')).toHaveLength(1)
    release()
    await screen.findByRole('heading', { name: 'Staff workspace' })
  })

  it('sends a signed-out visitor to sign-in', async () => {
    const fake = createFakeApi()
      .on('GET /auth/session', () => json(401, {}))
      .on('POST /auth/refresh', () => json(401, {}))
    const { router } = renderApp('/organizations/new', fake)
    await screen.findByRole('heading', { name: 'Sign in' })
    expect(router.state.location.pathname).toBe('/sign-in')
  })
})
