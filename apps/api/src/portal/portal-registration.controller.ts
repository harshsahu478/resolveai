import {
  Controller,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { organizationSlugSchema, type PortalRegistrationResponse } from '@resolveai/validation';
import type { Request, Response } from 'express';
import { IDENTITY_RESOLVER, type IdentityResolver } from '../common/identity.js';
import { PortalRegistrationService } from './portal-registration.service.js';

/**
 * POST /api/v1/portal/:orgSlug/registration (M2-4; PRD AUTH-4, CUS-1, D9).
 *
 * Not behind @TenantRoute: the caller is not a member yet. Sign-in comes first for new and existing
 * accounts alike (sign-up, verify-email, sign-in, then this), so a membership is only ever created
 * for a signed-in, verified user, never from an email address (CUS-1, AUTH-1). The default CSRF
 * policy applies: a session and its token are required.
 *
 * 201 for a new Customer membership, 200 if the caller already is one (safe to retry).
 */
@Controller('portal/:orgSlug')
export class PortalRegistrationController {
  constructor(
    private readonly registration: PortalRegistrationService,
    @Inject(IDENTITY_RESOLVER) private readonly identity: IdentityResolver,
  ) {}

  @Post('registration')
  async register(
    @Req() request: Request,
    @Param('orgSlug') orgSlug: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PortalRegistrationResponse> {
    const identity = await this.identity.resolve(request);
    if (!identity) throw new UnauthorizedException();
    // A malformed slug is 404 like an unknown one, as on the guarded tenant routes.
    const slug = organizationSlugSchema.safeParse(orgSlug);
    if (!slug.success) throw new NotFoundException();

    // The socket address until the trusted-proxy hop count is configured for deployment (open item).
    const result = await this.registration.register(identity.userId, identity.email, slug.data, request.ip);
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.body;
  }
}
