import { AUTH_PROVIDER, type AuthProvider, UnconfiguredAuthProvider } from '../auth-provider.js';
import { readSupabaseConfig } from '../../config.js';
import { SupabaseAuthProvider } from './supabase-auth-provider.js';

/**
 * The AUTH_PROVIDER binding: the Supabase adapter when SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY
 * are set (validated by readSupabaseConfig), otherwise the unconfigured provider, so auth
 * endpoints answer 503 and no token is ever valid. It reads only those two variables (not
 * DATABASE_URL), and there is deliberately no switch (env var, flag, header) that selects the
 * in-memory fake: tests use overrideProvider. `identity.spec.ts` pins all of this.
 */
export function authProviderFromEnv(env: NodeJS.ProcessEnv = process.env): AuthProvider {
  const supabase = readSupabaseConfig(env);
  return supabase ? new SupabaseAuthProvider(supabase) : new UnconfiguredAuthProvider();
}

export const supabaseAuthProvider = {
  provide: AUTH_PROVIDER,
  useFactory: (): AuthProvider => authProviderFromEnv(),
};
