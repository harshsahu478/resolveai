// Who is signed in, and how that changes (FE-3; ARCHITECTURE §6.3, §11.3).
//
// The session lives in memory only: the query below. The cookies are HttpOnly, so this code never
// sees a token. The CSRF token the API returns is handed to the API client and kept there; it is not
// in React state and not in any browser storage. After a reload `GET /auth/session` restores both.
// `null` means "signed out", which is an answer, not an error; only an outage or a network failure
// is an error (the guard then offers a retry instead of sending the user to sign-in).
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SessionResponse, SignInRequest, SignUpRequest, SignUpResponse } from '@resolveai/validation'
import { useNavigate } from 'react-router'
import { useApi } from '../api/api-context.ts'
import { ApiError } from '../api/errors.ts'

export const SESSION_KEY = ['session'] as const

export interface SessionUser {
  readonly userId: string
}

export function useSession() {
  const api = useApi()
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: async (): Promise<SessionUser | null> => {
      try {
        const session = await api.get<SessionResponse>('/auth/session')
        api.setCsrfToken(session.csrfToken)
        return { userId: session.user.id }
      } catch (error) {
        if (error instanceof ApiError && error.kind === 'unauthenticated') return null
        throw error
      }
    },
    staleTime: Infinity,
    gcTime: Infinity,
  })
}

/** Signed out: nothing cached from the signed-in user (tickets, organizations) may survive. */
export function endSession(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] })
  queryClient.setQueryData<SessionUser | null>(SESSION_KEY, null)
}

// `gcTime: 0` on the two mutations that carry a password: React Query keeps a mutation's variables
// for a few minutes after it settles unless told otherwise, and a password should not sit in memory
// that long.

export function useSignIn() {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    gcTime: 0,
    mutationFn: (body: SignInRequest) => api.post<SessionResponse>('/auth/sign-in', body),
    onSuccess: (session) => {
      api.setCsrfToken(session.csrfToken)
      queryClient.setQueryData<SessionUser | null>(SESSION_KEY, { userId: session.user.id })
    },
  })
}

export function useSignUp() {
  const api = useApi()
  return useMutation({
    gcTime: 0,
    mutationFn: (body: SignUpRequest) => api.post<SignUpResponse>('/auth/sign-up', body),
  })
}

export function useSignOut() {
  const api = useApi()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  return useMutation({
    mutationFn: () => api.post<void>('/auth/sign-out'),
    onSuccess: async () => {
      api.setCsrfToken(null)
      // Leave the signed-in pages first, so the route guard does not redirect to sign-in with this page remembered.
      await navigate('/', { replace: true, flushSync: true })
      endSession(queryClient)
    },
  })
}
