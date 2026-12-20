import { vi } from 'vitest'

/** A JSON response, as the API sends one. */
export const json = (status: number, body: unknown = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Answer = () => Response | Promise<Response>

export interface RecordedCall {
  /** `METHOD /path`, below `/api/v1` (query string left out). */
  readonly key: string
  readonly url: string
  readonly headers: Headers
  /** The parsed JSON body, or undefined. */
  readonly body: unknown
}

/**
 * A fake `fetch` that answers by route. `on('POST /auth/sign-in', answer, …)` registers answers for
 * a route: they are used in order and the last one repeats. A route nobody registered answers 500
 * with "unhandled …", so a missing answer shows up as a visible failure and not as a hang.
 */
export function createFakeApi() {
  const answers = new Map<string, Answer[]>()
  const calls: RecordedCall[] = []

  const fetchFake = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    const path = url.replace(/^\/api\/v1/, '').split('?')[0]
    const key = `${init?.method ?? 'GET'} ${path}`
    const rawBody = typeof init?.body === 'string' ? init.body : undefined
    calls.push({
      key,
      url,
      headers: new Headers(init?.headers),
      body: rawBody === undefined ? undefined : (JSON.parse(rawBody) as unknown),
    })
    const queue = answers.get(key)
    const answer = queue && queue.length > 1 ? queue.shift() : queue?.[0]
    return answer ? answer() : json(500, { statusCode: 500, message: `unhandled ${key}` })
  })

  return {
    fetch: fetchFake,
    calls,
    on(key: string, ...next: Answer[]) {
      answers.set(key, next)
      return this
    },
    callsTo: (key: string) => calls.filter((call) => call.key === key),
  }
}

export type FakeApi = ReturnType<typeof createFakeApi>

/** The visitor has no session: the session check is 401 and so is the one refresh that follows it. */
export function signedOut(fake: FakeApi): FakeApi {
  return fake.on('GET /auth/session', () => json(401, { statusCode: 401, message: 'Unauthorized' })).on('POST /auth/refresh', () =>
    json(401, { statusCode: 401, message: 'Unauthorized' }),
  )
}

/** The visitor is a member of the organization at `slug`: its context route answers 200 (what `RequireMembership` asks). */
export function inOrganization(
  fake: FakeApi,
  kind: 'staff' | 'customer',
  slug: string,
  options: { name?: string; role?: string } = {},
): FakeApi {
  const area = kind === 'staff' ? 'app' : 'portal'
  const role = options.role ?? (kind === 'staff' ? 'admin' : 'customer')
  // A staff member's queue is empty unless a test says otherwise.
  if (kind === 'staff') fake.on(`GET /app/${slug}/tickets`, () => json(200, { items: [], nextCursor: null }))
  // A customer's request list is empty unless a test says otherwise.
  if (kind === 'customer') fake.on(`GET /portal/${slug}/tickets`, () => json(200, { items: [], nextCursor: null }))
  return fake.on(`GET /${area}/${slug}/context`, () =>
    json(200, { organization: { id: `org-${slug}`, name: options.name ?? 'Acme Support', slug }, role }),
  )
}

/** The visitor has a session. */
export function signedIn(fake: FakeApi, userId = 'user-1', csrfToken = 'csrf-1'): FakeApi {
  return fake.on('GET /auth/session', () => json(200, { user: { id: userId }, csrfToken }))
}
