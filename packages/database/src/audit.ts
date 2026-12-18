// Writes organization audit events (PRD AUD-1, AUD-2; ARCHITECTURE §7.3, §11.2).
//
// An event is written inside the caller's tenant transaction, so it commits or rolls back
// together with the change it records. The organization always comes from the transaction's
// context (the column default plus RLS), never from a parameter.
//
// A failed or denied action rolls its transaction back, and its event with it: events about
// failures need their own transaction (open item, ARCHITECTURE §11.2).
import { auditEvents } from './schema/index.js';
import type { TenantTransaction } from './tenant.js';

/** A user, or the system (worker jobs). The actor is checked in application code, not by RLS. */
export type AuditActor = { readonly type: 'user'; readonly userId: string } | { readonly type: 'system' };

export interface AuditEventInput {
  readonly actor: AuditActor;
  /** `domain.event`, lowercase words joined by `_`, at most 100 characters: `ticket.status_changed`. */
  readonly action: string;
  /** `target.type` is lowercase words joined by `_`: `ticket`, `knowledge_document`. */
  readonly target: { readonly type: string; readonly id?: string };
  /** The client IP for user actions, from the trusted proxy (ARCHITECTURE §6.3). */
  readonly ip?: string;
  /**
   * Values before and after a change, where relevant (AUD-2): IDs and changed fields only.
   * Never message bodies, document text, emails, passwords or tokens (DATA-2, logging rules).
   */
  readonly before?: Record<string, unknown>;
  readonly after?: Record<string, unknown>;
}

/** Writes one event in the context organization and returns its ID. */
export async function recordAuditEvent(tx: TenantTransaction, event: AuditEventInput): Promise<{ id: string }> {
  const [row] = await tx
    .insert(auditEvents)
    .values({
      actorType: event.actor.type,
      actorUserId: event.actor.type === 'user' ? event.actor.userId : null,
      action: event.action,
      targetType: event.target.type,
      targetId: event.target.id ?? null,
      ip: event.ip ?? null,
      before: event.before ?? null,
      after: event.after ?? null,
    })
    .returning({ id: auditEvents.id });
  return { id: row!.id };
}
