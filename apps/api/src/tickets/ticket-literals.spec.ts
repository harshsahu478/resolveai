import type { TicketQueue } from '@resolveai/database';
import { TICKET_STATUSES } from '@resolveai/domain';
import { TICKET_QUEUE_VALUES, TICKET_STATUS_VALUES } from '@resolveai/validation';

// @resolveai/validation has no dependency on the domain, so it keeps its own list of statuses. This
// is where the two are compared. (The domain and the database are compared in @resolveai/database.)
describe('ticket status literals', () => {
  it('the validation package lists exactly the domain statuses, in the same order', () => {
    expect([...TICKET_STATUS_VALUES]).toEqual([...TICKET_STATUSES]);
  });
});

describe('ticket queue literals', () => {
  it("the validation package lists exactly the database's staff queues", () => {
    // Record<TicketQueue, true> fails to compile when a queue is added to or removed from the
    // database type without this list being updated; the comparison below checks the values.
    const queues: Record<TicketQueue, true> = { mine: true, unassigned: true, escalated: true, all: true };
    expect([...TICKET_QUEUE_VALUES].sort()).toEqual(Object.keys(queues).sort());
  });
});
