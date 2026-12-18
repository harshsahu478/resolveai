import { pgSchema } from 'drizzle-orm/pg-core';

/**
 * The PostgreSQL schema that holds every ResolveAI table. It is owned by `resolveai_owner`
 * (the role that runs migrations); the runtime role `resolveai_app` gets USAGE only.
 * It is deliberately not `public`, so Supabase's Data API never exposes it (ARCHITECTURE §11.2).
 */
export const resolveai = pgSchema('resolveai');
