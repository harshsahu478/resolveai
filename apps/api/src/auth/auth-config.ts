import type { Provider } from '@nestjs/common';
import { readConfig } from '../config.js';

/** The settings the auth module needs, separate from the rest of ApiConfig so tests can supply them. */
export interface AuthConfig {
  readonly webOrigin: string;
  readonly csrfSecret: Buffer;
}

/** Injection token for the AuthConfig. */
export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

/** Reads WEB_ORIGIN and CSRF_SECRET, validated by readConfig (§15.4). Tests override this provider. */
export const authConfigProvider: Provider = {
  provide: AUTH_CONFIG,
  useFactory: (): AuthConfig => {
    const { webOrigin, csrfSecret } = readConfig();
    return { webOrigin, csrfSecret };
  },
};
