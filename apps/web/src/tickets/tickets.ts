// The staff queue's server state (FE-5; PRD TKT-3, TKT-4, TKT-5).
//
// Keys: `['org', slug, 'tickets', 'list', filters]`. The slug leads every key and `RequireMembership`
// drops `['org', slug]` when the user leaves an organization; the `'list'` segment keeps FE-6's
// detail keys apart from these. The cursor is an opaque string: stored and passed on, never read.
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { StaffTicketCommandResult, StaffTicketPage, StaffTicketSummary } from '@resolveai/validation'
import { useApi } from '../api/api-context.ts'
import { ApiError } from '../api/errors.ts'
import type { QueueFilters } from './queue-filters.ts'

export const ticketsKey = (slug: string) => ['org', slug, 'tickets'] as const
export const ticketListKey = (slug: string, filters: QueueFilters) =>
  [...ticketsKey(slug), 'list', { queue: filters.queue, status: filters.status ?? null, q: filters.q }] as const

export function useTicketQueue(slug: string, filters: QueueFilters) {
  const api = useApi()
  return useInfiniteQuery({
    queryKey: ticketListKey(slug, filters),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.get<StaffTicketPage>(`/app/${encodeURIComponent(slug)}/tickets`, {
        query: { queue: filters.queue, status: filters.status, q: filters.q || undefined, cursor: pageParam },
        signal,
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // While a changed filter loads, the rows on screen stay, but only the same organization's:
    // another slug's tickets are never carried over.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === slug ? previous : undefined),
  })
}

/**
 * Claim an unassigned ticket (TKT-4). On success the row in every cached list is updated from the
 * answer, so a claimed row stays where it is (with "You") instead of vanishing under the user's
 * focus, and every list is marked stale: the next time one is shown it is fetched again. A lost race
 * (403), a missing ticket (404) or a stale write (409) refetches what is on screen.
 */
export function useClaimTicket(slug: string) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ticketId: string) =>
      api.post<StaffTicketCommandResult>(`/app/${encodeURIComponent(slug)}/tickets/${encodeURIComponent(ticketId)}/claim`),
    onSuccess: ({ ticket }) => {
      queryClient.setQueriesData<InfiniteData<StaffTicketPage, string | undefined>>(
        { queryKey: [...ticketsKey(slug), 'list'] },
        (cached) =>
          cached && {
            ...cached,
            pages: cached.pages.map((page) => ({
              ...page,
              items: page.items.map(
                (row): StaffTicketSummary =>
                  row.id === ticket.id
                    ? {
                        ...row,
                        status: ticket.status,
                        escalated: ticket.escalated,
                        assignment: ticket.assignment,
                        assignee: ticket.assignee,
                        updatedAt: ticket.updatedAt,
                      }
                    : row,
              ),
            })),
          },
      )
      return queryClient.invalidateQueries({ queryKey: ticketsKey(slug), refetchType: 'none' })
    },
    onError: (error) => {
      if (error instanceof ApiError && ['forbidden', 'not_found', 'conflict'].includes(error.kind)) {
        return queryClient.invalidateQueries({ queryKey: ticketsKey(slug) })
      }
    },
  })
}
