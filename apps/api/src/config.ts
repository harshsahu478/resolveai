// API configuration, read from environment variables and validated at startup (ARCHITECTURE §15.4).

export interface ApiConfig {
  port: number;
  databaseUrl: string;
  /** The one web origin allowed to make state-changing requests (CSRF Origin check, §6.3). */
  webOrigin: string;
  /** Key for the CSRF token HMAC: at least 32 random bytes. */
  csrfSecret: Buffer;
  /** The Supabase Auth project or local stack; undefined means no auth provider is configured. */
  supabase: SupabaseConfig | undefined;
}

export interface SupabaseConfig {
  /** Origin of the project or local stack, written exactly as `supabase status` prints it (the token issuer is derived from it). */
  url: string;
  /** The publishable key: sent with every Auth call, never a secret. */
  publishableKey: string;
}

/**
 * Loads variables from an env file into process.env if the file exists.
 * Variables already set in the environment take precedence over the file.
 * Returns whether a file was loaded.
 */
export function loadEnvFileIfPresent(path = '.env'): boolean {
  try {
    process.loadEnvFile(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

/**
 * Validates the API's environment variables.
 * Error messages name the variable but never include its value, which may hold credentials.
 */
export function readConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return {
    port: readPort(env.PORT),
    databaseUrl: readDatabaseUrl(env.DATABASE_URL),
    webOrigin: readWebOrigin(env.WEB_ORIGIN),
    csrfSecret: readCsrfSecret(env.CSRF_SECRET),
    supabase: readSupabaseConfig(env),
  };
}

/**
 * SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY go together: both unset means no auth provider (auth
 * endpoints answer 503); one without the other is a mistake, so the API refuses to start. M2-5
 * needs no secret key, and a secret or service-role key here would bypass RLS if it ever leaked,
 * so it is rejected (ARCHITECTURE §6.3, §7.6). Messages name the variable, never its value.
 */
export function readSupabaseConfig(env: NodeJS.ProcessEnv = process.env): SupabaseConfig | undefined {
  const rawUrl = env.SUPABASE_URL;
  const rawKey = env.SUPABASE_PUBLISHABLE_KEY;
  const urlSet = rawUrl !== undefined && rawUrl !== '';
  const keySet = rawKey !== undefined && rawKey !== '';
  if (!urlSet && !keySet) return undefined;
  if (!urlSet || !keySet) {
    throw new Error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be set together');
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('SUPABASE_URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('SUPABASE_URL must start with http:// or https://');
  }
  // The token issuer is "<SUPABASE_URL>/auth/v1", compared exactly: no path, no trailing slash.
  if (url.origin !== rawUrl) {
    throw new Error('SUPABASE_URL must be an origin only, written exactly as `supabase status` prints it (for example http://127.0.0.1:54321)');
  }
  if (isSecretKey(rawKey)) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY must be the publishable key: a secret or service_role key is never allowed here');
  }
  return { url: rawUrl, publishableKey: rawKey };
}

/** A `sb_secret_` key, or a legacy JWT whose role is service_role (read without verifying: only to refuse it). */
function isSecretKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    return typeof payload === 'object' && payload !== null && (payload as { role?: unknown }).role === 'service_role';
  } catch {
    return false;
  }
}

function readWebOrigin(raw: string | undefined): string {
  if (raw === undefined || raw === '') {
    throw new Error('WEB_ORIGIN is required');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('WEB_ORIGIN is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('WEB_ORIGIN must start with http:// or https://');
  }
  // Compared exactly with the browser's Origin header, which never has a path or trailing slash.
  if (url.origin !== raw) {
    throw new Error('WEB_ORIGIN must be an origin only: scheme, host and optional port, with no path or trailing slash');
  }
  return raw;
}

function readCsrfSecret(raw: string | undefined): Buffer {
  if (raw === undefined || raw === '') {
    throw new Error('CSRF_SECRET is required');
  }
  if (!/^(?:[0-9a-fA-F]{2}){32,}$/.test(raw)) {
    throw new Error('CSRF_SECRET must be at least 32 bytes written as hex (for example: openssl rand -hex 32)');
  }
  return Buffer.from(raw, 'hex');
}

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw === '') {
    return 3000;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }
  return port;
}

function readDatabaseUrl(raw: string | undefined): string {
  if (raw === undefined || raw === '') {
    throw new Error('DATABASE_URL is required');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('DATABASE_URL is not a valid URL');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must start with postgres:// or postgresql://');
  }
  return raw;
}
