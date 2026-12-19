# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

ResolveAI is a multi-tenant B2B support workspace. Customers submit tickets through an organization's portal, staff request AI reply suggestions that are grounded in that org's own knowledge base, cited, and checked by an evidence gate, and a human must approve every AI-written public reply.

## Source of truth

- `docs/PRD.md` (v1.0) defines product requirements, release tiers (R1-A → R1-B → R1.1 → Later) and decisions D1–D12. Requirement IDs (`TEN-3`, `AI-6`, `NTF-1`, …) are stable; cite them in code comments, tests and commits.
- `docs/ARCHITECTURE.md` defines the stack, module boundaries, security model and milestones (§16).
- Both documents are approved. **Do not edit either unless the user explicitly asks.** If code and docs disagree, raise it rather than silently diverging.
- Build in milestone order (§16). Milestone 0 (foundation) is complete, with two scope items deferred (ARCHITECTURE §15.1, §16). Milestone 1 (tenancy, database security and audit foundation, tasks M1-1 to M1-4) is complete. Milestone 2 tasks M2-1 to M2-7 are complete; the pre-deploy gates below remain. Work is in **Milestone 3** (ticket workflow), in this order, each task on its own branch and PR: M3-1 `packages/domain` (pure lifecycle, permission and invariant rules; complete), M3-2 tickets schema and repositories (migrations `0008`/`0009`; complete), M3-3 customer endpoints (create, list, get, reply; complete; the CUS-2 ticket-ID cases and CUS-3/CUS-4 with one fresh user who is a customer in two fresh organizations), M3-4 staff read side (queues, detail; complete), M3-5a assign, status and resolve, M3-5b public replies and internal notes, M3-6 the TEN-11 matrix pass and TEN-7 for every ticket endpoint. M3 decisions: API only (the web app comes right after); the reference number is a per-organization integer counter shown as `RAI-<n>` on read (fixed prefix); `category` is free text, trimmed, at most 100 characters; `packages/domain` has no third-party dependency; `audit_events` plus timestamp columns (first response, resolved) replace a separate history table for now; INV-3 "unassign on deactivation" is a tested repository function with the API trigger left to TEN-10, and there is no escalation function (the `escalated` column exists and tests set it through fixtures); queues use cursor paging (default 25, maximum 100) and an escaped `ILIKE` subject search. Interpretations where the PRD is silent (M3-1): assigning a resolved ticket is allowed and it stays `resolved`; Manager+ may unassign someone else's ticket (interpretation, PRD silent); a staff public reply on a resolved ticket is allowed with no status change; a Manager+ public reply on an unassigned `open` ticket assigns the replier and applies L2 then L3, ending in `pending_customer`; a manual status change exists only as resolving (L5) and the replier's choice to stay `in_progress` (L3). M3-2 storage decisions: `resolved_at` is set when a ticket is resolved and cleared when a customer reply reopens it (L6/L7), so the first resolution time lives only in the audit trail (retention is open, DATA-3); `first_response_at` is set once, by the first public staff reply; `requester_id`, `assignee_id` and message `author_id` are membership IDs; the six `ticket.*` audit events (`created`, `assigned`, `unassigned`, `status_changed`, `escalation_cleared`, `message_added`) carry IDs, statuses and visibility only, never a subject or body. Each task adds API-level cross-org (404) tests for the endpoints it builds. Pre-deploy gates (not Milestone 2 tasks; all must be done before the demo deploy): resolve ARCHITECTURE §18 item 2 (the same-site topology, A or B, with its trusted client-IP source); record the deployed §6.3 "Verify" items (session cookies actually sent in the deployed demo, by a manual check plus a Playwright check; `token_hash` single use and JWKS key rotation on the hosted Supabase project; the bcrypt cost, or note it as provider-controlled); and the two open items below on the trusted-proxy hop count and the periodic `mailer_autoconfirm` re-check. M3 follow-up from M2-6: CUS-2's ticket-ID cases (another organization's ticket ID through the portal is 404; a customer sees only their own tickets) and CUS-3 need tickets, so they are written with the first ticket endpoints (M3-3). They use one fresh user who registers as a customer in two fresh organizations, all created through the API, not fixture X: `resolveai_app` has no DELETE, so a ticket test that commits into the shared fixture organizations `isolation-test-a`/`-b` would leave rows there for good. Ticket API tests write only into organizations they create themselves; fixtures V and Y are used only to be turned away (404/403, before any write). Open items, not yet scheduled: queue query plans were measured at 50,000 tickets in one organization: all four queues use their dedicated index with the cursor as an Index Cond (about 0.1 ms, deep pages too); the subject search is a sequential filter (about 38 ms at 50,000 rows), so add pg_trgm only when needed (that would be a migration and needs approval); staff need a requester display (a name or an email; nothing stores either, they live only in Supabase Auth) before the frontend, to be decided with the M3-5a plan together with a members-list endpoint and its display-name question (M3-4 shows staff no requester and no membership IDs); reading tickets writes no audit event, and no rate limit sits on the staff list yet (R1-B); a resend-verification endpoint with rate limiting; a periodic re-check of `mailer_autoconfirm` (the adapter checks it only at startup) before the demo deploy; sign-out during a provider outage leaves the provider session alive (503; the cookies are cleared only when the outage hits the revocation call, not when `CsrfGuard` cannot verify the access token), so consider retrying the revocation and clearing the cookies in both cases (M2-6); configure the trusted-proxy hop count (Express `trust proxy`) for the deployed topology before the demo deploy, since until then audit events record the socket address, which behind a proxy is the proxy's (§6.3); IP addresses in audit events are personal data, so decide their retention together with DATA-2/DATA-3; portal registration is open to any verified user in R1-A (D9), so abuse limits on it come with rate limiting (R1-B); CUS-5 (R1.1) will add the domain-allowlist check in the registration service, before the insert. `users` stores no email, so the check reads it from the verified access-token claims (`AccessClaims.email`, added in M2-5); plan the rest with CUS-5.

## Engineering workflow

I am a solo developer building this project while learning professional software engineering practices.

For every implementation task:

1. **Inspect:** Examine relevant existing files and documentation before proposing changes.
2. **Explain:** Briefly explain the objective and why the change is needed.
3. **Plan:** Propose a small, specific implementation plan, including files affected.
4. **Approve:** Wait for my explicit approval before modifying files.
5. **Implement:** Make only the approved changes. Avoid unrelated refactoring.
6. **Verify:** Run relevant build, lint and test commands. Never claim success without actual results.
7. **Summarize:** Explain what changed, why, verification results and any remaining risks.

Additional rules:
- Explain important technical decisions in beginner-friendly language.
- Do not generate large batches of unexplained code.
- Do not introduce dependencies or change architecture without approval.
- Never commit, push, deploy or modify finalized product/architecture documents without explicit approval.
- If an architecture decision is unclear, stop and ask rather than guessing.

## Repository layout and current state

pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`), Node ≥ 24, pnpm 12. One lockfile at the root.

- `apps/api`: NestJS 12 REST API. `apps/api` now includes configuration validation, a PostgreSQL database module, and a `/health/ready` endpoint with database connectivity checks. M2-1: every route is under `/api/v1` except `/health/ready` (`configureApp` in `src/app-setup.ts`, called by `main.ts` and by the Supertest suites); `AppModule` registers the Zod validation pipe (invalid input is 422) and `HttpErrorFilter` (unexpected errors become a generic 500 with a `requestId`; only the error class and code are logged). Tenant routes are `/api/v1/app/:orgSlug/...` (staff) and `/api/v1/portal/:orgSlug/...` (customer): `@TenantRoute('staff' | 'customer')` applies `OrgMembershipGuard` (`src/tenancy/`), which answers 401 without a user, 404 for an unknown or malformed slug or no active membership, and 403 for the wrong kind of membership, and `@CurrentTenant()` gives the verified tenant. Identity comes from the `IDENTITY_RESOLVER` port (`src/common/identity.ts`), implemented by `CookieIdentityResolver` (`src/auth/`). M2-2 auth (`src/auth/`, ARCHITECTURE §6.3): `/api/v1/auth/{sign-up,verify-email,sign-in,refresh,sign-out}` (POST) and `GET /api/v1/auth/session`. verify-email creates no session (the user signs in afterwards). Tokens live only in `__Host-ra_access`/`__Host-ra_refresh` cookies (HttpOnly, Secure, SameSite=Lax, Path=/). The global `CsrfGuard` requires, on every POST/PUT/PATCH/DELETE, an `Origin` equal to `WEB_ORIGIN` and, unless a route relaxes it with `@Csrf(...)`, `X-CSRF-Token` = base64url HMAC-SHA256(`CSRF_SECRET`, `"csrf:v1:" + sessionId`). The auth port (`AUTH_PROVIDER`, `auth-provider.ts`) is bound in `src/auth/supabase/supabase-auth.provider.ts`: `SupabaseAuthProvider` (`supabase-auth-provider.ts`, M2-5: fetch plus `jose`, ES256 JWKS verification, a fail-closed startup check that `mailer_autoconfirm` is false) when `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are both set (`readSupabaseConfig` in `config.ts`; a secret or service_role key is refused), otherwise `UnconfiguredAuthProvider` (auth endpoints answer 503). That file is the only place besides `auth-config.ts` that reads auth configuration, and `identity.spec.ts` pins it. A provider outage is `AuthUnavailableError` → 503 on the auth endpoints (`AuthService.call`) and when verifying an access token (`CookieIdentityResolver`, so guarded routes answer 503, not 401, while the keys cannot be fetched; `test/auth-outage.e2e-spec.ts`). Sign-out with an access cookie during that outage is 503 and does not clear the cookies, because `CsrfGuard` fails first. Sign-out redeems the refresh token when the access token is missing or expired, so the refresh token is revoked at Supabase too; the cookies are cleared in every case. `AccessClaims` carries the verified `email` (nothing stores it). The real-stack contract run is `supabase-auth-provider.integration.spec.ts`: it runs only when `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are exported in the shell (never read from `.env`), and CI never sets them. Tests use `InMemoryAuthProvider` from `src/auth/testing/`, which must pass `auth-provider.contract.ts` like the real adapter will. Fakes enter only through `overrideProvider` (checked by `identity.spec.ts`). The API needs `WEB_ORIGIN` and `CSRF_SECRET` (see `.env.example`); tests supply `AUTH_CONFIG` with `overrideProvider`. M2-3 (`src/organizations/`): `POST /api/v1/organizations` `{name, slug}` creates an organization with the caller as its Admin (201; a taken slug is 409, reserved slugs from `RESERVED_ORGANIZATION_SLUGS` are 422) and `GET /api/v1/organizations` is the organization chooser (the caller's active memberships with `kind: 'staff' | 'customer'`). M3-4 (`src/tickets/staff-*`): the staff read routes `GET /api/v1/app/:orgSlug/tickets?queue=mine|unassigned|escalated|all` (`queue` is required; optional `status`, `q` for the subject search, `limit` up to 100, `cursor`) and `GET /api/v1/app/:orgSlug/tickets/:ticketId` (the ticket with its whole thread, internal notes included, each message marked `public` or `internal`), both `@TenantRoute('staff')`; a customer is 403, and the service also asks the domain (`can('view_all_tickets')`). Every staff role reads every ticket (PRD §3.3, D5). The views in `staff-ticket-views.ts` are explicit field by field: assignment is `unassigned`, `you` or `other`, a message author is `customer` or `staff` plus `isYou`, and no membership ID, user ID, organization ID, raw number, requester or email is sent (none is stored; see the open item on a requester display). A list carries no message bodies. Reads write no audit event. A blank `q` means no search; `q` is at most 200 code points with no control characters. Query plans were not made a test: a plan check on seeded rows passed with no table statistics and failed once PostgreSQL had gathered them (the planner chose the `(organization_id, number)` index plus a sort, with the cursor as a filter), so such a test would be brittle; see the open item on query plans. M3-3 (`src/tickets/`): the customer ticket routes under `/api/v1/portal/:orgSlug/tickets` (`POST` create, `GET` list with cursor paging, `GET /:ticketId`, `POST /:ticketId/messages`), all `@TenantRoute('customer')` with the default CSRF policy. Responses are explicit views built field by field in `ticket-views.ts` (no row ever reaches a customer: no assignee, escalation flag, raw number or internal note; a message author is `you` or `support`; the reference is `RAI-<n>`). A `:ticketId` that is not a UUID is 404, like an unknown or another customer's ticket. Input rules are in `@resolveai/validation` `ticket.ts` (trimmed; whitespace-only, control characters, NUL and lone surrogates are rejected; lengths count code points; an empty category means none; `limit` over 100 is 422). The service uses `@resolveai/domain` (`createTicket`, `applyCommand` with `customer_reply`: L4, L6, L7) and the database repositories; a reply locks the ticket row first. `apps/api` depends on `@resolveai/domain`, and `start:dev` rebuilds it. M2-4 (`src/portal/`): `POST /api/v1/portal/:orgSlug/registration` (no body, default CSRF policy) makes the signed-in, verified caller a Customer of that organization only: 201, or 200 if already one; 404 for an unknown or malformed slug, 409 for active staff there, 403 for a deactivated membership (never reactivated). New and existing accounts sign in first; a membership is never created from an email address (CUS-1). It is not behind `@TenantRoute`, because the caller isn't a member yet. ESM. Vitest + Supertest, oxlint, Prettier. It has its own `CLAUDE.md` (an architecture precedence note) and NestJS skills in `apps/api/.claude/skills/`; read `apps/api/CLAUDE.md` and the relevant skills when working there. `apps/api/AGENTS.md` is generated NestJS guidance that doesn't need to be read.
- `apps/web`: React 19 + Vite + TypeScript (stock scaffold so far). ESLint. No test runner yet.
- `apps/worker`: a TypeScript Node process (Milestone 0 skeleton). `createWorker()` in `src/worker.ts` runs an empty tick loop with graceful shutdown; outbox polling replaces the tick in Milestone 4. Configured by `WORKER_POLL_INTERVAL_MS` (default 5000).
- `packages/database` (`@resolveai/database`): `createDatabase(url)` returns a Drizzle + `pg` pool with `ping()` and `close()`. Compiled to `dist/` (Node won't strip types under `node_modules`); `prepare` builds it on `pnpm install` and the API's `start:dev` rebuilds it. Drizzle Kit (`drizzle.config.ts`) manages the `resolveai` PostgreSQL schema (`src/schema/`) and the SQL migrations in `migrations/`: `0000` creates the schema, `0001` (hand-written) creates the runtime role `resolveai_app` and its schema privileges. `bootstrap/create-owner.sql` creates the migration owner `resolveai_owner`; an administrator runs it once per environment, it is not a migration. Tables (M1-2): `users` (global, linked to Supabase Auth by `auth_user_id`), `organizations` (unique `slug`) and `memberships` (one role per user per org); `0002` creates them and `0003` grants `resolveai_app` SELECT, INSERT and UPDATE only. `0004` (M1-3) adds the context functions `resolveai.current_org_id()`/`current_user_id()` and enables and forces RLS on `organizations` and `memberships`; `users` is global (TEN-1 allowlist) and has no RLS. `src/tenant.ts` holds the only ways to open a tenant context: `withOrganizationContext` (org + user, checks an active membership), `withSystemOrganizationContext` (org only: worker jobs and enrollment flows; its callers are allowlisted in `src/tenant-static.spec.ts`) and `withUserContext` (user only). `src/tenant-isolation.integration.spec.ts` covers S1–S5 and TEN-8 and keeps two fixture orgs (`isolation-test-a`/`-b`) in the database. `audit_events` (`0005`/`0006`, M1-4) is the append-only org audit log: `resolveai_app` has SELECT and INSERT only, RLS limits both to the context org, and `organization_id` defaults to it. Write events with `recordAuditEvent(tx, …)` from `src/audit.ts` inside the same `TenantTransaction` as the change; `before`/`after` hold IDs and changed fields only, never message bodies, document text, emails or secrets. Tickets (M3-2, `0008`/`0009`): `tickets`, `ticket_messages` (append-only, public or internal) and `ticket_counters` (the per-organization reference counter, bumped with `INSERT … ON CONFLICT DO UPDATE` in the creating transaction, so numbers have no gaps). RLS is enabled and forced on all three with org-only policies; `resolveai_app` has no DELETE, no UPDATE on messages, and UPDATE on `tickets` only for `status`, `assignee_id`, `escalated`, `first_response_at`, `resolved_at` and `updated_at` (column-level). Composite foreign keys bind requester, assignee and author to the ticket's own organization; the database cannot check that an assignee is active staff (INV-2, that stays in the domain). `src/repositories/tickets.ts` holds the ticket functions (create, reads, queues with keyset paging on `created_at DESC NULLS LAST, id DESC NULLS LAST` and an escaped `ILIKE` subject search, messages, `saveTicketChange`, and `unassignTicketsOfDeactivatedMember` for INV-3); it does not import `@resolveai/domain`, the API joins the two. The cursor carries PostgreSQL's own timestamp text, because a JavaScript `Date` loses microseconds. `src/roles.integration.spec.ts` checks both roles' attributes and privileges (TEN-5); `src/identity-schema.integration.spec.ts` checks the tables' ownership, grants and constraints. Both use the rolled-back-transaction helpers in `src/testing/integration.ts`.
- `supabase/`: the local Supabase stack's configuration (Auth and the mail catcher: `config.jsonc`, the confirmation email template `templates/confirmation.html`, `README.md`). `signing_keys.json` there is the stack's private ES256 key: git-ignored, never opened, printed or committed. See `supabase/README.md` for start, stop and memory use.
- `packages/config` (`@resolveai/config`): config files only, no code or scripts. `tsconfig.node.json` holds the TypeScript options shared by every Node project (target/lib ES2023, nodenext, strict); `oxlint.json` holds the shared oxlint rules. The API, worker and `packages/database` extend both (`"extends": "@resolveai/config/tsconfig.node.json"`, and `"extends": ["./node_modules/@resolveai/config/oxlint.json"]` in `.oxlintrc.json`) and keep only their own options locally. A new Node package should do the same. `apps/web` keeps its own Vite TypeScript setup and ESLint.
- `packages/validation` (`@resolveai/validation`): shared Zod schemas (ADR-10), built to `dist/` like `packages/database`. The only package that depends on `zod`; apps use its schemas. `ticket.ts` (M3-3, M3-4) holds the customer ticket schemas and the staff queue query schema and keeps its own copy of the status list, compared with the domain's in `apps/api` (`ticket-literals.spec.ts`; the queue list is compared with the database's `TicketQueue` there too). `organizationSlugSchema` must accept exactly what the database check accepts (same cases as I5/I6).
- `packages/domain` (`@resolveai/domain`, M3-1): pure ticket rules with no third-party runtime dependency and no imports outside the package (`purity.spec.ts` checks this): the lifecycle L1-L8 (`applyCommand`, `createTicket`), the R1-A permission matrix (`can`) and INV-2/INV-4/INV-5. It is built to `dist/` like `packages/validation`. Rejections are `forbidden` (403 in the API) or `invalid_transition` / `invalid_assignee` (422). The API depends on it from M3-3. Its role names and ticket statuses must match the database enums `membership_role` and `ticket_status`; `domain-alignment.integration.spec.ts` in `packages/database` checks both against the live database (M3-2), and `@resolveai/domain` is a devDependency of `packages/database` for that test only (run `pnpm --filter @resolveai/domain build` after changing the domain locally, since the test reads its `dist/`).
- In `packages/database`, `findActiveMembershipBySlug(tx: UserTransaction, slug)` (`src/repositories/tenancy.ts`) resolves a URL slug for the context user. `createOrganizationWithAdmin(database, …)` (`src/repositories/organizations.ts`, on the `withSystemOrganizationContext` allowlist) creates the organization, the creator's active Admin membership and the `organization.created` and `membership.created` audit events in one transaction; it returns `'slug_taken'` only for a 23505 on `organizations_slug_key`, and any other error propagates. `listActiveMembershipsForUser(tx: UserTransaction)` feeds the chooser. `registerCustomerBySlug(database, …)` (`src/repositories/portal.ts`, M2-4) looks up the organization with `withOrganizationSlugLookup` (`src/tenant.ts`; neither org nor user is set, only `app.lookup_org_slug`, which the `organizations_select_by_slug` policy from migration `0007` matches), then inserts the Customer membership and its `membership.created` event in a system context; `ON CONFLICT DO NOTHING` makes concurrent requests safe. `portal.ts` is on both the system-context and the slug-lookup allowlists in `tenant-static.spec.ts`. RLS exposes whole rows, so the lookup selects only id, name and slug, and a test pins the columns of `organizations`. `ensureUserForAuthIdentity`/`findUserByAuthIdentity` (`src/repositories/users.ts`) map an auth identity to the global `users` table; they take the `Database` itself, an approved exception for this TEN-1 global table only, and `tenant-static.spec.ts` checks that no other non-test file queries `users`. `addMemberForTest(database, {organizationId, userId, role})` in the same `testing` entry adds a membership to an organization a test created (the API cannot invite staff until TEN-10); it refuses the fixture organizations, and `tenant-static.spec.ts` allows it only in `*.spec.ts` files. The shared fixtures (orgs A/B, users U, V, W, X and Y: W is a deactivated agent in A, X is a customer in both A and B, Y is a customer in A and a deactivated customer in B, M2-6) live in `src/testing/fixtures.ts`, exported as `@resolveai/database/testing`, which only `*.spec.ts` files may import (checked in `tenant-static.spec.ts`).
- Other `packages/*` are planned per ARCHITECTURE §4: `domain`, `application`, `ai`, `shared`. Create a package only when it gets its first real code.

Databases: local development uses PostgreSQL 18 running in WSL2 (Ubuntu) on port 5433, database `resolveai_dev`; the API reads its URL from `apps/api/.env`, and WSL must be running for the integration tests to pass locally. CI uses its own disposable PostgreSQL 18 service container in GitHub Actions on port 5432, database `resolveai`. There is no pgvector yet (Milestone 4).

Local Supabase stack (M2-5): Docker Engine in WSL2 and the Supabase CLI, started by the developer from the repo root in WSL with `supabase start -x realtime,storage-api,imgproxy,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor` and stopped with `supabase stop`. In a new Ubuntu terminal run `sudo -iu $USER` first so the docker group is active. For the local stack, `SUPABASE_URL` must be exactly `http://127.0.0.1:54321` as `supabase status` prints it; the publishable key comes from `supabase status -o env`. Never put either in a committed file. The 3 HTTP tests in the real-stack spec also need `DATABASE_URL` from `apps/api/.env` (WSL PostgreSQL up); without it they are skipped.

Database roles and credentials (ARCHITECTURE §11.2):
- `resolveai_app` is the only role the API and worker use (`DATABASE_URL`). `resolveai_owner` only runs migrations (`MIGRATION_DATABASE_URL`, which must connect as `resolveai_owner`). **Never put `MIGRATION_DATABASE_URL` or any superuser URL in `apps/*` or their `.env` files.**
- `packages/database/.env` (git-ignored) holds `MIGRATION_DATABASE_URL` and, for the role tests, `DATABASE_URL` as `resolveai_app`. `drizzle.config.ts` and the role tests each read only their own key from it; shell variables win.
- `drizzle.config.ts` guards the migration URL (`src/migration-url.ts`): commands that touch a database (`migrate`, `push`, `pull`, `introspect`, `studio`) require `MIGRATION_DATABASE_URL`, and any URL that is set must log in as `resolveai_owner` or Drizzle Kit refuses to run before connecting. `db:generate` and `db:check` need no URL. Guard errors never print the URL or its credentials.
- Local setup order, run by the developer: bootstrap the owner as a superuser, set its password with `\password resolveai_owner`, run `db:migrate`, then `\password resolveai_app`, then point both `.env` files at `resolveai_app`. Never write a password into SQL files or migrations. The full first-time setup and the reset procedure are in `packages/database/README.md`. To clear accumulated test rows, the developer runs `bootstrap/reset-local-dev-database.sql` as a superuser (drop, recreate, re-grant the owner's CREATE), then `db:migrate`. Roles and passwords survive. Never re-run `create-owner.sql` for a reset.
- CI generates the owner and app passwords per run, masks them, and passes each only to the steps that need it.

Migration rules:
- Table changes go in `src/schema/`, then `db:generate`. Roles, grants, RLS and other SQL Drizzle can't express go in a hand-written migration from `db:generate:custom`, with statements separated by `--> statement-breakpoint`. Each new table's migration grants `resolveai_app` its privileges explicitly (no default privileges).
- Never edit or delete a migration that has been applied anywhere; add a new one. Drizzle records a hash but doesn't check it, so an edit would go unnoticed.
- Drizzle decides what's pending by timestamp only: a migration older than the last applied one is silently skipped. After merging branches, regenerate any migration that ended up out of order.
- Never run two `db:migrate` at the same time: Drizzle takes no lock. Running a migration against any database needs the user's explicit approval.

Not set up yet (both deferred, ARCHITECTURE v1.7):
- Supabase Storage and the rest of the local stack (§15.1). Only Auth and the mail catcher run locally (M2-5); there is no Storage or email-sending code yet. CI does not start the stack: auth stays on the fake there.
- A shared Vitest preset (§16). Only the API has a Vitest config; add a preset to `packages/config` when a second project needs custom Vitest settings.

## Commands

Standard verification, from the repo root: `pnpm check` runs lint, typecheck, test and build across all apps, in that order, and stops at the first failure. Each step is also its own root script (`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`). Run a single app with `--filter`:

```bash
pnpm install                                  # from repo root

# API (apps/api)
pnpm --filter api start:dev                   # watch mode, listens on PORT (default 3000)
pnpm --filter api build
pnpm --filter api lint                        # oxlint --type-aware
pnpm --filter api test                        # unit tests (*.spec.ts beside the code)
pnpm --filter api test:e2e                    # test/*.e2e-spec.ts
pnpm --filter api exec vitest run src/app.controller.spec.ts   # single file
pnpm --filter api exec vitest run -t "name of test"           # single test by name

# Web (apps/web)
pnpm --filter web dev
pnpm --filter web build                       # tsc -b && vite build
pnpm --filter web lint

# Worker (apps/worker)
pnpm --filter worker dev                      # node --watch src/main.ts (Node runs the TypeScript directly)
pnpm --filter worker build                    # tsc -> dist/
pnpm --filter worker start                    # node dist/main.js (build first)
pnpm --filter worker typecheck
pnpm --filter worker lint                     # oxlint --type-aware
pnpm --filter worker test
pnpm --filter worker exec vitest run src/worker.spec.ts       # single file

# Database (packages/database)
pnpm --filter @resolveai/database test        # unit tests; the role integration tests need DATABASE_URL
pnpm --filter @resolveai/database db:generate --name=<name>          # SQL migration from src/schema/ (no database needed)
pnpm --filter @resolveai/database db:generate:custom --name=<name>   # empty migration for hand-written SQL
pnpm --filter @resolveai/database db:check    # migration files and snapshots are consistent (no database needed)
pnpm --filter @resolveai/database db:migrate  # applies migrations as resolveai_owner; only with explicit approval

# Real Supabase stack (apps/api): only with SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY exported in your own shell
pnpm --filter api exec vitest run src/auth/supabase/supabase-auth-provider.integration.spec.ts
```

## Code conventions that aren't obvious

- The API is ESM-only: relative imports end in `.js`, there is no `__dirname` (use `import.meta.dirname`), and mocks are `vi.fn()`, not `jest.fn()`.
- The worker's relative imports end in `.ts` (Node runs the source directly in dev); `tsc` rewrites them to `.js` on build (`rewriteRelativeImportExtensions`). Its tsconfig has `erasableSyntaxOnly`, so syntax Node can't strip, such as `enum`, is rejected.
- `apps/api/AGENTS.md` suggests NestJS Observe, `@nestjs/outbox`, `@nestjs/bullmq` and similar packages. **ARCHITECTURE.md overrides it.** Use structured logs with OpenTelemetry console export (no hosted telemetry), an application-owned PostgreSQL outbox (no Redis/BullMQ), and Drizzle ORM.
- Domain code must not import NestJS, Drizzle, provider SDKs or vendor types. Vendors (Gemini, Supabase Auth, Supabase Storage, email) sit behind application-owned interfaces, each with a fake for tests.

## Architecture rules that span modules

These come from ARCHITECTURE.md and are enforced by tests. Read the cited sections before touching the related code.

- **Processes:** web → API (REST, `/api/v1`) → PostgreSQL. The API writes business state and an outbox row in the same transaction; the worker claims outbox rows (`FOR UPDATE SKIP LOCKED`), reloads state and re-checks tenant context. Long-running work (ingestion, embeddings, AI runs, email) never runs inside an HTTP request. Job payloads are IDs only, never authorization (§3.2, §8).
- **Tenant isolation (§7.3, §11.2, PRD TEN-1–7):**
  - The org comes from the URL slug (`/app/:orgSlug`, `/portal/:orgSlug`) and is checked against an active membership; never trust a header or body field for it.
  - Application-level org scoping is the primary control; PostgreSQL RLS is defense in depth.
  - Tenant context is set only with transaction-local `set_config('app.current_org_id', …, true)`, never at session level, and only through the helpers in `packages/database/src/tenant.ts`. Repositories take a `TenantTransaction`/`UserTransaction`, never the raw pool.
  - The runtime DB role `resolveai_app` has no `BYPASSRLS`, isn't a superuser and owns no tables; migrations run as `resolveai_owner`.
  - Another org's resource returns 404; a forbidden action on a visible resource returns 403; invalid input or an invalid transition returns 422.
- **Auth (§6.3):** Supabase Auth is called only by the API. The browser never holds Supabase tokens or keys. Sessions live in API-set `HttpOnly`/`Secure`/`SameSite=Lax` cookies, with an `Origin` check plus a synchronizer CSRF token. Memberships and roles live in ResolveAI's own tables.
- **Storage (§7.6):** Supabase Storage is reached through a stateless privileged client with the secret key that never forwards a user JWT. Every put, signed URL and delete first loads and authorizes the owning metadata row. Object keys are never accepted from clients. Nothing secret may go in `VITE_*` variables.
- **AI (§9):** Gemini is the only provider; there is no fallback. Suggestions are generated only on demand. The flow is: tenant-scoped pgvector retrieval → relevance gate (no LLM call if it fails) → cited draft → citations validated in code → separate verification call → evidence-quality score (EQS) → withhold and auto-escalate below the threshold. The approve endpoint is the **only** path that posts AI text publicly (D1, AI-8). Never show the EQS as a number or percentage.
- **Demo vs. R1:** the public demo runs on free tiers with synthetic data only, no email delivery, and a Gemini free tier that does not meet NFR-SEC-5. Don't present demo behaviour as completed R1-B functionality.


## Git Safety Policy

Git operations are controlled exclusively by the user.

- Never execute Git commands that modify repository state.
- Never run `git add`, `git commit`, `git push`, `git pull`, `git fetch`, `git merge`, `git rebase`, `git reset`, `git checkout`, `git switch`, `git stash`, `git clean`, `git cherry-pick`, or `git revert`.
- Never create, delete, rename, or modify branches, tags, remotes, Git configuration, or Git hooks.
- Never modify `.git` internals.
- Never use scripts, alternative shells, other tools, or indirect methods to bypass these restrictions.
- Read-only Git commands are allowed: `git status`, `git diff`, `git log`, and `git show`.
- The user personally handles staging, committing, pushing, pulling, merging, and all other Git state changes.
- If a task appears to require a prohibited Git operation, stop and explain the situation.

## File and Change Safety

- Inspect existing files before proposing changes.
- Never modify, overwrite, rename, or delete files without explicit user approval.
- Before implementation, identify every file that will be affected and explain why.
- Implement only the changes explicitly approved by the user.
- Never delete or overwrite existing work to simplify implementation.
- Do not modify finalized PRD or architecture documents without explicit approval.
- Never read, print, expose, or copy real secret values from environment files or credential stores.
- Never place real credentials, API keys, tokens, or passwords in source code, logs, documentation, or example files.
- Use placeholders for secrets in `.env.example`.

## Dependency Safety

- Never install, uninstall, upgrade, downgrade, or replace dependencies without explicit approval.
- Before proposing a dependency change, explain why it is needed and identify affected package manifests and lockfiles.
- Prefer existing dependencies and project capabilities when they reasonably solve the problem.
- Never independently change package managers or regenerate lockfiles.

## Database and Infrastructure Safety

- Do not initialize or configure a database, ORM, migration system, or database provider before the corresponding milestone is approved.
- Never create, modify, run, or delete database migrations without explicit approval.
- Never run destructive database commands such as reset, drop, truncate, or destructive SQL without explicit approval.
- Never deploy, modify production infrastructure, change hosting configuration, or alter CI/CD workflows without explicit approval.
- If an operation could affect production or persistent user data, stop and ask first.

## Approval Boundary

- Approval of an implementation plan does not authorize additional changes discovered during implementation.
- If implementation reveals an unexpected requirement, dependency, architecture decision, or additional file modification, stop and ask.
- Never interpret silence as approval.
- Never claim an operation succeeded unless its actual result has been verified.
- If verification fails, report the exact failure instead of hiding or working around it.
