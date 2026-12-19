import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrgMembershipGuard } from '../tenancy/org-membership.guard.js';
import { CustomerTicketsController } from './customer-tickets.controller.js';
import { CustomerTicketsService } from './customer-tickets.service.js';
import { StaffTicketsController } from './staff-tickets.controller.js';
import { StaffTicketsService } from './staff-tickets.service.js';

/** Tickets over HTTP: the customer routes (M3-3) and the staff read routes (M3-4); staff writes come in M3-5. */
@Module({
  imports: [AuthModule],
  controllers: [CustomerTicketsController, StaffTicketsController],
  providers: [CustomerTicketsService, StaffTicketsService, OrgMembershipGuard],
})
export class TicketsModule {}
