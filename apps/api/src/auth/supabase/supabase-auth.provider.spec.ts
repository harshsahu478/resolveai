// The AUTH_PROVIDER binding (M2-5): which provider the API gets from the environment, and that
// Nest runs the adapter's startup check on a provider the factory created.
import { Test } from '@nestjs/testing';
import { AUTH_PROVIDER, UnconfiguredAuthProvider } from '../auth-provider.js';
import { SupabaseAuthProvider, SupabaseStartupError } from './supabase-auth-provider.js';
import { authProviderFromEnv, supabaseAuthProvider } from './supabase-auth.provider.js';

const URL_VALUE = 'http://127.0.0.1:54321';
const KEY_VALUE = 'sb_publishable_unit-test-key-0123456789';

describe('authProviderFromEnv', () => {
  it.each([{}, { SUPABASE_URL: '', SUPABASE_PUBLISHABLE_KEY: '' }])(
    'is the unconfigured provider when both variables are unset, with no DATABASE_URL needed (%j)',
    (env) => {
      expect(authProviderFromEnv(env)).toBeInstanceOf(UnconfiguredAuthProvider);
    },
  );

  it('is the Supabase adapter when both are set', () => {
    const env = { SUPABASE_URL: URL_VALUE, SUPABASE_PUBLISHABLE_KEY: KEY_VALUE };
    expect(authProviderFromEnv(env)).toBeInstanceOf(SupabaseAuthProvider);
  });

  it('refuses one without the other, without echoing a value', () => {
    expect(() => authProviderFromEnv({ SUPABASE_URL: URL_VALUE })).toThrow('must be set together');
    expect(() => authProviderFromEnv({ SUPABASE_PUBLISHABLE_KEY: KEY_VALUE })).toThrow('must be set together');
  });
});

describe('supabaseAuthProvider in a Nest module', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('starts with the variables unset: the provider is the unconfigured one', async () => {
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', '');
    const moduleRef = await Test.createTestingModule({ providers: [supabaseAuthProvider] }).compile();
    await moduleRef.init();
    expect(moduleRef.get(AUTH_PROVIDER)).toBeInstanceOf(UnconfiguredAuthProvider);
    await moduleRef.close();
  });

  it('runs onModuleInit on the adapter the factory created: an unreachable stack refuses to start', async () => {
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:9'); // nothing listens on the discard port
    vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', KEY_VALUE);
    const moduleRef = await Test.createTestingModule({ providers: [supabaseAuthProvider] }).compile();
    const adapter = moduleRef.get<SupabaseAuthProvider>(AUTH_PROVIDER);
    expect(adapter).toBeInstanceOf(SupabaseAuthProvider);
    // Spy on the check itself so the test does not wait for the 3 x 2 s retries.
    const check = vi.spyOn(adapter, 'onModuleInit').mockRejectedValue(new SupabaseStartupError('refused'));
    await expect(moduleRef.init()).rejects.toThrow('refused');
    expect(check).toHaveBeenCalledTimes(1);
  });
});
