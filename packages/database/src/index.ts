export { createDatabase, type Database, type DatabaseOptions, type Transaction } from './client.js';
export { type AuditActor, type AuditEventInput, recordAuditEvent } from './audit.js';
export {
  type CreatedOrganization,
  type CreateOrganizationInput,
  createOrganizationWithAdmin,
  listActiveMembershipsForUser,
  type MembershipSummary,
} from './repositories/organizations.js';
export {
  type CustomerRegistration,
  type CustomerRegistrationOutcome,
  type PortalOrganization,
  registerCustomerBySlug,
  type RegisterCustomerInput,
} from './repositories/portal.js';
export {
  getMembershipEmails,
  listActiveStaff,
  normalizeMembershipEmail,
  type StaffMemberSummary,
} from './repositories/membership-email.js';
export { type ActiveMembershipBySlug, findActiveMembershipBySlug } from './repositories/tenancy.js';
export {
  type AddTicketMessageInput,
  addTicketMessage,
  type AssignmentCandidate,
  type AuditContext,
  createTicket,
  type CreateTicketInput,
  DEFAULT_PAGE_SIZE,
  getMembershipForAssignment,
  getTicketById,
  getTicketForRequester,
  getTicketForUpdate,
  InvalidTicketCursorError,
  listMessagesForStaff,
  listPublicMessages,
  listTicketsForRequester,
  listTicketsForStaff,
  MAX_PAGE_SIZE,
  type MessageVisibility,
  type RequesterTicketQuery,
  saveTicketChange,
  type SaveTicketChangeResult,
  type StaffTicketQuery,
  type TicketChange,
  type TicketMessageRecord,
  type TicketPage,
  type TicketQueue,
  type TicketRecord,
  type TicketStatus,
  type UnassignOutcome,
  unassignTicketsOfDeactivatedMember,
} from './repositories/tickets.js';
export { ensureUserForAuthIdentity, findUserByAuthIdentity } from './repositories/users.js';
export {
  type ActiveMembership,
  type MembershipRole,
  TenantContextError,
  type TenantContextFailure,
  type SlugLookupTransaction,
  type TenantTransaction,
  type UserTransaction,
  withOrganizationContext,
  withSystemOrganizationContext,
  withUserContext,
} from './tenant.js';
