import { Controller, Get } from '@nestjs/common';
import type { TenantContextResponse } from '@resolveai/validation';
import { TenantRoute } from './org-membership.guard.js';
import { CurrentTenant, type RequestTenant } from './request-tenant.js';

// The response type (what the web shell needs to show the current organization and role-appropriate
// controls, §5.3) lives in @resolveai/validation.

function toResponse(tenant: RequestTenant): TenantContextResponse {
  const { id, name, slug } = tenant.organization;
  return { organization: { id, name, slug }, role: tenant.membership.role };
}

@Controller('app/:orgSlug')
@TenantRoute('staff')
export class StaffContextController {
  @Get('context')
  context(@CurrentTenant() tenant: RequestTenant): TenantContextResponse {
    return toResponse(tenant);
  }
}

@Controller('portal/:orgSlug')
@TenantRoute('customer')
export class PortalContextController {
  @Get('context')
  context(@CurrentTenant() tenant: RequestTenant): TenantContextResponse {
    return toResponse(tenant);
  }
}
