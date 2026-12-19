import type { MembershipRole, TicketMessageRecord, TicketRecord } from '@resolveai/database';
import type {
  CustomerTicketSummary,
  MembershipRoleName,
  MessageVisibility,
  StaffTicketMessage,
  StaffTicketSummary,
} from '@resolveai/validation';

// @resolveai/validation cannot depend on the database, so its response types write out the ticket
// status, message visibility and role lists by hand (frontend foundation, FE-1). This file compares
// them with the database types in BOTH directions. The checks are compile-time: `pnpm typecheck`
// (part of `pnpm check`) fails the moment a status, visibility or role is added to or removed from
// one side only. The test below only keeps the file in the Vitest run.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const statusMatches: Equal<CustomerTicketSummary['status'], TicketRecord['status']> = true;
const staffStatusMatches: Equal<StaffTicketSummary['status'], TicketRecord['status']> = true;
const visibilityMatches: Equal<MessageVisibility, TicketMessageRecord['visibility']> = true;
const staffVisibilityMatches: Equal<StaffTicketMessage['visibility'], TicketMessageRecord['visibility']> = true;
const rolesMatch: Equal<MembershipRoleName, MembershipRole> = true;

describe('response types shared with the web app', () => {
  it('use the same statuses, message visibilities and roles as the database (checked by the compiler)', () => {
    expect([statusMatches, staffStatusMatches, visibilityMatches, staffVisibilityMatches, rolesMatch]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });
});
