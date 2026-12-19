import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrgMembershipGuard } from '../tenancy/org-membership.guard.js';
import { CustomerTicketsController } from './customer-tickets.controller.js';
import { CustomerTicketsService } from './customer-tickets.service.js';
import { StaffTicketCommandsController } from './staff-ticket-commands.controller.js';
import { StaffTicketCommandsService } from './staff-ticket-commands.service.js';
import { StaffTicketsController } from './staff-tickets.controller.js';
import { StaffTicketsService } from './staff-tickets.service.js';

/** Tickets over HTTP: the customer routes (M3-3) and the staff read routes (M3-4) and the staff commands (M3-5a); replies and notes come in M3-5b. */
@Module({
  imports: [AuthModule],
  controllers: [CustomerTicketsController, StaffTicketsController, StaffTicketCommandsController],
  providers: [CustomerTicketsService, StaffTicketsService, StaffTicketCommandsService, OrgMembershipGuard],
})
export class TicketsModule {}
