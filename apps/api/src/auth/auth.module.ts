import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { IDENTITY_RESOLVER } from '../common/identity.js';
import { authConfigProvider } from './auth-config.js';
import { AUTH_PROVIDER, UnconfiguredAuthProvider } from './auth-provider.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { CookieIdentityResolver } from './cookie-identity.resolver.js';
import { CsrfGuard } from './csrf.guard.js';

@Module({
  controllers: [AuthController],
  providers: [
    authConfigProvider,
    { provide: AUTH_PROVIDER, useClass: UnconfiguredAuthProvider },
    { provide: IDENTITY_RESOLVER, useClass: CookieIdentityResolver },
    AuthService,
    // Global: every state-changing request in the app passes the CSRF checks.
    { provide: APP_GUARD, useClass: CsrfGuard },
  ],
  exports: [IDENTITY_RESOLVER],
})
export class AuthModule {}
