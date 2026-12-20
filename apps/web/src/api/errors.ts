// What the API client throws (ARCHITECTURE §6.1: 401 not signed in, 403 forbidden, 404 not found
// or not yours, 409 conflict, 422 invalid input or transition, 503 provider outage).
//
// Screens branch on `kind`, never on a raw status number, and show `messages` (the API's own text,
// which carries no secret) or a default. A 404 never says whether the thing exists for someone
// else (TEN-7), and the client does not try to find out.

export type ApiErrorKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'unavailable'
  | 'server'
  | 'network'
  | 'unexpected'

const DEFAULT_MESSAGE: Record<ApiErrorKind, string> = {
  unauthenticated: 'You need to sign in.',
  forbidden: 'You are not allowed to do that.',
  not_found: 'That could not be found.',
  conflict: 'That conflicts with the current state. Reload and try again.',
  validation: 'Some of what you entered is not valid.',
  unavailable: 'The service is temporarily unavailable. Try again shortly.',
  server: 'Something went wrong on our side. Try again.',
  network: 'Could not reach the server. Check your connection.',
  unexpected: 'Something unexpected happened.',
}

export function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return 'unauthenticated'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 422) return 'validation'
  if (status === 503) return 'unavailable'
  if (status >= 500) return 'server'
  return 'unexpected'
}

export interface ApiErrorInit {
  readonly kind: ApiErrorKind
  /** The HTTP status, or null when no response arrived. */
  readonly status: number | null
  /** One entry per problem; never empty. */
  readonly messages?: readonly string[]
  /** Present on a 500: lets a user's report be matched to a server log line. */
  readonly requestId?: string
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly status: number | null
  readonly messages: readonly string[]
  readonly requestId: string | undefined

  constructor(init: ApiErrorInit) {
    const messages = init.messages && init.messages.length > 0 ? init.messages : [DEFAULT_MESSAGE[init.kind]]
    super(messages.join(' '))
    this.name = 'ApiError'
    this.kind = init.kind
    this.status = init.status
    this.messages = messages
    this.requestId = init.requestId
  }
}

/** Reads Nest's error body, `{ statusCode, message: string | string[], error }`, defensively. */
export function messagesFromBody(body: unknown): { messages: string[]; requestId: string | undefined } {
  if (typeof body !== 'object' || body === null) return { messages: [], requestId: undefined }
  const record = body as Record<string, unknown>
  const raw = record.message
  const messages = (Array.isArray(raw) ? raw : [raw]).filter(
    (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
  )
  const requestId = typeof record.requestId === 'string' ? record.requestId : undefined
  return { messages, requestId }
}
