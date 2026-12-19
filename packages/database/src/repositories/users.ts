// The global `users` table (PRD §3.1, TEN-1 allowlist: no organization_id, no RLS).
//
// An approved exception to "repositories take a TenantTransaction or UserTransaction": these run
// before any user is known, to map a verified Supabase Auth identity to a ResolveAI user. They
// take the Database itself and touch only `users`. tenant-static.spec.ts checks that no other
// non-test file queries `users`.
import { eq } from 'drizzle-orm';
import type { Database } from '../client.js';
import { users } from '../schema/index.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireAuthUserId(authUserId: string): void {
  // Checked here so a malformed ID is a clear error, not a database cast error (22P02).
  if (!UUID.test(authUserId)) throw new TypeError('authUserId is not a valid UUID');
}

/**
 * The ResolveAI user for a verified auth identity, created on first use (AUTH-1: only after the
 * email is verified, which the caller guarantees). Safe to call concurrently: the unique key on
 * `auth_user_id` lets exactly one insert win, and every caller then reads the same row.
 */
export async function ensureUserForAuthIdentity(database: Database, authUserId: string): Promise<{ id: string }> {
  requireAuthUserId(authUserId);
  await database.db.insert(users).values({ authUserId }).onConflictDoNothing({ target: users.authUserId });
  const user = await findUserByAuthIdentity(database, authUserId);
  if (!user) throw new Error('users row missing right after insert');
  return user;
}

/** The ResolveAI user for an auth identity, or undefined if none was created yet. */
export async function findUserByAuthIdentity(database: Database, authUserId: string): Promise<{ id: string } | undefined> {
  requireAuthUserId(authUserId);
  const [user] = await database.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.authUserId, authUserId))
    .limit(1);
  return user;
}
