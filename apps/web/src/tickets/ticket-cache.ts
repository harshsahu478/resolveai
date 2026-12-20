// How an answer from the API updates what the screens hold (FE-5, FE-6).
//
// A command or a message answers with the ticket as it is now. That replaces the detail's ticket and
// patches the same ticket's row in every cached queue list, so a row on screen never contradicts the
// detail. Lists are then only MARKED stale (no refetch): a refetch would move or remove the row
// under the user's focus; the next time a list is shown it is fetched again.
import type { InfiniteData, QueryClient } from '@tanstack/react-query'
import type {
  StaffTicketDetail,
  StaffTicketDetailTicket,
  StaffTicketMessage,
  StaffTicketPage,
  StaffTicketSummary,
} from '@resolveai/validation'

export const ticketsKey = (slug: string) => ['org', slug, 'tickets'] as const
export const ticketDetailKey = (slug: string, ticketId: string) => [...ticketsKey(slug), 'detail', ticketId] as const

/** The fields of a queue row that a command can change. */
function patchRow(row: StaffTicketSummary, ticket: StaffTicketDetailTicket): StaffTicketSummary {
  return {
    ...row,
    status: ticket.status,
    escalated: ticket.escalated,
    assignment: ticket.assignment,
    assignee: ticket.assignee,
    updatedAt: ticket.updatedAt,
  }
}

export function applyTicketUpdate(
  queryClient: QueryClient,
  slug: string,
  ticket: StaffTicketDetailTicket,
  message?: StaffTicketMessage,
): void {
  queryClient.setQueryData<StaffTicketDetail>(ticketDetailKey(slug, ticket.id), (cached) =>
    cached && { ticket, messages: message ? [...cached.messages, message] : cached.messages },
  )
  queryClient.setQueriesData<InfiniteData<StaffTicketPage, string | undefined>>(
    { queryKey: [...ticketsKey(slug), 'list'] },
    (cached) =>
      cached && {
        ...cached,
        pages: cached.pages.map((page) => ({
          ...page,
          items: page.items.map((row) => (row.id === ticket.id ? patchRow(row, ticket) : row)),
        })),
      },
  )
  void queryClient.invalidateQueries({ queryKey: [...ticketsKey(slug), 'list'], refetchType: 'none' })
}
