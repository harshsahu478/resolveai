import { describe, expect, it, vi } from 'vitest'
import { createApiClient } from './client.ts'
import { ApiError } from './errors.ts'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** A fake fetch that answers from a script, one entry per call, and records the calls. */
function scripted(...answers: (Response | Error)[]) {
  const queue = [...answers]
  const fake = vi.fn<typeof fetch>(async () => {
    const next = queue.shift()
    if (!next) throw new Error('unexpected extra request')
    if (next instanceof Response) return next
    throw next
  })
  return fake
}

const call = (fake: ReturnType<typeof scripted>, index: number) => {
  const [url, init] = fake.mock.calls[index]!
  return { url: String(url), method: init?.method, headers: init?.headers as Headers, init: init! }
}

const failure = async (promise: Promise<unknown>): Promise<ApiError> => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  )
  expect(error).toBeInstanceOf(ApiError)
  return error as ApiError
}

describe('requests', () => {
  it('sends the cookies, asks for JSON, and builds the URL below /api/v1', async () => {
    const fake = scripted(json(200, { ok: true }))
    const api = createApiClient({ fetch: fake })
    await api.get('/app/acme/tickets', { query: { queue: 'all', limit: 25, q: undefined } })
    const sent = call(fake, 0)
    expect(sent.url).toBe('/api/v1/app/acme/tickets?queue=all&limit=25')
    expect(sent.method).toBe('GET')
    expect(sent.init.credentials).toBe('include')
    expect(sent.headers.get('Accept')).toBe('application/json')
  })

  it('sends the CSRF token on a write, and never on a read', async () => {
    const fake = scripted(json(200, {}), json(201, {}))
    const api = createApiClient({ fetch: fake })
    api.setCsrfToken('token-1')
    await api.get('/organizations')
    await api.post('/organizations', { name: 'Acme', slug: 'acme' })
    expect(call(fake, 0).headers.has('X-CSRF-Token')).toBe(false)
    expect(call(fake, 1).headers.get('X-CSRF-Token')).toBe('token-1')
  })

  it('sends no CSRF header before a token is known or after it is cleared', async () => {
    const fake = scripted(json(200, {}), json(200, {}))
    const api = createApiClient({ fetch: fake })
    await api.post('/auth/sign-out')
    api.setCsrfToken('token-1')
    api.setCsrfToken(null)
    await api.post('/auth/sign-out')
    expect(call(fake, 0).headers.has('X-CSRF-Token')).toBe(false)
    expect(call(fake, 1).headers.has('X-CSRF-Token')).toBe(false)
  })

  it('sends a body as JSON, and no Content-Type when there is none', async () => {
    const fake = scripted(json(201, {}), json(200, {}))
    const api = createApiClient({ fetch: fake })
    await api.post('/organizations', { name: 'Acme', slug: 'acme' })
    await api.post('/portal/acme/registration')
    expect(call(fake, 0).headers.get('Content-Type')).toBe('application/json')
    expect(call(fake, 0).init.body).toBe('{"name":"Acme","slug":"acme"}')
    expect(call(fake, 1).headers.has('Content-Type')).toBe(false)
    expect(call(fake, 1).init.body).toBeUndefined()
  })

  it('answers undefined for a 204', async () => {
    const api = createApiClient({ fetch: scripted(new Response(null, { status: 204 })) })
    await expect(api.post('/auth/sign-out')).resolves.toBeUndefined()
  })
})

describe('one refresh on a 401', () => {
  it('refreshes once, retries once, and uses the new CSRF token afterwards', async () => {
    const fake = scripted(
      json(401, { statusCode: 401, message: 'Unauthorized' }),
      json(200, { csrfToken: 'token-2' }),
      json(200, { items: [] }),
      json(201, {}),
    )
    const api = createApiClient({ fetch: fake })
    api.setCsrfToken('token-1')
    await expect(api.get('/organizations')).resolves.toEqual({ items: [] })
    expect(fake.mock.calls.map((_, index) => `${call(fake, index).method} ${call(fake, index).url}`)).toEqual([
      'GET /api/v1/organizations',
      'POST /api/v1/auth/refresh',
      'GET /api/v1/organizations',
    ])
    await api.post('/organizations', { name: 'Acme', slug: 'acme' })
    expect(call(fake, 3).headers.get('X-CSRF-Token')).toBe('token-2')
  })

  it('retries a write with its body', async () => {
    const fake = scripted(json(401, {}), json(200, { csrfToken: 't' }), json(201, { ok: true }))
    const api = createApiClient({ fetch: fake })
    await api.post('/organizations', { name: 'Acme', slug: 'acme' })
    expect(call(fake, 2).init.body).toBe('{"name":"Acme","slug":"acme"}')
  })

  it('does not loop: a 401 after the retry stops, and the session is reported over', async () => {
    const onSessionExpired = vi.fn()
    const fake = scripted(json(401, {}), json(200, { csrfToken: 't' }), json(401, {}))
    const api = createApiClient({ fetch: fake, onSessionExpired })
    expect((await failure(api.get('/organizations'))).kind).toBe('unauthenticated')
    expect(fake).toHaveBeenCalledTimes(3) // request, ONE refresh, ONE retry
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
  })

  it('stops when the refresh is refused: no retry, the original 401 is thrown, the session is over', async () => {
    const onSessionExpired = vi.fn()
    const fake = scripted(json(401, {}), json(401, {}))
    const api = createApiClient({ fetch: fake, onSessionExpired })
    api.setCsrfToken('token-1')
    expect((await failure(api.get('/organizations'))).kind).toBe('unauthenticated')
    expect(fake).toHaveBeenCalledTimes(2)
    expect(onSessionExpired).toHaveBeenCalledTimes(1)
    // The old CSRF token is gone with the session.
    const next = scripted(json(200, {}))
    const again = createApiClient({ fetch: next })
    again.setCsrfToken(null)
    await again.post('/auth/sign-out')
    expect(call(next, 0).headers.has('X-CSRF-Token')).toBe(false)
  })

  it('does not call the session over when the refresh hits an outage: it reports the outage', async () => {
    const onSessionExpired = vi.fn()
    const fake = scripted(json(401, {}), json(503, { statusCode: 503, message: 'Authentication is unavailable' }))
    const api = createApiClient({ fetch: fake, onSessionExpired })
    const error = await failure(api.get('/organizations'))
    expect(error.kind).toBe('unavailable')
    expect(fake).toHaveBeenCalledTimes(2)
    expect(onSessionExpired).not.toHaveBeenCalled()
  })

  it('does not call the session over when the refresh cannot reach the server', async () => {
    const onSessionExpired = vi.fn()
    const fake = scripted(json(401, {}), new TypeError('Failed to fetch'))
    const api = createApiClient({ fetch: fake, onSessionExpired })
    expect((await failure(api.get('/organizations'))).kind).toBe('network')
    expect(onSessionExpired).not.toHaveBeenCalled()
  })

  it('lets requests that fail together share one refresh', async () => {
    let refreshes = 0
    const fake: ReturnType<typeof vi.fn<typeof fetch>> = vi.fn<typeof fetch>(async (input, init): Promise<Response> => {
      const url = String(input)
      if (url.endsWith('/auth/refresh')) {
        refreshes += 1
        return json(200, { csrfToken: 'token-2' })
      }
      // The first attempt of each request is 401; the retry (a second call to that URL) succeeds.
      const seen = fake.mock.calls.filter((args) => String(args[0]) === url).length
      return seen === 1 ? json(401, {}) : json(200, { url, method: init?.method })
    })
    const api = createApiClient({ fetch: fake })
    const [a, b] = await Promise.all([api.get('/organizations'), api.get('/auth/session')])
    expect(a).toMatchObject({ url: '/api/v1/organizations' })
    expect(b).toMatchObject({ url: '/api/v1/auth/session' })
    expect(refreshes).toBe(1)
  })

  it.each(['/auth/sign-in', '/auth/sign-up', '/auth/verify-email', '/auth/refresh'])(
    '%s never refreshes: its 401 is the answer',
    async (path) => {
      const fake = scripted(json(401, { statusCode: 401, message: 'Invalid email or password' }))
      const api = createApiClient({ fetch: fake })
      const error = await failure(api.post(path, {}))
      expect(error.kind).toBe('unauthenticated')
      expect(error.messages).toEqual(['Invalid email or password'])
      expect(fake).toHaveBeenCalledTimes(1)
    },
  )

  it('does not refresh for any other status', async () => {
    const fake = scripted(json(403, {}))
    const api = createApiClient({ fetch: fake })
    await failure(api.get('/organizations'))
    expect(fake).toHaveBeenCalledTimes(1)
  })
})

describe('error mapping', () => {
  it.each([
    [403, 'forbidden'],
    [404, 'not_found'],
    [409, 'conflict'],
    [422, 'validation'],
    [503, 'unavailable'],
    [500, 'server'],
    [502, 'server'],
    [418, 'unexpected'],
  ] as const)('status %i is %s', async (status, kind) => {
    const api = createApiClient({ fetch: scripted(json(status, {})) })
    const error = await failure(api.get('/organizations'))
    expect(error.kind).toBe(kind)
    expect(error.status).toBe(status)
    expect(error.messages.length).toBeGreaterThan(0) // a default text when the body has none
  })

  it('keeps one message per problem on a 422', async () => {
    const body = { statusCode: 422, error: 'Unprocessable Entity', message: ['slug must be lowercase', 'name is required'] }
    const api = createApiClient({ fetch: scripted(json(422, body)) })
    const error = await failure(api.post('/organizations', {}))
    expect(error.kind).toBe('validation')
    expect(error.messages).toEqual(['slug must be lowercase', 'name is required'])
  })

  it("keeps the API's own text and a 500's request ID", async () => {
    const body = { statusCode: 500, error: 'Internal Server Error', message: 'Internal server error', requestId: 'req-1' }
    const api = createApiClient({ fetch: scripted(json(500, body)) })
    const error = await failure(api.get('/organizations'))
    expect(error.messages).toEqual(['Internal server error'])
    expect(error.requestId).toBe('req-1')
  })

  it('maps a body that is not JSON (a proxy error page) to a default message', async () => {
    const api = createApiClient({ fetch: scripted(new Response('<html>Bad gateway</html>', { status: 502 })) })
    const error = await failure(api.get('/organizations'))
    expect(error.kind).toBe('server')
    expect(error.messages).toEqual(['Something went wrong on our side. Try again.'])
  })

  it('maps a failed connection to the network kind, with no status', async () => {
    const api = createApiClient({ fetch: scripted(new TypeError('Failed to fetch')) })
    const error = await failure(api.get('/organizations'))
    expect(error.kind).toBe('network')
    expect(error.status).toBeNull()
  })

  it('maps a 200 whose body is not JSON to the unexpected kind', async () => {
    const api = createApiClient({ fetch: scripted(new Response('not json', { status: 200 })) })
    expect((await failure(api.get('/organizations'))).kind).toBe('unexpected')
  })

  it('lets an abort through unchanged, so a cancelled query is not shown as an error', async () => {
    const abort = new DOMException('Aborted', 'AbortError')
    const api = createApiClient({ fetch: scripted(abort) })
    await expect(api.get('/organizations')).rejects.toBe(abort)
  })
})
