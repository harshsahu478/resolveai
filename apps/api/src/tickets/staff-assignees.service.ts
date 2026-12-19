import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type Database, listActiveStaff, TenantContextError, withOrganizationContext } from '@resolveai/database';
import { can } from '@resolveai/domain';
import { DATABASE } from '../database/database.constants.js';
import type { RequestTenant } from '../tenancy/request-tenant.js';

/** One person a ticket can be assigned to. `id` is what `POST .../assign` takes as `assigneeId`. */
export interface StaffAssignee {
  readonly id: string;
  readonly role: 'admin' | 'manager' | 'agent';
  /** The email copy on the membership; null for memberships created before it existed. */
  readonly email: string | null;
  readonly isYou: boolean;
}

export interface StaffAssigneeList {
  readonly items: StaffAssignee[];
}

/**
 * The people a Manager+ can assign tickets to (M3-5a-2; PRD TKT-3, §3.3). The PRD does not say who
 * may see the staff list, so this is an interpretation: only those who may assign (`assign_any`,
 * Manager and Admin) get it, which keeps emails away from Agents. The route sits behind
 * `@TenantRoute('staff')` (401/404/403 for a customer); the permission is asked of the domain
 * before anything is read.
 */
@Injectable()
export class StaffAssigneesService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  async list(tenant: RequestTenant): Promise<StaffAssigneeList> {
    try {
      return await withOrganizationContext(
        this.database,
        { organizationId: tenant.organization.id, userId: tenant.userId },
        async (tx, membership) => {
          if (!can('assign_any', { kind: 'member', membershipId: membership.id, role: membership.role })) {
            throw new ForbiddenException();
          }
          const staff = await listActiveStaff(tx);
          return {
            items: staff.map(({ id, role, email }) => ({ id, role, email, isYou: id === membership.id })),
          };
        },
      );
    } catch (error) {
      if (error instanceof TenantContextError && error.reason === 'no_active_membership') throw new NotFoundException();
      throw error;
    }
  }
}
