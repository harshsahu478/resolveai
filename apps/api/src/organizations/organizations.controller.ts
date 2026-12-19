import { Body, Controller, Get, Inject, Post, Req, UnauthorizedException } from '@nestjs/common';
import {
  type CreatedOrganizationResponse,
  type CreateOrganizationRequest,
  createOrganizationRequestSchema,
  type MembershipEntry,
} from '@resolveai/validation';
import type { Request } from 'express';
import { type Identity, IDENTITY_RESOLVER, type IdentityResolver } from '../common/identity.js';
import { OrganizationsService } from './organizations.service.js';

/**
 * /api/v1/organizations: not under /app/:orgSlug, because creation has no organization yet and
 * the chooser spans all of the caller's organizations. POST uses the default CSRF policy (a
 * session and its token are required).
 */
@Controller('organizations')
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    @Inject(IDENTITY_RESOLVER) private readonly identity: IdentityResolver,
  ) {}

  @Post()
  async create(
    @Req() request: Request,
    @Body({ schema: createOrganizationRequestSchema }) body: CreateOrganizationRequest,
  ): Promise<CreatedOrganizationResponse> {
    const { userId, email } = await this.signedIn(request);
    // The email comes from the verified token, never from the body (the schema is strict).
    // The socket address until the trusted-proxy hop count is configured for deployment (open item).
    return this.organizations.create(userId, email, body, request.ip);
  }

  @Get()
  async list(@Req() request: Request): Promise<MembershipEntry[]> {
    const { userId } = await this.signedIn(request);
    return this.organizations.listForUser(userId);
  }

  private async signedIn(request: Request): Promise<Identity> {
    const identity = await this.identity.resolve(request);
    if (!identity) throw new UnauthorizedException();
    return identity;
  }
}
