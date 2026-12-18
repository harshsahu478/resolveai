import { Controller, Get } from '@nestjs/common';
import type { MembershipRole } from '@resolveai/database';
import { TenantRoute } from './org-membership.guard.js';
import { CurrentTenant, type RequestTenant } from './request-tenant.js';

/** What the web shell needs to show the current organization and role-appropriate controls (§5.3). */
export interface TenantContextResponse {
  readonly organization: { readonly id: string; readonly name: string; readonly slug: string };
  readonly role: MembershipRole;
}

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
