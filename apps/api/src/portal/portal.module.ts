import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PortalRegistrationController } from './portal-registration.controller.js';
import { PortalRegistrationService } from './portal-registration.service.js';

@Module({
  imports: [AuthModule],
  controllers: [PortalRegistrationController],
  providers: [PortalRegistrationService],
})
export class PortalModule {}
