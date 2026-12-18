import { Injectable } from '@nestjs/common';
import type { Request } from 'express';

/** The signed-in user, as far as ResolveAI is concerned: the `users.id`. */
export interface Identity {
  readonly userId: string;
}

/**
 * Answers "who is calling?" for a request. M2-2 replaces the implementation with one that reads
 * the API-set session cookie (ARCHITECTURE §6.3); guards depend only on this port.
 */
export interface IdentityResolver {
  resolve(request: Request): Promise<Identity | null>;
}

/** Injection token for the IdentityResolver. */
export const IDENTITY_RESOLVER = Symbol('IDENTITY_RESOLVER');

/**
 * The only production implementation until sign-in exists (M2-2): nobody is signed in, so every
 * protected route answers 401. There is deliberately no switch (env var, config flag, header) that
 * turns on a fake identity; tests replace this provider with `overrideProvider` in @nestjs/testing.
 */
@Injectable()
export class NoIdentityResolver implements IdentityResolver {
  async resolve(): Promise<Identity | null> {
    return null;
  }
}
