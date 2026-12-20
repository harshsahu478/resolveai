// Conveniences for typing an organization address. Both are suggestions only: the shared schema
// (`organizationSlugSchema`, `newOrganizationSlugSchema`) and the API decide what is valid.

/** A slug suggested from an organization name: lowercase letters and digits with single hyphens. */
export function suggestSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '')
}

/**
 * What the join form validates: a bare slug, or a pasted portal address (`/portal/acme`,
 * `https://host/portal/acme/`, with or without a query or fragment). Text only; nothing is fetched.
 */
export function slugFromInput(raw: string): string {
  const text = raw.trim()
  const match = /\/portal\/([^/?#\s]*)/i.exec(text)
  return match ? (match[1] ?? '') : text
}
