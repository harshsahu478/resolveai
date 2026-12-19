import { Body, Controller, NotFoundException, Param, Post, Req } from '@nestjs/common';
import {
  type StaffNoteRequest,
  staffNoteRequestSchema,
  type StaffReplyRequest,
  staffReplyRequestSchema,
  ticketIdSchema,
} from '@resolveai/validation';
import type { Request } from 'express';
import { TenantRoute } from '../tenancy/org-membership.guard.js';
import { CurrentTenant, type RequestTenant } from '../tenancy/request-tenant.js';
import { StaffTicketMessagesService } from './staff-ticket-messages.service.js';
import type { StaffTicketMessageResult } from './staff-ticket-views.js';

/**
 * /api/v1/app/:orgSlug/tickets/:ticketId/{replies,notes} (M3-5b; PRD §3.3, TKT-2, INV-4, L3).
 * Two POST routes, both answering 201 with `{ message, ticket }`.
 *
 * `@TenantRoute('staff')` answers 401 (not signed in), 404 (unknown or malformed slug, or no
 * active membership) and 403 (a customer). The default CSRF policy applies: Origin, a session and
 * the CSRF token. The organization comes from the URL only, the visibility from the route (a body
 * cannot choose it), and a ticket ID that is not a UUID is 404. Which role may do what is decided
 * in `@resolveai/domain`: 403 when refused, 422 when the ticket's state does not allow it.
 * There is no idempotency key in R1-A, so a repeated submit stores a second message.
 */
@Controller('app/:orgSlug/tickets/:ticketId')
@TenantRoute('staff')
export class StaffTicketMessagesController {
  constructor(private readonly messages: StaffTicketMessagesService) {}

  @Post('replies')
  reply(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Param('ticketId') ticketId: string,
    @Body({ schema: staffReplyRequestSchema }) body: StaffReplyRequest,
  ): Promise<StaffTicketMessageResult> {
    // The socket address until the trusted-proxy hop count is configured for deployment (open item).
    return this.messages.reply(tenant, this.parseTicketId(ticketId), body, request.ip);
  }

  @Post('notes')
  note(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Param('ticketId') ticketId: string,
    @Body({ schema: staffNoteRequestSchema }) body: StaffNoteRequest,
  ): Promise<StaffTicketMessageResult> {
    return this.messages.note(tenant, this.parseTicketId(ticketId), body, request.ip);
  }

  private parseTicketId(value: string): string {
    const parsed = ticketIdSchema.safeParse(value);
    if (!parsed.success) throw new NotFoundException();
    return parsed.data;
  }
}
