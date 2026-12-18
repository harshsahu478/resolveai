import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Database, findActiveMembershipBySlug, withUserContext } from '@resolveai/database';
import { organizationSlugSchema } from '@resolveai/validation';
import { IDENTITY_RESOLVER, type IdentityResolver } from '../common/identity.js';
import { DATABASE } from '../database/database.constants.js';
import { TENANT_ROUTE_KIND, type TenantRequest, type TenantRouteKind } from './request-tenant.js';

const STAFF_ROLES = new Set(['admin', 'manager', 'agent']);

/**
 * Resolves `:orgSlug` to an organization the caller is an active member of (ARCHITECTURE §5.2,
 * §7.3; PRD §3.1). The organization comes only from the URL, never from headers or the body.
 *
 * - Not signed in: 401.
 * - Malformed slug, unknown slug, or no active membership there: 404, all with the same body, so
 *   a caller cannot learn whether another organization exists.
 * - Active membership of the wrong kind (a customer on /app, staff on /portal): 403. The caller
 *   is a member, so the organization's existence is no secret to them.
 *
 * The lookup runs in a user-only context. Services then open their own withOrganizationContext,
 * which checks the membership again inside that transaction.
 */
@Injectable()
export class OrgMembershipGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(IDENTITY_RESOLVER) private readonly identity: IdentityResolver,
    @Inject(DATABASE) private readonly database: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const kind = this.reflector.getAllAndOverride<TenantRouteKind | undefined>(TENANT_ROUTE_KIND, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!kind) throw new Error('OrgMembershipGuard used without @TenantRoute');

    const request = context.switchToHttp().getRequest<TenantRequest>();
    const identity = await this.identity.resolve(request);
    if (!identity) throw new UnauthorizedException();

    const slug = organizationSlugSchema.safeParse(request.params.orgSlug);
    if (!slug.success) throw new NotFoundException();

    const found = await withUserContext(this.database, { userId: identity.userId }, (tx) =>
      findActiveMembershipBySlug(tx, slug.data),
    );
    if (!found) throw new NotFoundException();

    const isStaff = STAFF_ROLES.has(found.membership.role);
    if ((kind === 'staff') !== isStaff) throw new ForbiddenException();

    request.tenant = { ...found, userId: identity.userId };
    return true;
  }
}

/**
 * Marks a controller (whose path contains `:orgSlug`) as tenant-scoped and guards it: the caller
 * must be signed in (401) and hold an active membership in the slug's organization (404 otherwise),
 * of the right kind (403 otherwise).
 */
export function TenantRoute(kind: TenantRouteKind): ClassDecorator & MethodDecorator {
  return applyDecorators(SetMetadata(TENANT_ROUTE_KIND, kind), UseGuards(OrgMembershipGuard));
}
