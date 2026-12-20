import { newOrganizationSlugSchema } from '@resolveai/validation'
import { describe, expect, it } from 'vitest'
import { slugFromInput, suggestSlug } from './slugs.ts'

describe('suggestSlug', () => {
  it.each([
    ['Acme Support', 'acme-support'],
    ['  Ünïcode  Café!! ', 'unicode-cafe'],
    ['A--B__C', 'a-b-c'],
    ['', ''],
    ['!!!', ''],
  ])('turns %j into %j', (name, slug) => {
    expect(suggestSlug(name)).toBe(slug)
  })

  it('never ends with a hyphen after cutting to 63 characters', () => {
    const slug = suggestSlug(`${'a'.repeat(62)} b`)
    expect(slug.length).toBeLessThanOrEqual(63)
    expect(slug.endsWith('-')).toBe(false)
  })

  it('suggests something the shared schema accepts for an ordinary name', () => {
    expect(newOrganizationSlugSchema.safeParse(suggestSlug('Blue Harbour Shipping')).success).toBe(true)
  })
})

describe('slugFromInput', () => {
  it.each([
    ['acme', 'acme'],
    ['  acme  ', 'acme'],
    ['/portal/acme', 'acme'],
    ['/portal/acme/', 'acme'],
    ['https://support.example/portal/acme?x=1#top', 'acme'],
    ['/portal/acme/tickets/1', 'acme'],
    ['Acme', 'Acme'],
    ['/portal/', ''],
  ])('reads %j as %j', (input, slug) => {
    expect(slugFromInput(input)).toBe(slug)
  })
})
