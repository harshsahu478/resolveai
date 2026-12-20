// The customer portal's server state (FE-7; PRD TKT-1, CUS-2, CUS-3).
//
// Keys: `['org', slug, 'portal', 'tickets', {status}]` (list) and `['org', slug, 'portal', 'ticket', id]`
// (detail). The slug leads every key, so `RequireMembership` drops them when the user leaves an
// organization, and the `'portal'` segment keeps them apart from the staff keys. Nothing is retried:
// the create and reply routes have no idempotency key in R1-A, so a repeat would store a second one.
import { type InfiniteData, type QueryClient, useInfiniteQuery, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  CreateTicketMessageRequest,
  CreateTicketRequest,
  CustomerTicketDetail,
  CustomerTicketMessage,
  CustomerTicketPage,
  CustomerTicketSummary,
  TicketStatusValue,
} from '@resolveai/validation'
import { useApi } from '../api/api-context.ts'
import { ApiError } from '../api/errors.ts'

const portalKey = (slug: string) => ['org', slug, 'portal'] as const
export const portalListKey = (slug: string, status: TicketStatusValue | undefined) =>
  [...portalKey(slug), 'tickets', { status: status ?? null }] as const
export const portalDetailKey = (slug: string, ticketId: string) => [...portalKey(slug), 'ticket', ticketId] as const
const writeKey = (slug: string, ticketId: string) => ['org', slug, 'portal-write', ticketId] as const
const createKey = (slug: string) => ['org', slug, 'portal-create'] as const
const base = (slug: string) => `/portal/${encodeURIComponent(slug)}/tickets`

export function usePortalTickets(slug: string, status: TicketStatusValue | undefined) {
  const api = useApi()
  return useInfiniteQuery({
    queryKey: portalListKey(slug, status),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.get<CustomerTicketPage>(base(slug), { query: { status, cursor: pageParam }, signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // While a changed filter loads the rows on screen stay, but only the same organization's.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === slug ? previous : undefined),
  })
}

export function usePortalTicket(slug: string, ticketId: string) {
  const api = useApi()
  return useQuery({
    queryKey: portalDetailKey(slug, ticketId),
    queryFn: ({ signal }) => api.get<CustomerTicketDetail>(`${base(slug)}/${encodeURIComponent(ticketId)}`, { signal }),
  })
}

/** True while this ticket's reply is in flight. */
export function usePortalReplying(slug: string, ticketId: string): boolean {
  return useIsMutating({ mutationKey: writeKey(slug, ticketId) }) > 0
}

/** A reply answers with the ticket as it is now (a resolved one reopens): the detail and the list rows follow it. */
function applyReply(queryClient: QueryClient, slug: string, ticket: CustomerTicketSummary, message: CustomerTicketMessage) {
  queryClient.setQueryData<CustomerTicketDetail>(
    portalDetailKey(slug, ticket.id),
    (cached) => cached && { ticket, messages: [...cached.messages, message] },
  )
  queryClient.setQueriesData<InfiniteData<CustomerTicketPage, string | undefined>>(
    { queryKey: [...portalKey(slug), 'tickets'] },
    (cached) =>
      cached && {
        ...cached,
        pages: cached.pages.map((page) => ({
          ...page,
          items: page.items.map((row) => (row.id === ticket.id ? ticket : row)),
        })),
      },
  )
  void queryClient.invalidateQueries({ queryKey: [...portalKey(slug), 'tickets'], refetchType: 'none' })
}

export function useCreatePortalTicket(slug: string) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: createKey(slug),
    mutationFn: (input: CreateTicketRequest) => api.post<{ ticket: CustomerTicketSummary }>(base(slug), input),
    // The new ticket belongs in the list the next time it is shown; the detail is fetched on arrival.
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: [...portalKey(slug), 'tickets'], refetchType: 'none' }),
  })
}

export function usePortalReply(slug: string, ticketId: string) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: writeKey(slug, ticketId),
    mutationFn: (input: CreateTicketMessageRequest) =>
      api.post<{ message: CustomerTicketMessage; ticket: CustomerTicketSummary }>(
        `${base(slug)}/${encodeURIComponent(ticketId)}/messages`,
        input,
      ),
    onSuccess: ({ ticket, message }) => applyReply(queryClient, slug, ticket, message),
    onError: (error) => {
      // A refusal means the ticket probably changed (or is gone): fetch it again.
      if (error instanceof ApiError && ['forbidden', 'not_found', 'conflict', 'validation'].includes(error.kind)) {
        void queryClient.invalidateQueries({ queryKey: portalDetailKey(slug, ticketId) })
      }
    },
  })
}
