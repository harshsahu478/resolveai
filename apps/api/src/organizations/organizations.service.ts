import { ConflictException, Inject, Injectable } from '@nestjs/common';
import {
  createOrganizationWithAdmin,
  type Database,
  listActiveMembershipsForUser,
  withUserContext,
} from '@resolveai/database';
import type { CreatedOrganizationResponse, MembershipEntry } from '@resolveai/validation';
import { DATABASE } from '../database/database.constants.js';
import { isStaffRole } from '../tenancy/roles.js';

@Injectable()
export class OrganizationsService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** J1 / TEN-8: the creator becomes the new organization's Admin. A taken slug is 409. */
  async create(
    creatorUserId: string,
    creatorEmail: string,
    input: { name: string; slug: string },
    ip: string | undefined,
  ): Promise<CreatedOrganizationResponse> {
    const created = await createOrganizationWithAdmin(this.database, { ...input, creatorUserId, creatorEmail, ip });
    if (created === 'slug_taken') throw new ConflictException('That slug is already taken');
    const { id, name, slug } = created.organization;
    return { organization: { id, name, slug }, role: 'admin' };
  }

  /** TEN-8: the caller's active memberships, for the organization chooser. */
  async listForUser(userId: string): Promise<MembershipEntry[]> {
    const entries = await withUserContext(this.database, { userId }, (tx) => listActiveMembershipsForUser(tx));
    return entries.map(({ organization: { id, name, slug }, role }) => ({
      organization: { id, name, slug },
      role,
      kind: isStaffRole(role) ? 'staff' : 'customer',
    }));
  }
}
