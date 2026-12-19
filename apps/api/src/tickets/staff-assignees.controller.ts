import { Controller, Get } from '@nestjs/common';
import type { StaffAssigneeList } from '@resolveai/validation';
import { TenantRoute } from '../tenancy/org-membership.guard.js';
import { CurrentTenant, type RequestTenant } from '../tenancy/request-tenant.js';
import { StaffAssigneesService } from './staff-assignees.service.js';

/**
 * GET /api/v1/app/:orgSlug/assignees (M3-5a-2; PRD TKT-3, TEN-7). Read-only, so no CSRF token.
 *
 * `@TenantRoute('staff')` answers 401 (not signed in), 404 (unknown or malformed slug, or no
 * active membership) and 403 (a customer); the service answers 403 to an Agent, because only
 * Manager and Admin may assign (`assign_any`). Active staff of this organization only, unpaged.
 * Deliberately not a general members list: member management is TEN-10.
 */
@Controller('app/:orgSlug/assignees')
@TenantRoute('staff')
export class StaffAssigneesController {
  constructor(private readonly assignees: StaffAssigneesService) {}

  @Get()
  list(@CurrentTenant() tenant: RequestTenant): Promise<StaffAssigneeList> {
    return this.assignees.list(tenant);
  }
}
