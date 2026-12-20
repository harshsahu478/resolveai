import { describe, expect, it } from 'vitest'
import { ApiError, type ApiErrorKind } from './errors.ts'
import { createQueryClient, shouldRetry } from './query-client.ts'

const error = (kind: ApiErrorKind) => new ApiError({ kind, status: null })

describe('shouldRetry', () => {
  it.each(['network', 'unavailable'] as const)('retries a %s failure, twice at most', (kind) => {
    expect(shouldRetry(0, error(kind))).toBe(true)
    expect(shouldRetry(1, error(kind))).toBe(true)
    expect(shouldRetry(2, error(kind))).toBe(false)
  })

  it.each(['unauthenticated', 'forbidden', 'not_found', 'conflict', 'validation', 'server', 'unexpected'] as const)(
    'does not retry a %s failure',
    (kind) => {
      expect(shouldRetry(0, error(kind))).toBe(false)
    },
  )

  it('does not retry an error that is not an ApiError', () => {
    expect(shouldRetry(0, new Error('bug'))).toBe(false)
  })
})

describe('createQueryClient', () => {
  it('never retries a write, so a double submit cannot happen by itself', () => {
    expect(createQueryClient().getDefaultOptions().mutations?.retry).toBe(false)
  })

  it('makes a new client each time', () => {
    expect(createQueryClient()).not.toBe(createQueryClient())
  })
})
