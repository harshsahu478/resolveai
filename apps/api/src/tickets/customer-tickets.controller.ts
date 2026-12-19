import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import {
  type CreateTicketMessageRequest,
  createTicketMessageRequestSchema,
  type CreateTicketRequest,
  createTicketRequestSchema,
  type ListTicketsQuery,
  listTicketsQuerySchema,
  ticketIdSchema,
} from '@resolveai/validation';
import type { Request } from 'express';
import { TenantRoute } from '../tenancy/org-membership.guard.js';
import { CurrentTenant, type RequestTenant } from '../tenancy/request-tenant.js';
import { type CustomerReplyResult, CustomerTicketsService } from './customer-tickets.service.js';
import type { CustomerTicketDetail, CustomerTicketPage, CustomerTicketSummary } from './ticket-views.js';

/**
 * /api/v1/portal/:orgSlug/tickets (M3-3; PRD TKT-1, TKT-2, CUS-2..4).
 *
 * `@TenantRoute('customer')` answers 401 (not signed in), 404 (unknown or malformed slug, or no
 * active membership) and 403 (a staff member). The state-changing routes keep the default CSRF
 * policy: Origin, a session and the CSRF token. The organization comes from the URL only.
 *
 * A ticket ID that is not a UUID (a reference number such as `RAI-1042`, junk) is 404, like an
 * unknown ID: reference numbers are for display only (CUS-4).
 */
@Controller('portal/:orgSlug/tickets')
@TenantRoute('customer')
export class CustomerTicketsController {
  constructor(private readonly tickets: CustomerTicketsService) {}

  @Post()
  create(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Body({ schema: createTicketRequestSchema }) body: CreateTicketRequest,
  ): Promise<{ ticket: CustomerTicketSummary }> {
    // The socket address until the trusted-proxy hop count is configured for deployment (open item).
    return this.tickets.create(tenant, body, request.ip);
  }

  @Get()
  list(
    @CurrentTenant() tenant: RequestTenant,
    @Query({ schema: listTicketsQuerySchema }) query: ListTicketsQuery,
  ): Promise<CustomerTicketPage> {
    return this.tickets.list(tenant, query);
  }

  @Get(':ticketId')
  get(@CurrentTenant() tenant: RequestTenant, @Param('ticketId') ticketId: string): Promise<CustomerTicketDetail> {
    return this.tickets.get(tenant, this.parseTicketId(ticketId));
  }

  @Post(':ticketId/messages')
  reply(
    @CurrentTenant() tenant: RequestTenant,
    @Req() request: Request,
    @Param('ticketId') ticketId: string,
    @Body({ schema: createTicketMessageRequestSchema }) body: CreateTicketMessageRequest,
  ): Promise<CustomerReplyResult> {
    return this.tickets.reply(tenant, this.parseTicketId(ticketId), body, request.ip);
  }

  private parseTicketId(value: string): string {
    const parsed = ticketIdSchema.safeParse(value);
    if (!parsed.success) throw new NotFoundException();
    return parsed.data;
  }
}
