import type { QueryClient } from '@tanstack/react-query'
import { endSession } from '../auth/session.ts'
import { type ApiClient, createApiClient } from './client.ts'

/**
 * Builds the app's API client. When the client decides the session is over (the refresh was refused,
 * or the retry was 401 again) the signed-in state and every cached answer are dropped, and the route
 * guard sends the user to sign-in. `fetchImpl` is for tests.
 */
export function createAppApi(queryClient: QueryClient, fetchImpl?: typeof fetch): ApiClient {
  return createApiClient({
    fetch: fetchImpl,
    onSessionExpired: () => {
      endSession(queryClient)
    },
  })
}
