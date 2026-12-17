/**
 * A short, non-sensitive label for a database error, safe to log.
 * Driver error messages can include host names, user names or connection details,
 * so only the error code (for example `ECONNREFUSED` or the SQLSTATE `28P01`) is used.
 * Drizzle wraps driver errors, so the code is read from the error itself or, failing that,
 * from its `cause`.
 */
export function errorCode(error: unknown): string {
  return ownCode(error) ?? ownCode((error as { cause?: unknown } | null)?.cause) ?? 'unknown';
}

function ownCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code !== '' ? code : undefined;
}
