import type { StaffTicketSummary, TicketQueueValue, TicketStatusValue } from '@resolveai/validation'

export const STATUS_LABEL: Record<TicketStatusValue, string> = {
  open: 'Open',
  in_progress: 'In progress',
  pending_customer: 'Waiting for customer',
  resolved: 'Resolved',
}

export const QUEUE_LABEL: Record<TicketQueueValue, string> = {
  mine: 'Mine',
  unassigned: 'Unassigned',
  escalated: 'Escalated',
  all: 'All',
}

export const EMPTY_TEXT: Record<TicketQueueValue, string> = {
  mine: 'Nothing is assigned to you.',
  unassigned: 'No unassigned tickets.',
  escalated: 'No escalated tickets.',
  all: 'No tickets yet.',
}

export function requesterLabel(ticket: StaffTicketSummary): string {
  return ticket.requester.email ?? 'Unknown requester'
}

export function assignmentLabel(ticket: StaffTicketSummary): string {
  if (ticket.assignment === 'unassigned') return 'Unassigned'
  if (ticket.assignment === 'you') return 'You'
  return ticket.assignee?.email ?? 'Another member'
}

const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** A timestamp in the browser's own locale and time zone. */
export function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : TIME.format(date)
}
