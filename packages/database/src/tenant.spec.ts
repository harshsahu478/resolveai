// Unit tests for the tenant context helpers' input checks: an invalid ID must be rejected before
// any transaction is opened (TEN-6: a job without a valid org fails before touching data).
// The database behaviour is tested in tenant-isolation.integration.spec.ts.
import { describe, expect, it, vi } from 'vitest';
import type { Database } from './client.js';
import {
  TenantContextError,
  withOrganizationContext,
  withSystemOrganizationContext,
  withUserContext,
} from './tenant.js';

const validId = '0b6f1a52-6d3e-4c5f-9a7b-1d2e3f4a5b6c';
const invalidIds: unknown[] = ['', 'not-a-uuid', `${validId}x`, ` ${validId}`, '0b6f1a526d3e4c5f9a7b1d2e3f4a5b6c', undefined, null, 42];

function fakeDatabase() {
  const transaction = vi.fn(async () => 'transaction opened');
  const database = { db: { transaction }, ping: vi.fn(), close: vi.fn() } as unknown as Database;
  return { database, transaction };
}

async function failure(promise: Promise<unknown>): Promise<TenantContextError> {
  const error: unknown = await promise.then(
    () => undefined,
    (rejected: unknown) => rejected,
  );
  expect(error).toBeInstanceOf(TenantContextError);
  return error as TenantContextError;
}

const work = vi.fn(async () => 'work ran');

describe('tenant context helpers: ID validation', () => {
  it.each(invalidIds)('withOrganizationContext rejects organizationId %j before opening a transaction', async (id) => {
    const { database, transaction } = fakeDatabase();
    const error = await failure(
      withOrganizationContext(database, { organizationId: id as string, userId: validId }, work),
    );
    expect(error.reason).toBe('invalid_organization_id');
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(invalidIds)('withOrganizationContext rejects userId %j before opening a transaction', async (id) => {
    const { database, transaction } = fakeDatabase();
    const error = await failure(
      withOrganizationContext(database, { organizationId: validId, userId: id as string }, work),
    );
    expect(error.reason).toBe('invalid_user_id');
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(invalidIds)('withSystemOrganizationContext rejects organizationId %j', async (id) => {
    const { database, transaction } = fakeDatabase();
    const error = await failure(withSystemOrganizationContext(database, { organizationId: id as string }, work));
    expect(error.reason).toBe('invalid_organization_id');
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(invalidIds)('withUserContext rejects userId %j', async (id) => {
    const { database, transaction } = fakeDatabase();
    const error = await failure(withUserContext(database, { userId: id as string }, work));
    expect(error.reason).toBe('invalid_user_id');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('opens a transaction for valid IDs (upper-case UUIDs included)', async () => {
    const { database, transaction } = fakeDatabase();
    await withOrganizationContext(database, { organizationId: validId, userId: validId.toUpperCase() }, work);
    await withSystemOrganizationContext(database, { organizationId: validId }, work);
    await withUserContext(database, { userId: validId }, work);
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it('never puts the rejected value in the error message', async () => {
    const { database } = fakeDatabase();
    const secretLooking = 'org-name-or-token-1234';
    const error = await failure(withUserContext(database, { userId: secretLooking }, work));
    expect(error.message).not.toContain(secretLooking);
  });
});
