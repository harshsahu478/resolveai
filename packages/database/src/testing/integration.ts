// Shared helpers for the integration tests that run against a real database as resolveai_app.
// Test support only: nothing in the package's public entry point (index.ts) imports this file.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { sql } from 'drizzle-orm';
import type { Database, Transaction } from '../client.js';

export type { Transaction };

/**
 * DATABASE_URL (as resolveai_app) from the shell, or else from packages/database/.env.
 * Only that one key is read from the file; the migration owner's URL is never loaded here.
 */
export function readAppDatabaseUrl(): string | undefined {
  const fromShell = process.env.DATABASE_URL;
  if (fromShell) return fromShell;
  try {
    return parseEnv(readFileSync(resolve(import.meta.dirname, '../../.env'), 'utf8')).DATABASE_URL;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** GitHub Actions sets CI=true. There, a missing DATABASE_URL fails the suite instead of skipping it. */
export const inCi = process.env.CI === 'true';

/** The SQLSTATE of a failed query. Drizzle wraps driver errors, so the code may be on `cause`. */
export function sqlState(error: unknown): string {
  const own = (error as { code?: unknown } | null)?.code;
  if (typeof own === 'string') return own;
  const fromCause = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof fromCause === 'string' ? fromCause : 'unknown';
}

/**
 * Test-only: sets (or clears, when omitted) the tenant context inside a test transaction,
 * transaction-locally like the real helpers in tenant.ts. Lets one rolled-back transaction switch
 * between organizations, which the real helpers deliberately cannot do.
 */
export async function setTestContext(
  tx: Transaction,
  context: { organizationId?: string; userId?: string },
): Promise<void> {
  await tx.execute(sql`
    select set_config('app.current_org_id', ${context.organizationId ?? ''}, true),
           set_config('app.current_user_id', ${context.userId ?? ''}, true)`);
}

class RollBack extends Error {
  readonly value: unknown;
  constructor(value: unknown) {
    super('rolled back on purpose');
    this.value = value;
  }
}

/**
 * Runs `work` in a transaction that is always rolled back, and returns its result.
 * Tests can write rows freely: nothing is left behind in the database or on the pooled connection.
 */
export async function inRolledBackTransaction<T>(
  database: Database,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  try {
    await database.db.transaction(async (tx) => {
      throw new RollBack(await work(tx));
    });
  } catch (error) {
    if (error instanceof RollBack) return error.value as T;
    throw error;
  }
  throw new Error('unreachable: the transaction always rolls back');
}

/**
 * Runs `work` (usually setup, then a statement expected to fail) in a rolled-back transaction.
 * Returns the failing statement's SQLSTATE, or 'succeeded' if nothing failed.
 */
export async function attempt(database: Database, work: (tx: Transaction) => Promise<unknown>): Promise<string> {
  try {
    await inRolledBackTransaction(database, work);
    return 'succeeded';
  } catch (error) {
    return sqlState(error);
  }
}
