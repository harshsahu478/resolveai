import { z } from 'zod';

/**
 * An organization slug, as it appears in `/app/{slug}` and `/portal/{slug}` (PRD §3.1).
 * Lowercase letters and digits, single hyphens between them, 3–63 characters.
 *
 * This must accept exactly what the database check `organizations_slug_format` accepts
 * (packages/database/src/schema/organizations.ts); organization.spec.ts uses the same cases as
 * the database tests I5/I6 so the two cannot drift apart. The pattern is ASCII-only, so Zod's
 * length (UTF-16 units) and PostgreSQL's char_length agree.
 */
export const organizationSlugSchema = z
  .string()
  .min(3, 'Must be at least 3 characters')
  .max(63, 'Must be at most 63 characters')
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters and digits, with single hyphens between them');

export type OrganizationSlug = z.infer<typeof organizationSlugSchema>;

/**
 * Slugs no new organization may take. None clashes with a route (slugs sit under /app/ and
 * /portal/), but portal URLs such as /portal/admin or /portal/support would look official and
 * invite phishing. Checked only when creating an organization, not when resolving a URL.
 */
export const RESERVED_ORGANIZATION_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'app',
  'auth',
  'docs',
  'health',
  'help',
  'login',
  'new',
  'portal',
  'resolveai',
  'settings',
  'signup',
  'status',
  'support',
  'www',
]);

/** A slug for a new organization: a valid slug that is not reserved. */
export const newOrganizationSlugSchema = organizationSlugSchema.refine(
  (slug) => !RESERVED_ORGANIZATION_SLUGS.has(slug),
  'This slug is reserved',
);

/** POST /api/v1/organizations (J1, TEN-8). The database also rejects a blank name. */
export const createOrganizationRequestSchema = z.strictObject({
  name: z.string().trim().min(1, 'Required').max(100, 'Must be at most 100 characters'),
  slug: newOrganizationSlugSchema,
});
export type CreateOrganizationRequest = z.infer<typeof createOrganizationRequestSchema>;
