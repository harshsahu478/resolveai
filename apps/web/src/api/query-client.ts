import { QueryClient } from '@tanstack/react-query'
import { ApiError } from './errors.ts'

const MAX_RETRIES = 2

/**
 * Only a failure that may pass by itself is retried: no connection, or a provider outage. A 401,
 * 403, 404, 409 or 422 gives the same answer again, and the API client has already done its one
 * session refresh, so retrying would only repeat the request.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_RETRIES) return false
  return error instanceof ApiError && (error.kind === 'network' || error.kind === 'unavailable')
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, staleTime: 30_000, refetchOnWindowFocus: false },
      // A write is never repeated automatically: a double submit would store two messages (the
      // reply and note routes have no idempotency key in R1-A). Forms disable their button while
      // a request is in flight instead.
      mutations: { retry: false },
    },
  })
}
