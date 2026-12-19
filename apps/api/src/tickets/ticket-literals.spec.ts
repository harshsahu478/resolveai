import { TICKET_STATUSES } from '@resolveai/domain';
import { TICKET_STATUS_VALUES } from '@resolveai/validation';

// @resolveai/validation has no dependency on the domain, so it keeps its own list of statuses. This
// is where the two are compared. (The domain and the database are compared in @resolveai/database.)
describe('ticket status literals', () => {
  it('the validation package lists exactly the domain statuses, in the same order', () => {
    expect([...TICKET_STATUS_VALUES]).toEqual([...TICKET_STATUSES]);
  });
});
