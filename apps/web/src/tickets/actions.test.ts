import type { StaffAssignment, TicketStatusValue } from '@resolveai/validation'
import { describe, expect, it } from 'vitest'
import { offeredActions } from './actions.ts'

// Every cell is written out by hand from PRD §3.3 (and the domain's interpretations noted in
// CLAUDE.md); none is computed from `offeredActions`. Keep in sync with packages/domain and the
// API's TEN-11 grid.
type Role = 'agent' | 'manager' | 'admin'
const facts = (assignment: StaffAssignment, status: TicketStatusValue = 'in_progress', escalated = false) => ({
  assignment,
  status,
  escalated,
})

describe('claim', () => {
  it.each<[Role, StaffAssignment, boolean]>([
    ['agent', 'unassigned', true],
    ['agent', 'you', false],
    ['agent', 'other', false],
    ['manager', 'unassigned', true],
    ['manager', 'you', false],
    ['manager', 'other', false],
    ['admin', 'unassigned', true],
    ['admin', 'other', false],
  ])('%s, ticket %s: %s', (role, assignment, expected) => {
    expect(offeredActions(role, facts(assignment, 'open')).claim).toBe(expected)
  })
})

describe('unassign', () => {
  it.each<[Role, StaffAssignment, boolean]>([
    ['agent', 'you', true],
    ['agent', 'other', false],
    ['agent', 'unassigned', false],
    ['manager', 'you', true],
    ['manager', 'other', true],
    ['manager', 'unassigned', false],
    ['admin', 'other', true],
    ['admin', 'unassigned', false],
  ])('%s, ticket %s: %s', (role, assignment, expected) => {
    expect(offeredActions(role, facts(assignment)).unassign).toBe(expected)
  })
})

describe('assign', () => {
  it.each<[Role, boolean]>([
    ['agent', false],
    ['manager', true],
    ['admin', true],
  ])('%s: %s', (role, expected) => {
    expect(offeredActions(role, facts('you')).assign).toBe(expected)
  })

  it('stays offered on a resolved ticket (assigning a resolved ticket is allowed)', () => {
    expect(offeredActions('manager', facts('other', 'resolved')).assign).toBe(true)
  })
})

describe('resolve', () => {
  it.each<[Role, StaffAssignment, TicketStatusValue, boolean, boolean, boolean]>([
    // role, assignment, status, escalated, resolve, resolveNeedsManager
    ['agent', 'you', 'in_progress', false, true, false],
    ['agent', 'you', 'pending_customer', false, true, false],
    ['agent', 'you', 'open', false, false, false],
    ['agent', 'you', 'resolved', false, false, false],
    ['agent', 'you', 'in_progress', true, false, true], // INV-5
    ['agent', 'you', 'pending_customer', true, false, true],
    ['agent', 'other', 'in_progress', false, false, false],
    ['agent', 'unassigned', 'in_progress', false, false, false],
    ['manager', 'you', 'in_progress', true, true, false],
    ['manager', 'other', 'in_progress', false, true, false],
    ['manager', 'other', 'pending_customer', true, true, false],
    ['manager', 'unassigned', 'in_progress', false, true, false],
    ['manager', 'other', 'open', false, false, false],
    ['manager', 'other', 'resolved', false, false, false],
    ['admin', 'other', 'in_progress', true, true, false],
    ['admin', 'you', 'resolved', false, false, false],
  ])('%s, %s, %s, escalated %s → resolve %s, needs manager %s', (role, assignment, status, escalated, resolve, needs) => {
    const offered = offeredActions(role, facts(assignment, status, escalated))
    expect([offered.resolve, offered.resolveNeedsManager]).toEqual([resolve, needs])
  })
})

describe('reply', () => {
  it.each<[Role, StaffAssignment, boolean, 'claim' | 'assigned_to_other' | null]>([
    ['agent', 'you', true, null],
    ['agent', 'other', false, 'assigned_to_other'],
    ['agent', 'unassigned', false, 'claim'],
    ['manager', 'you', true, null],
    ['manager', 'other', true, null],
    ['manager', 'unassigned', true, null],
    ['admin', 'other', true, null],
    ['admin', 'unassigned', true, null],
  ])('%s, ticket %s: %s (hint %s)', (role, assignment, reply, hint) => {
    const offered = offeredActions(role, facts(assignment))
    expect([offered.reply, offered.replyHint]).toEqual([reply, hint])
  })

  it.each<[TicketStatusValue, boolean]>([
    ['open', true],
    ['in_progress', true],
    ['pending_customer', false],
    ['resolved', false],
  ])('a reply on a %s ticket ends Waiting for customer: %s', (status, expected) => {
    expect(offeredActions('manager', facts('you', status)).replyMovesToPending).toBe(expected)
  })
})

describe('internal note', () => {
  it.each<[Role, StaffAssignment, TicketStatusValue]>([
    ['agent', 'unassigned', 'open'],
    ['agent', 'other', 'resolved'],
    ['agent', 'you', 'in_progress'],
    ['manager', 'other', 'pending_customer'],
    ['admin', 'unassigned', 'open'],
  ])('%s may add one on a %s %s ticket', (role, assignment, status) => {
    expect(offeredActions(role, facts(assignment, status)).note).toBe(true)
  })
})
