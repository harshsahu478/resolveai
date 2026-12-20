import { TICKET_STATUS_VALUES } from '@resolveai/validation'
import { describe, expect, it } from 'vitest'
import { CUSTOMER_STATUS_LABEL } from './portal-labels.ts'

describe('the customer status wording (FE-7)', () => {
  it('says each status in plain words', () => {
    expect(CUSTOMER_STATUS_LABEL).toEqual({
      open: 'Received',
      in_progress: 'Being worked on',
      pending_customer: 'Waiting for your reply',
      resolved: 'Resolved',
    })
  })

  it('has a word for every status the API can send', () => {
    expect(Object.keys(CUSTOMER_STATUS_LABEL).sort()).toEqual([...TICKET_STATUS_VALUES].sort())
  })

  it('uses none of the staff wording', () => {
    const all = Object.values(CUSTOMER_STATUS_LABEL).join(' ')
    expect(all).not.toMatch(/escalat|assign|in progress|waiting for customer/i)
  })
})
