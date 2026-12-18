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
