import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrgMembershipGuard } from '../tenancy/org-membership.guard.js';
import { CustomerTicketsController } from './customer-tickets.controller.js';
import { CustomerTicketsService } from './customer-tickets.service.js';

/** Tickets over HTTP. The customer routes now; the staff routes (M3-4, M3-5) will sit beside them. */
@Module({
  imports: [AuthModule],
  controllers: [CustomerTicketsController],
  providers: [CustomerTicketsService, OrgMembershipGuard],
})
export class TicketsModule {}
