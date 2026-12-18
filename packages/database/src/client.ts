import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

export interface DatabaseOptions {
  /** Upper bound on pooled connections. Tests use 1 to exercise connection reuse (TEN-4). */
  maxConnections?: number;
  /** How long to wait for a new connection before failing, in milliseconds. */
  connectionTimeoutMs?: number;
  /**
   * Called when an idle pooled connection fails (for example, the server restarts).
   * Without a listener, node-postgres would crash the process on such an error.
   */
  onIdleError?: (error: Error) => void;
}

/** A Drizzle transaction on the pool, as passed to the callback of `db.transaction(work)`. */
export type Transaction = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

export interface Database {
  /** Drizzle query builder over the pool. */
  readonly db: NodePgDatabase;
  /** Runs `select 1`; resolves if the database answers, rejects otherwise. */
  ping(): Promise<void>;
  /** Closes every pooled connection. Call once, on shutdown. */
  close(): Promise<void>;
}

/**
 * Creates a pooled PostgreSQL connection with Drizzle on top.
 * Connections open lazily, on the first query, so this never throws for an unreachable server.
 */
export function createDatabase(url: string, options: DatabaseOptions = {}): Database {
  const pool = new pg.Pool({
    connectionString: url,
    max: options.maxConnections ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? 5_000,
  });
  pool.on('error', (error) => options.onIdleError?.(error));

  const db = drizzle({ client: pool });

  return {
    db,
    async ping() {
      await db.execute(sql`select 1`);
    },
    async close() {
      await pool.end();
    },
  };
}
