import { Module } from '@nestjs/common';
import { IDENTITY_RESOLVER, NoIdentityResolver } from '../common/identity.js';
import { OrgMembershipGuard } from './org-membership.guard.js';
import { PortalContextController, StaffContextController } from './tenancy.controller.js';

@Module({
  controllers: [StaffContextController, PortalContextController],
  providers: [OrgMembershipGuard, { provide: IDENTITY_RESOLVER, useClass: NoIdentityResolver }],
})
export class TenancyModule {}
