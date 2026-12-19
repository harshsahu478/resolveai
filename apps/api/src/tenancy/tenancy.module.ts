import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OrgMembershipGuard } from './org-membership.guard.js';
import { PortalContextController, StaffContextController } from './tenancy.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [StaffContextController, PortalContextController],
  providers: [OrgMembershipGuard],
})
export class TenancyModule {}
