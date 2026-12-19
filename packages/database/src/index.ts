export { createDatabase, type Database, type DatabaseOptions, type Transaction } from './client.js';
export { type AuditActor, type AuditEventInput, recordAuditEvent } from './audit.js';
export { type ActiveMembershipBySlug, findActiveMembershipBySlug } from './repositories/tenancy.js';
export { ensureUserForAuthIdentity, findUserByAuthIdentity } from './repositories/users.js';
export {
  type ActiveMembership,
  type MembershipRole,
  TenantContextError,
  type TenantContextFailure,
  type TenantTransaction,
  type UserTransaction,
  withOrganizationContext,
  withSystemOrganizationContext,
  withUserContext,
} from './tenant.js';
