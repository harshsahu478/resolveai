// What the API answers, as types (frontend foundation, FE-1; ARCHITECTURE §4, ADR-10).
//
// These are the response shapes the web app and the API share, so a field renamed on one side
// stops the typecheck on the other. Types only: no runtime code, and the web app does not parse
// responses with them (the API remains the authority).
//
// This package has no dependency on the database or the domain, so the status, visibility and role
// lists are written out here. `response-types.spec.ts` in apps/api compares them with the database
// types in both directions, so a status added on one side fails the typecheck there.
//
// Customer views carry no person labels, no assignee, no escalation flag and no internal note
// (CUS-3, CUS-4). Staff views never carry a membership, user or organization ID next to an email.
import type { TicketStatusValue } from './ticket.js';

export type MessageVisibility = 'public' | 'internal';
export type MembershipRoleName = 'admin' | 'manager' | 'agent' | 'customer';

// --- Auth (ARCHITECTURE §6.3) -------------------------------------------------------------------

export interface SessionResponse {
  readonly user: { readonly id: string };
  /** Send back in the X-CSRF-Token header on every state-changing request. */
  readonly csrfToken: string;
}

/** `POST /auth/sign-up`: the same answer whether or not the email is registered (AUTH-6). */
export interface SignUpResponse {
  readonly status: 'verification_sent';
}

/** `POST /auth/verify-email`: the email is confirmed; no session is created, the user signs in next. */
export interface VerifyEmailResponse {
  readonly status: 'verified';
}

// --- Organizations (M2-3) -----------------------------------------------------------------------

export interface OrganizationSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export interface CreatedOrganizationResponse {
  readonly organization: OrganizationSummary;
  readonly role: 'admin';
}

/** `POST /api/v1/portal/:orgSlug/registration`: 201 for a new Customer membership, 200 if already one. */
export interface PortalRegistrationResponse {
  readonly organization: OrganizationSummary;
  readonly role: 'customer';
}

/** `GET /api/v1/app/:orgSlug/context` and `/portal/:orgSlug/context`: the verified organization and the caller's role. */
export interface TenantContextResponse {
  readonly organization: OrganizationSummary;
  readonly role: MembershipRoleName;
}

/** One chooser entry. `kind` tells the web app whether to link to /app or /portal. */
export interface MembershipEntry {
  readonly organization: OrganizationSummary;
  readonly role: MembershipRoleName;
  readonly kind: 'staff' | 'customer';
}

// --- Customer tickets (M3-3) --------------------------------------------------------------------

/** A ticket in a list, and the ticket in a create or reply response. */
export interface CustomerTicketSummary {
  readonly id: string;
  /** Display only (`RAI-1042`): never an access key (CUS-4). */
  readonly reference: string;
  readonly subject: string;
  readonly category: string | null;
  readonly status: TicketStatusValue;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CustomerTicketMessage {
  readonly id: string;
  readonly body: string;
  /** `you` for the caller's own messages, `support` for staff. No membership or user IDs. */
  readonly author: 'you' | 'support';
  readonly createdAt: string;
}

export interface CustomerTicketDetail {
  readonly ticket: CustomerTicketSummary;
  readonly messages: CustomerTicketMessage[];
}

export interface CustomerTicketPage {
  readonly items: CustomerTicketSummary[];
  readonly nextCursor: string | null;
}

// --- Staff tickets (M3-4, M3-5a, M3-5b) ---------------------------------------------------------

/** Relative to the caller: no membership ID is sent. */
export type StaffAssignment = 'unassigned' | 'you' | 'other';

/** How staff recognise a person: the verified email copied onto their membership, or null if unknown. */
export interface StaffPersonLabel {
  readonly email: string | null;
}

/** A ticket in a queue. */
export interface StaffTicketSummary {
  readonly id: string;
  /** Display only (`RAI-1042`): never an access key. */
  readonly reference: string;
  readonly subject: string;
  readonly category: string | null;
  readonly status: TicketStatusValue;
  /** What the Escalated queue lists (ESC-3). */
  readonly escalated: boolean;
  readonly assignment: StaffAssignment;
  /** Who raised the ticket. */
  readonly requester: StaffPersonLabel;
  /** Who holds it, or null when unassigned. */
  readonly assignee: StaffPersonLabel | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The ticket in the detail view: the summary plus the timestamps SLA tracking will use (TKT-8). */
export interface StaffTicketDetailTicket extends StaffTicketSummary {
  readonly firstResponseAt: string | null;
  readonly resolvedAt: string | null;
}

export interface StaffTicketMessage {
  readonly id: string;
  readonly body: string;
  /** Staff see both kinds, visually distinguished (TKT-2). */
  readonly visibility: MessageVisibility;
  /** The requester or a staff member. No membership or user IDs. */
  readonly author: 'customer' | 'staff';
  /** True for the caller's own messages. */
  readonly isYou: boolean;
  readonly createdAt: string;
}

export interface StaffTicketDetail {
  readonly ticket: StaffTicketDetailTicket;
  readonly messages: StaffTicketMessage[];
}

/** What a ticket command (claim, assign, unassign, resolve) answers: the ticket as it is now. */
export interface StaffTicketCommandResult {
  readonly ticket: StaffTicketDetailTicket;
}

/**
 * What a reply or an internal note answers (M3-5b): the message as just stored and the ticket as it
 * is now. The author is always the caller, so `author` is `staff` and `isYou` is true.
 */
export interface StaffTicketMessageResult {
  readonly message: StaffTicketMessage;
  readonly ticket: StaffTicketDetailTicket;
}

export interface StaffTicketPage {
  readonly items: StaffTicketSummary[];
  readonly nextCursor: string | null;
}

// --- Assignees (M3-5a-2) ------------------------------------------------------------------------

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
