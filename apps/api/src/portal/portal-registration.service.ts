import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type Database, registerCustomerBySlug } from '@resolveai/database';
import { DATABASE } from '../database/database.constants.js';

export interface PortalRegistrationResponse {
  readonly organization: { readonly id: string; readonly name: string; readonly slug: string };
  readonly role: 'customer';
}

export interface PortalRegistrationResult {
  /** True for a new membership (201), false when the caller already was a Customer there (200). */
  readonly created: boolean;
  readonly body: PortalRegistrationResponse;
}

@Injectable()
export class PortalRegistrationService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /**
   * CUS-1 / AUTH-4 / D9: makes the signed-in, verified caller a Customer of the portal's
   * organization only. Open registration in R1-A; CUS-5 (R1.1) adds an optional domain allowlist
   * in the repository, before the insert.
   *
   * - Unknown slug: 404.
   * - Active staff member there: 409 (one role per user per organization).
   * - Deactivated membership there: 403; registering never reactivates it (TEN-10).
   */
  async register(
    userId: string,
    email: string,
    slug: string,
    ip: string | undefined,
  ): Promise<PortalRegistrationResult> {
    const result = await registerCustomerBySlug(this.database, { slug, userId, email, ip });
    if (result === 'not_found') throw new NotFoundException();
    switch (result.outcome) {
      case 'staff_member':
        throw new ConflictException('You are already a staff member of this organization');
      case 'deactivated':
        throw new ForbiddenException('You cannot join this organization');
      case 'created':
      case 'already_customer': {
        const { id, name, slug: organizationSlug } = result.organization;
        return {
          created: result.outcome === 'created',
          body: { organization: { id, name, slug: organizationSlug }, role: 'customer' },
        };
      }
    }
  }
}
