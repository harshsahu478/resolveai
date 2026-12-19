import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import {
  type SignInRequest,
  signInRequestSchema,
  type SignUpRequest,
  signUpRequestSchema,
  type VerifyEmailRequest,
  verifyEmailRequestSchema,
} from '@resolveai/validation';
import type { Request, Response } from 'express';
import { IDENTITY_RESOLVER, type IdentityResolver } from '../common/identity.js';
import { AuthService } from './auth.service.js';
import { Csrf } from './csrf.guard.js';
import { clearSessionCookies, readSessionCookies, setSessionCookies } from './session-cookies.js';

export interface SessionResponse {
  readonly user: { readonly id: string };
  /** Send back in the X-CSRF-Token header on every state-changing request. */
  readonly csrfToken: string;
}

/**
 * /api/v1/auth (ARCHITECTURE §6.3). Tokens travel only in HttpOnly cookies, never in a body.
 * State-changing routes are POSTs, so CsrfGuard checks their Origin; see each route's policy.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(IDENTITY_RESOLVER) private readonly identity: IdentityResolver,
  ) {}

  @Post('sign-up')
  @HttpCode(202)
  @Csrf('origin-only')
  async signUp(@Body({ schema: signUpRequestSchema }) body: SignUpRequest): Promise<{ status: 'verification_sent' }> {
    await this.auth.signUp(body.email, body.password);
    return { status: 'verification_sent' };
  }

  @Post('verify-email')
  @HttpCode(200)
  @Csrf('origin-only')
  async verifyEmail(@Body({ schema: verifyEmailRequestSchema }) body: VerifyEmailRequest): Promise<{ status: 'verified' }> {
    await this.auth.verifyEmail(body.tokenHash, body.type);
    return { status: 'verified' };
  }

  @Post('sign-in')
  @HttpCode(200)
  @Csrf('origin-only')
  async signIn(
    @Body({ schema: signInRequestSchema }) body: SignInRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponse> {
    const { session, userId } = await this.auth.signIn(body.email, body.password);
    setSessionCookies(response, session);
    return { user: { id: userId }, csrfToken: this.auth.csrfToken(session.sessionId) };
  }

  @Post('refresh')
  @HttpCode(200)
  @Csrf('origin-only')
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<{ csrfToken: string }> {
    const { refreshToken } = readSessionCookies(request);
    const session = refreshToken ? await this.auth.refresh(refreshToken) : null;
    if (!session) {
      clearSessionCookies(response);
      throw new UnauthorizedException();
    }
    setSessionCookies(response, session);
    return { csrfToken: this.auth.csrfToken(session.sessionId) };
  }

  /**
   * 204, and the cookies are cleared in every case. With a valid access token that session ends
   * (CsrfGuard has already required its CSRF token); otherwise a refresh token is redeemed and the
   * session it returns is ended, so it cannot be used again. Neither working is still 204.
   */
  @Post('sign-out')
  @HttpCode(204)
  @Csrf('session-if-present')
  async signOut(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    try {
      const identity = await this.identity.resolve(request);
      const { accessToken, refreshToken } = readSessionCookies(request);
      if (identity && accessToken) await this.auth.signOut(accessToken);
      else if (refreshToken) await this.auth.signOutWithRefreshToken(refreshToken);
    } finally {
      clearSessionCookies(response);
    }
  }

  @Get('session')
  async session(@Req() request: Request): Promise<SessionResponse> {
    const identity = await this.identity.resolve(request);
    if (!identity) throw new UnauthorizedException();
    return { user: { id: identity.userId }, csrfToken: this.auth.csrfToken(identity.sessionId) };
  }
}
