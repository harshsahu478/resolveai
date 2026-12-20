// The ticket page's server state (FE-6; PRD TKT-2, TKT-3, TKT-4, INV-4, INV-5).
//
// Key: `['org', slug, 'tickets', 'detail', id]`. Every write on the page shares one mutation key, so
// the page can disable all of them while any is in flight (a reply racing a resolve from one screen
// would only confuse the user). Nothing is retried: the reply and note routes have no idempotency key.
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  StaffAssigneeList,
  StaffNoteRequest,
  StaffReplyRequest,
  StaffTicketCommandResult,
  StaffTicketDetail,
  StaffTicketMessageResult,
} from '@resolveai/validation'
import { useApi } from '../api/api-context.ts'
import { ApiError } from '../api/errors.ts'
import { applyTicketUpdate, ticketDetailKey } from './ticket-cache.ts'

const writeKey = (slug: string, ticketId: string) => ['org', slug, 'ticket-write', ticketId] as const
const base = (slug: string, ticketId: string) => `/app/${encodeURIComponent(slug)}/tickets/${encodeURIComponent(ticketId)}`

export function useTicketDetail(slug: string, ticketId: string) {
  const api = useApi()
  return useQuery({
    queryKey: ticketDetailKey(slug, ticketId),
    queryFn: ({ signal }) => api.get<StaffTicketDetail>(base(slug, ticketId), { signal }),
  })
}

/** True while any write on this ticket is in flight. */
export function useTicketWriting(slug: string, ticketId: string): boolean {
  return useIsMutating({ mutationKey: writeKey(slug, ticketId) }) > 0
}

export type TicketCommand =
  | { readonly command: 'claim' | 'unassign' | 'resolve' }
  | { readonly command: 'assign'; readonly assigneeId: string }

/** After a refusal the ticket has probably changed under the user (a lost claim, a reassignment): fetch it again. */
function refetchOnRefusal(error: unknown): boolean {
  return error instanceof ApiError && ['forbidden', 'not_found', 'conflict', 'validation'].includes(error.kind)
}

export function useTicketCommand(slug: string, ticketId: string) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: writeKey(slug, ticketId),
    mutationFn: (input: TicketCommand) =>
      api.post<StaffTicketCommandResult>(
        `${base(slug, ticketId)}/${input.command}`,
        input.command === 'assign' ? { assigneeId: input.assigneeId } : undefined,
      ),
    onSuccess: ({ ticket }) => applyTicketUpdate(queryClient, slug, ticket),
    onError: (error) => {
      if (refetchOnRefusal(error)) void queryClient.invalidateQueries({ queryKey: ticketDetailKey(slug, ticketId) })
    },
  })
}

export function useSendReply(slug: string, ticketId: string) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: writeKey(slug, ticketId),
    mutationFn: (body: StaffReplyRequest) => api.post<StaffTicketMessageResult>(`${base(slug, ticketId)}/replies`, body),
    onSuccess: ({ ticket, message }) => applyTicketUpdate(queryClient, slug, ticket, message),
    onError: (error) => {
      if (refetchOnRefusal(error)) void queryClient.invalidateQueries({ queryKey: ticketDetailKey(slug, ticketId) })
    },
  })
}

export function useAddNote(slug: string, ticketId: string) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: writeKey(slug, ticketId),
    mutationFn: (body: StaffNoteRequest) => api.post<StaffTicketMessageResult>(`${base(slug, ticketId)}/notes`, body),
    onSuccess: ({ ticket, message }) => applyTicketUpdate(queryClient, slug, ticket, message),
    onError: (error) => {
      if (refetchOnRefusal(error)) void queryClient.invalidateQueries({ queryKey: ticketDetailKey(slug, ticketId) })
    },
  })
}

/** Who a ticket can be assigned to (Manager and Admin only; an Agent's request would be 403). Loaded when the picker opens. */
export function useAssignees(slug: string, enabled: boolean) {
  const api = useApi()
  return useQuery({
    queryKey: ['org', slug, 'assignees'],
    queryFn: ({ signal }) => api.get<StaffAssigneeList>(`/app/${encodeURIComponent(slug)}/assignees`, { signal }),
    enabled,
    staleTime: 10_000,
  })
}
