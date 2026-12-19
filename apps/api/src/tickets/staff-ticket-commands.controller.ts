import { Body, Controller, HttpCode, NotFoundException, Param, Post, Req } from '@nestjs/common';
import { type AssignTicketRequest, assignTicketRequestSchema, ticketIdSchema } from '@resolveai/validation';
import type { Request } from 'express';
import { TenantRoute } from '../tenancy/org-membership.guard.js';
import { CurrentTenant, type RequestTenant } from '../tenancy/request-tenant.js';
import type { StaffTicketCommandResult } from './staff-ticket-views.js';
import { StaffTicketCommandsService } from './staff-ticket-commands.service.js';

/**
 * /api/v1/app/:orgSlug/tickets/:ticketId/{claim,assign,unassign,resolve} (M3-5a; PRD TKT-3, TKT-4,
 * INV-5). Four POST routes, each one domain command, all answering 200 with `{ ticket }`.
 *
 * `@TenantRoute('staff')` answers 401 (not signed in), 404 (unknown or malformed slug, or no
 * active membership) and 403 (a customer). The default CSRF policy applies: Origin, a session and
 * the CSRF token. The organization comes from the URL only. A ticket ID that is not a UUID is 404,
 * like an unknown one. Which role may do what is decided in `@resolveai/domain`: 403 when refused,
 * 422 when the ticket's state or the assignee does not allow it.
 */
@Controller('app/:orgSlug/tickets/:ticketId')
@TenantRoute('staff')
export class StaffTicketCommandsController {
  constructor(private readonly commands: StaffTicketCommandsService) {}

  @Post('claim')
  @HttpCode(200)
  claim(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Param('ticketId') ticketId: string,
  ): Promise<StaffTicketCommandResult> {
    // The socket address until the trusted-proxy hop count is configured for deployment (open item).
    return this.commands.claim(tenant, this.parseTicketId(ticketId), request.ip);
  }

  @Post('assign')
  @HttpCode(200)
  assign(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Param('ticketId') ticketId: string,
    @Body({ schema: assignTicketRequestSchema }) body: AssignTicketRequest,
  ): Promise<StaffTicketCommandResult> {
    return this.commands.assign(tenant, this.parseTicketId(ticketId), body.assigneeId, request.ip);
  }

  @Post('unassign')
  @HttpCode(200)
  unassign(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Param('ticketId') ticketId: string,
  ): Promise<StaffTicketCommandResult> {
    return this.commands.unassign(tenant, this.parseTicketId(ticketId), request.ip);
  }

  @Post('resolve')
  @HttpCode(200)
  resolve(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Param('ticketId') ticketId: string,
  ): Promise<StaffTicketCommandResult> {
    return this.commands.resolve(tenant, this.parseTicketId(ticketId), request.ip);
  }

  private parseTicketId(value: string): string {
    const parsed = ticketIdSchema.safeParse(value);
    if (!parsed.success) throw new NotFoundException();
    return parsed.data;
  }
}
