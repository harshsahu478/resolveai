import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { ActiveMembershipBySlug } from '@resolveai/database';
import type { Request } from 'express';

/**
 * Which kind of membership a route tree serves (PRD §3.1, §3.2): `staff` for `/app/:orgSlug`
 * (admin ⊇ manager ⊇ agent, D10) and `customer` for `/portal/:orgSlug`. Customer is a separate,
 * non-staff role, so neither kind can use the other's routes.
 */
export type TenantRouteKind = 'staff' | 'customer';

/** The organization and membership a request was verified for. */
export interface RequestTenant extends ActiveMembershipBySlug {
  readonly userId: string;
}

export type TenantRequest = Request & { tenant?: RequestTenant };

/** Metadata key set by `@TenantRoute` (org-membership.guard.ts). */
export const TENANT_ROUTE_KIND = Symbol('TENANT_ROUTE_KIND');

/** The verified tenant of a request behind `@TenantRoute`. */
export const CurrentTenant = createParamDecorator((_data: unknown, context: ExecutionContext): RequestTenant => {
  const tenant = context.switchToHttp().getRequest<TenantRequest>().tenant;
  // Only reachable if a handler uses @CurrentTenant() without @TenantRoute(): a bug, so a 500.
  if (!tenant) throw new Error('CurrentTenant used on a route without @TenantRoute');
  return tenant;
});
