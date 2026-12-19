import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { type StaffListTicketsQuery, staffListTicketsQuerySchema, ticketIdSchema } from '@resolveai/validation';
import { TenantRoute } from '../tenancy/org-membership.guard.js';
import { CurrentTenant, type RequestTenant } from '../tenancy/request-tenant.js';
import type { StaffTicketDetail, StaffTicketPage } from './staff-ticket-views.js';
import { StaffTicketsService } from './staff-tickets.service.js';

/**
 * /api/v1/app/:orgSlug/tickets (M3-4; PRD §3.3, TKT-2, TKT-5). Read-only.
 *
 * `@TenantRoute('staff')` answers 401 (not signed in), 404 (unknown or malformed slug, or no
 * active membership) and 403 (a customer). The organization comes from the URL only. A ticket ID
 * that is not a UUID (a reference number such as `RAI-1042`, junk) is 404, like an unknown ID.
 */
@Controller('app/:orgSlug/tickets')
@TenantRoute('staff')
export class StaffTicketsController {
  constructor(private readonly tickets: StaffTicketsService) {}

  @Get()
  list(
    @CurrentTenant() tenant: RequestTenant,
    @Query({ schema: staffListTicketsQuerySchema }) query: StaffListTicketsQuery,
  ): Promise<StaffTicketPage> {
    return this.tickets.list(tenant, query);
  }

  @Get(':ticketId')
  get(@CurrentTenant() tenant: RequestTenant, @Param('ticketId') ticketId: string): Promise<StaffTicketDetail> {
    const parsed = ticketIdSchema.safeParse(ticketId);
    if (!parsed.success) throw new NotFoundException();
    return this.tickets.get(tenant, parsed.data);
  }
}
