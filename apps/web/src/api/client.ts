// The one way the web app talks to the API (ARCHITECTURE §3, §6.3, §11.3).
//
// - Every request carries the session cookies (`credentials: 'include'`). The cookies are HttpOnly:
//   this code never sees a token, only the CSRF token the API returns in a response body.
// - A state-changing request (anything but GET) sends that token in `X-CSRF-Token`. The browser adds
//   the `Origin` header itself; the API compares it with WEB_ORIGIN. A GET never sends the token.
// - A 401 on an ordinary request triggers ONE refresh (`POST /auth/refresh`) and ONE retry. Several
//   requests that fail together share the same refresh. The retry never refreshes again, and the
//   auth endpoints themselves never refresh, so there is no loop.
// - Every failure becomes an `ApiError` with a `kind` (see errors.ts).
//
// The CSRF token lives in memory only: not in localStorage, not in a cookie. After a reload the app
// asks `GET /auth/session` for a fresh one.
import { ApiError, kindForStatus, messagesFromBody } from './errors.ts'

/** Paths (below the base URL) whose 401 means "wrong input", not "your session expired". */
const NO_REFRESH_PATHS = ['/auth/sign-in', '/auth/sign-up', '/auth/verify-email', '/auth/refresh']

export interface ApiClientOptions {
  /** Defaults to the global `fetch`; tests pass a fake. */
  readonly fetch?: typeof fetch
  /** Defaults to `/api/v1`: the same origin in every environment (topology A). */
  readonly baseUrl?: string
  /** Called when the session is definitely over (the refresh was refused, or the retry was 401 again). */
  readonly onSessionExpired?: () => void
}

export interface RequestOptions {
  readonly query?: Readonly<Record<string, string | number | undefined>>
  readonly signal?: AbortSignal
}

export interface ApiClient {
  get<T>(path: string, options?: RequestOptions): Promise<T>
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T>
  /** Set from the body of sign-in, refresh and `GET /auth/session`; `null` on sign-out. */
  setCsrfToken(token: string | null): void
}

type Method = 'GET' | 'POST'
type RefreshOutcome = 'refreshed' | 'rejected' | ApiError

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = options.baseUrl ?? '/api/v1'
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  let csrfToken: string | null = null
  let refreshing: Promise<RefreshOutcome> | null = null

  function urlFor(path: string, query: RequestOptions['query']): string {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) params.set(key, String(value))
    }
    const text = params.toString()
    return `${baseUrl}${path}${text ? `?${text}` : ''}`
  }

  async function send(method: Method, path: string, body: unknown, requestOptions: RequestOptions): Promise<Response> {
    const headers = new Headers({ Accept: 'application/json' })
    if (body !== undefined) headers.set('Content-Type', 'application/json')
    if (method !== 'GET' && csrfToken) headers.set('X-CSRF-Token', csrfToken)
    try {
      return await doFetch(urlFor(path, requestOptions.query), {
        method,
        headers,
        credentials: 'include',
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: requestOptions.signal,
      })
    } catch (error) {
      // Matched by name: a DOMException from another realm (a test, an iframe) is not `instanceof` ours.
      if ((error as { name?: unknown } | null)?.name === 'AbortError') throw error
      throw new ApiError({ kind: 'network', status: null })
    }
  }

  async function failureOf(response: Response): Promise<ApiError> {
    const body: unknown = await response.json().catch(() => null)
    const { messages, requestId } = messagesFromBody(body)
    return new ApiError({ kind: kindForStatus(response.status), status: response.status, messages, requestId })
  }

  async function readBody<T>(response: Response): Promise<T> {
    if (!response.ok) throw await failureOf(response)
    if (response.status === 204) return undefined as T
    try {
      return (await response.json()) as T
    } catch {
      throw new ApiError({ kind: 'unexpected', status: response.status })
    }
  }

  /** One refresh at a time: requests that fail together wait for the same answer. */
  function refreshSession(): Promise<RefreshOutcome> {
    refreshing ??= (async (): Promise<RefreshOutcome> => {
      try {
        const response = await send('POST', '/auth/refresh', undefined, {})
        if (response.ok) {
          const body = (await response.json().catch(() => null)) as { csrfToken?: unknown } | null
          if (typeof body?.csrfToken === 'string') {
            csrfToken = body.csrfToken
            return 'refreshed'
          }
          return new ApiError({ kind: 'unexpected', status: response.status })
        }
        // 401 or 403: the refresh cookie is missing, expired or revoked. Anything else (a provider
        // outage, a server error) says nothing about the session, so it is reported as it is.
        if (response.status === 401 || response.status === 403) return 'rejected'
        return await failureOf(response)
      } catch (error) {
        return error instanceof ApiError ? error : new ApiError({ kind: 'network', status: null })
      } finally {
        refreshing = null
      }
    })()
    return refreshing
  }

  function sessionEnded(): void {
    csrfToken = null
    options.onSessionExpired?.()
  }

  async function request<T>(method: Method, path: string, body: unknown, requestOptions: RequestOptions): Promise<T> {
    let response = await send(method, path, body, requestOptions)
    if (response.status === 401 && !NO_REFRESH_PATHS.includes(path)) {
      const outcome = await refreshSession()
      if (outcome === 'refreshed') {
        response = await send(method, path, body, requestOptions) // the one retry: it never refreshes again
        if (response.status === 401) sessionEnded()
      } else if (outcome === 'rejected') {
        sessionEnded()
      } else {
        throw outcome
      }
    }
    return readBody<T>(response)
  }

  return {
    get: (path, requestOptions = {}) => request('GET', path, undefined, requestOptions),
    post: (path, body, requestOptions = {}) => request('POST', path, body, requestOptions),
    setCsrfToken(token) {
      csrfToken = token
    },
  }
}
