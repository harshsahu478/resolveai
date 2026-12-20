import type { TicketStatusValue } from '@resolveai/validation'

/**
 * What a customer reads for each status (FE-7). Staff wording ("Waiting for customer", "In progress")
 * is for the support team and is kept out of the portal on purpose. Nothing here says who holds the
 * request or whether it was escalated: a customer never sees that.
 */
export const CUSTOMER_STATUS_LABEL: Record<TicketStatusValue, string> = {
  open: 'Received',
  in_progress: 'Being worked on',
  pending_customer: 'Waiting for your reply',
  resolved: 'Resolved',
}
