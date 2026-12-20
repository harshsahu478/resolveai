import { describe, expect, it } from 'vitest'
import { defaultQueueFor, filtersToParams, parseFilters } from './queue-filters.ts'

const parse = (search: string, queue: 'mine' | 'unassigned' = 'unassigned') => parseFilters(new URLSearchParams(search), queue)

describe('the queue filters in the URL', () => {
  it('starts an Agent on Mine and Manager and Admin on Unassigned', () => {
    expect(defaultQueueFor('agent')).toBe('mine')
    expect(defaultQueueFor('manager')).toBe('unassigned')
    expect(defaultQueueFor('admin')).toBe('unassigned')
  })

  it('reads a valid queue, status and search', () => {
    expect(parse('queue=all&status=resolved&q=refund')).toEqual({ queue: 'all', status: 'resolved', q: 'refund' })
  })

  it.each([
    ['an unknown queue', 'queue=everything'],
    ['an empty query', ''],
    ['a queue in the wrong case', 'queue=MINE'],
  ])('falls back to the default queue for %s', (_name, search) => {
    expect(parse(search).queue).toBe('unassigned')
  })

  it('drops an unknown status instead of sending it', () => {
    expect(parse('status=deleted').status).toBeUndefined()
  })

  it('trims the search and cuts it to the longest the API accepts', () => {
    expect(parse('q=%20%20hello%20%20').q).toBe('hello')
    expect(parse(`q=${'a'.repeat(300)}`).q).toHaveLength(200)
  })

  it('writes only what is set, and reads back what it wrote', () => {
    expect(filtersToParams({ queue: 'mine', status: undefined, q: '' }).toString()).toBe('queue=mine')
    const written = filtersToParams({ queue: 'all', status: 'open', q: 'a & b' })
    expect(parse(written.toString())).toEqual({ queue: 'all', status: 'open', q: 'a & b' })
  })
})
