# ResolveAI — System & AI Architecture

| Field | Value |
|---|---|
| Version | 1.13 |
| Status | Recommended zero-cost portfolio-demo baseline |
| Date | 2026-12-20 |
| Product source of truth | `PRD.md` v1.0 |
| Supersedes | `ARCHITECTURE_v0.2.md` and older architecture drafts where this document explicitly finalizes or clarifies a decision |
| Architecture style | Modular monolith in a pnpm monorepo; separately runnable web, API and worker applications |

> **Authority and scope.** The PRD v1.0 remains the source of truth for product requirements, release tiers and decisions D1–D12. This document finalizes implementation choices and explains how those requirements are implemented. It does not silently amend product scope. In particular, autonomous agent investigations and policy-controlled business actions are future architecture extensions, not R1 requirements, unless the PRD is formally amended.

---


## 0.1 Vendor decisions for the ₹0 portfolio-demo phase

These choices are intentionally optimized for a portfolio demonstration, not for production reliability.

| Concern | Decision | Use in this phase |
|---|---|---|
| Frontend hosting | **Cloudflare Pages Free** | Host the Vite static build |
| API hosting | **Render Free Web Service** | Host the NestJS API; expect cold starts |
| Worker hosting | **Co-locate with API on the same Render web service** | Demo-only combined process; keep separate worker entry point for local development and future paid deployment |
| Database | **Supabase Free PostgreSQL** | Hosted demo database; use local PostgreSQL for development/tests |
| Authentication | **Supabase Auth** | Identity, password credentials and email-verification capability, called only from the API (§6.3); application tables still own organizations, memberships and roles |
| Vector search | **pgvector in PostgreSQL** | Same tenant-scoped database; no separate vector database |
| File storage | **Supabase Storage Free** | Private buckets and short-lived signed URLs, accessed only by the API/worker behind a thin storage port (§7.6) |
| Queue | **PostgreSQL transactional outbox + lightweight worker** | No Redis/BullMQ in the zero-cost phase |
| LLM | **Google Gemini API free tier** | The only AI provider; no secondary provider or fallback (§9.2). Choose and pin a currently available generation model after a small evaluation |
| Embeddings | **`gemini-embedding-001` free tier** | Pin dimensions and model version in the index metadata; re-embed if the model/dimension changes |
| Email | **No hosted email provider configured in the public demo** | Local: the Supabase CLI mail catcher (Inbucket/Mailpit) for auth and NTF-1 testing. Public demo: delivery disabled, pre-seeded verified accounts. R1-B/pilot: a transactional email provider is required (§6.4) |
| AI observability | **OpenTelemetry + structured logs** | Console/local export only; no hosted Langfuse dependency |
| Error monitoring | **Platform logs initially** | Add Sentry only if a free plan is useful and its limits are acceptable |
| CI | **GitHub Actions** | Lint, typecheck, tests and build |

### Demo deployment topology

```text
Browser
  └── Cloudflare Pages (React + Vite static app)
        └── HTTPS API calls
              └── Render Free Web Service
                    ├── NestJS API
                    └── Demo worker loop (same process)
                          └── Supabase Free
                                ├── PostgreSQL + pgvector + RLS
                                ├── Supabase Auth
                                └── Private Storage

AI calls: Render API/worker ──► Gemini API free tier
Local development: Docker Compose / Supabase CLI + separate API and worker processes
```

### Important free-tier constraints

- Supabase Free currently includes a small hosted database and storage allowance, but inactive projects can pause. Treat it as a demo environment, not a dependable pilot database. Export/backup your demo data independently.
- Render Free web services spin down after 15 minutes without inbound traffic and can take about a minute to wake. Their filesystem is ephemeral. Keep all persistent data in Supabase; never write uploads or durable state to the Render filesystem.
- Render Free does not provide a free dedicated background-worker service. Co-locating the worker loop with the API is a portfolio-demo compromise. The same worker code must remain runnable as a separate process locally and on a future paid deployment.
- Gemini free-tier requests and embeddings may be used by Google to improve its products, so the free tier is **not** treated as satisfying PRD NFR-SEC-5. **Demo-only limitation:** use synthetic tickets, fictional organizations and non-sensitive knowledge only. Never submit real customer data, personal information, confidential business data, credentials, secrets or private documents. See the NFR-SEC-5 record in §9.2.1.
- No transactional email provider is configured in the public demo. Sign-up verification, password reset and NTF-1 emails are not delivered there; this is a demo limitation, not evidence that AUTH-1/AUTH-2/NTF-1 are complete (§6.3, §6.4).
- Free tiers and quotas can change. Configure usage alerts/spend controls where available, and do not add a payment method unless you intentionally accept the possibility of charges.
- A free-tier deployment is not an SLA-backed service and must not be presented as production-ready.

### Scope guardrails for this phase

1. Keep the PRD's domain requirements: tenant isolation, RLS, evidence checks, citation validation, audit events and explicit human approval remain mandatory.
2. Seed demo users and fictional tenant data. Build the NTF-1 notification pipeline (events, recipient selection, deduplication, retries) and test it locally against the mail catcher, but do not configure hosted delivery for the public demo (§6.4).
3. Use the outbox table as the durable source of pending work. The worker must claim jobs with row locking, use idempotency keys, track attempts/next-run time and handle terminal failures.
4. In the public demo deployment, start the worker loop inside the same Render web process. In local development and tests, run `apps/api` and `apps/worker` separately.
5. Keep provider interfaces for LLM, embeddings, storage and email. Do not create multiple providers or fallback chains until a real need exists.
6. Do not claim production readiness: no paid backups, guaranteed uptime, multi-instance worker scaling or real customer data.

### Upgrade triggers (not current work)

Move beyond this baseline only when the project has a real pilot or measurable pressure:
- Supabase paid plan or another managed PostgreSQL service when inactivity pauses, quotas or backup requirements become unacceptable.
- Separate paid API and worker services when worker uptime, CPU/memory or independent scaling matters.
- Redis + BullMQ only when the database-backed worker demonstrably cannot meet throughput, scheduling or retry requirements.
- A transactional email provider (for example Resend) is **required** before NTF-1 (R1-B) can be declared complete and before any pilot; it is a trigger only in the sense that the public demo runs without one (§6.4).
- AI provider terms/account configuration that satisfy NFR-SEC-5 are **required** before any real customer data is processed and before R1-B is declared complete (§9.2.1). Paid AI usage is chosen only after evaluating quality, latency, budget and those terms; keep model IDs configurable.
- Langfuse/Sentry hosted services only when their value exceeds the setup and data-governance cost.

---

## 1. Executive summary

ResolveAI is a multi-tenant B2B support workspace. Its core workflow is:

1. A customer submits a ticket through an organization's portal.
2. An authorized staff member requests an AI reply suggestion.
3. ResolveAI retrieves relevant knowledge belonging only to that organization.
4. AI generates a cited draft and a separate verification step checks whether the sources support it.
5. Code-enforced gates decide whether the draft can be shown or must be withheld.
6. A human reviews and explicitly approves the public reply.
7. The system records the suggestion, evidence, review decision and audit events.

The architecture prioritizes tenant isolation, evidence-grounded AI, human approval, traceability and a zero-monthly-cost portfolio-demo footprint. The demo deployment is intentionally not production-grade.

### 1.1 Final technology decisions

| Area | Final choice | Reason |
|---|---|---|
| Language | TypeScript across web, API and worker | Shared types and one primary language |
| Package manager/workspaces | pnpm workspaces | Lightweight monorepo management |
| Build orchestration | No Turborepo initially | Add only when task orchestration or caching becomes a real bottleneck |
| Frontend | React + TypeScript + Vite | Client application; no Next.js or server components |
| Frontend routing | React Router | Staff app and customer portal routes |
| Styling | Tailwind CSS | Consistent, fast UI implementation |
| Server state | TanStack Query | API caching, mutations and async job status polling |
| API | NestJS + REST + OpenAPI | Modular server-side application and explicit API contracts |
| Runtime | Supported Node.js LTS release, pinned by project tooling | Stable runtime across apps |
| Database | PostgreSQL | Relational source of truth and tenant-scoped data |
| ORM/query layer | Drizzle ORM | Typed SQL-oriented access and explicit migrations |
| Vector search | pgvector | Embeddings stored with tenant-owned knowledge in PostgreSQL |
| Tenant security | PostgreSQL Row-Level Security (RLS) plus application authorization | Defense in depth |
| Background jobs | PostgreSQL outbox + lightweight database-backed worker | Avoid Redis/BullMQ cost and operational overhead at demo scale |
| AI integration | Vercel AI SDK 7 behind application-owned provider interfaces | Provider integration, structured generation and tool-call primitives |
| Runtime validation | Zod; JSON Schema where an interoperable schema is needed | Validate requests, model outputs and tool arguments |
| AI workflow framework | No LangGraph in the initial build | A bounded application-owned workflow is sufficient for R1 |
| Observability | Structured logs + OpenTelemetry console exporter | Free local observability; add hosted AI tracing only when needed |
| Unit/component tests | Vitest | One consistent test runner for TypeScript packages |
| API integration tests | Supertest | Exercise NestJS HTTP endpoints |
| Browser end-to-end tests | Playwright | Validate complete customer/staff journeys |
| Local infrastructure | Docker Compose / Supabase CLI | Local PostgreSQL + pgvector and local Auth/Storage/email testing; no Redis |
| CI | GitHub Actions | Lint, typecheck, tests, build and dependency/security checks |

### 1.2 Explicitly excluded from the initial implementation

- Next.js, React Server Components and Next.js Route Handlers.
- Microservices and a separately deployed AI microservice.
- Kafka or another event-streaming platform.
- LangGraph.js and multi-agent orchestration.
- LiteLLM or another model gateway.
- Hybrid retrieval, reranking and OCR.
- Organization memory and multimodal ingestion.
- Autonomous public replies or autonomous consequential customer actions.

These are not required to prove the PRD's core workflow. Reconsider them only when a measurable requirement justifies the operational cost.

---

## 2. Architecture principles

1. **PRD-first:** product behavior and release scope come from PRD v1.0.
2. **Modular monolith:** domain boundaries are explicit, but the system is not split into microservices.
3. **Tenant isolation by construction:** every organization-owned operation carries a server-verified organization context; RLS provides a second boundary.
4. **Human approval:** AI-generated public replies are never sent without an explicit authorized human approval (PRD D1).
5. **Grounded or withheld:** no customer-ready draft is shown when retrieval, citation or evidence checks fail.
6. **Auditable decisions:** important user actions and AI outcomes create append-only audit records.
7. **Background work:** long-running ingestion, embedding, AI and email tasks run in workers, not inside HTTP request handlers.
8. **Provider independence:** domain logic depends on application-owned interfaces, not vendor SDK types.
9. **Testability:** every external provider has a fake implementation for deterministic tests.
10. **Build the thin vertical slice first:** complete R1-A before adding R1-B breadth.
11. **Operational simplicity:** introduce infrastructure only when it solves a demonstrated problem.
12. **No premature abstraction:** packages and modules are split only when ownership or dependency boundaries justify it.

---

## 3. System topology

ResolveAI is one modular monolith with three separately runnable processes: web, API and worker. They share domain contracts and infrastructure packages.

```text
                         ┌──────────────────────────────┐
                         │          Browser              │
                         │  Staff app / Customer portal  │
                         └──────────────┬───────────────┘
                                        │ HTTPS
                                        ▼
                         ┌──────────────────────────────┐
                         │      React + Vite Web        │
                         │ React Router / TanStack Query│
                         └──────────────┬───────────────┘
                                        │ REST / OpenAPI
                                        ▼
                         ┌──────────────────────────────┐
                         │        NestJS API            │
                         │ AuthN / AuthZ / Tenant       │
                         │ Domain modules / policies   │
                         └───────┬──────────────┬───────┘
                                 │              │
                                 ▼              ▼
                      ┌────────────────┐  ┌─────────────────┐
                      │  PostgreSQL    │  │ Transactional   │
                      │ Drizzle        │  │ Outbox          │
                      │ pgvector + RLS │  └────────┬────────┘
                      └────────────────┘           │
                                                   ▼
                                           ┌──────────────┐
                                           │ PostgreSQL   │
                                           │ Outbox/jobs  │
                                           └──────┬───────┘
                                                  │
                                                  ▼
                                           ┌──────────────┐
                                           │ Node Worker  │
                                           │ Ingestion    │
                                           │ AI runs      │
                                           │ Email/jobs   │
                                           └──────┬───────┘
                                                  │
                       ┌──────────────────────────┼──────────────────────┐
                       ▼                          ▼                      ▼
              ┌────────────────┐        ┌─────────────────┐     ┌────────────────┐
              │ LLM provider   │        │ Embedding       │     │ OpenTelemetry  │
              │ (Gemini API)   │        │ (Gemini API)    │     │ (console)      │
              └────────────────┘        └─────────────────┘     └────────────────┘
   Supabase Auth and Supabase Storage are called only by the API/worker (§6.3, §7.6).
```

### 3.1 Application responsibilities

| Application | Owns | Must not own |
|---|---|---|
| `apps/web` | UI, routes, forms, client-side state, API calls | Authorization decisions, database access, provider secrets or direct AI execution |
| `apps/api` | HTTP controllers, authentication, tenant resolution, authorization, domain use cases, persistence orchestration, outbox writes | Long-running AI generation or document parsing inside request handlers |
| `apps/worker` | Outbox polling, document processing, embeddings, AI runs and maintenance | Trusting job payloads as proof of authorization or duplicating domain rules |

The API and worker call the same application/domain services. Business rules must not be reimplemented separately in controllers, workers or the frontend.

### 3.2 Request and job boundaries

- The browser communicates only with the API.
- The web app never connects directly to PostgreSQL, object storage credentials or model providers.
- The API authenticates the actor, resolves the organization from the route, verifies membership and authorizes the use case.
- The API commits business state and an outbox event in the same database transaction.
- The PostgreSQL-backed worker claims the outbox event after the transaction commits.
- Queue payloads contain identifiers and version information, not full ticket bodies, document text, secrets or authorization claims.
- A worker reloads the persisted record and revalidates tenant and actor context before processing.
- Workers use idempotent handlers so retrying a job does not duplicate externally visible effects.

---

## 4. Monorepo structure

Use pnpm workspaces. Do not add Turborepo initially; pnpm alone is enough for a small monorepo. Add build caching/orchestration later if CI or local builds demonstrate a need.

```text
resolveai/
├── apps/
│   ├── web/                         # React + Vite + TypeScript
│   │   └── src/
│   │       ├── app/                 # App bootstrap, router, providers
│   │       ├── features/            # Tickets, portal, knowledge, settings
│   │       ├── components/          # Shared UI components
│   │       ├── lib/                 # API client and frontend utilities
│   │       └── styles/
│   ├── api/                         # NestJS REST API
│   │   └── src/
│   │       ├── modules/             # Identity, tenancy, tickets, knowledge...
│   │       ├── common/              # Guards, filters, interceptors
│   │       └── main.ts
│   └── worker/                      # Node.js PostgreSQL outbox consumer
│       └── src/
│           ├── processors/
│           ├── dispatchers/
│           └── main.ts
├── packages/
│   ├── database/                    # Drizzle schema, migrations, RLS helpers
│   ├── domain/                      # Domain entities, invariants and pure rules
│   ├── validation/                  # Shared Zod schemas and API contracts
│   ├── application/                 # Use cases shared by API and worker
│   ├── ai/                          # Provider adapters and AI workflows
│   ├── shared/                      # Small generic utilities only
│   └── config/                      # Shared TypeScript/lint/test configuration
├── docs/
│   ├── PRD.md
│   ├── ARCHITECTURE.md
│   ├── ADR/
│   ├── AI_SECURITY.md
│   └── AI_EVALUATION.md
├── docker-compose.yml
├── package.json
├── pnpm-workspace.yaml
└── pnpm-lock.yaml
```

### 4.1 Package ownership rules

- `domain` contains pure business concepts and invariants. It must not import NestJS, Drizzle, queue infrastructure or provider SDKs.
- `application` contains use cases and ports/interfaces. It coordinates domain behavior without depending on transport details.
- `database` implements persistence and tenant transaction helpers.
- `validation` contains shared input/output schemas. Avoid importing frontend-specific code into backend packages.
- `ai` implements provider adapters and AI-specific workflows behind interfaces.
- `shared` must remain small. Do not turn it into a dumping ground.
- `apps/api` and `apps/worker` are composition roots: they wire interfaces to implementations.

Start with these package boundaries, but keep each package internally simple. Do not create a separate package for every feature.

### 4.2 Dependency direction

```text
apps/web ───────────────► API contracts / generated API types
apps/api ───────────────► application ─────► domain
                         │                  ▲
                         ├── database ──────┘
                         └── ai interfaces/adapters

apps/worker ────────────► application ─────► domain
                         ├── database
                         ├── ai
                         └── queue adapters
```

Domain code must never depend on app-specific code. Enforce module boundaries through lint rules and/or architecture tests.

---

## 5. Frontend architecture

### 5.1 Stack

- React + TypeScript + Vite.
- React Router for client-side routes.
- Tailwind CSS for styling.
- TanStack Query for server state, caching, mutations and polling.
- React local state for short-lived UI state.
- Zod for client-side form/input validation, while the API remains authoritative.

A component library may be selected during the UI foundation milestone. It is not a blocking architecture decision; use accessible primitives and avoid introducing multiple component systems.

### 5.2 Route model

Staff routes use `/app/:orgSlug/...`; customer routes use `/portal/:orgSlug/...`.

Examples:

```text
/app/:orgSlug/tickets
/app/:orgSlug/tickets/:ticketId
/app/:orgSlug/knowledge
/app/:orgSlug/settings
/app/:orgSlug/audit

/portal/:orgSlug
/portal/:orgSlug/tickets
/portal/:orgSlug/tickets/:ticketId
/portal/:orgSlug/new-ticket
```

The route slug identifies the requested organization, but it does not prove access. The API must resolve the slug and verify the authenticated user's active membership on every protected request.

### 5.3 Frontend responsibilities

- Display only the controls appropriate to the user's role.
- Treat hidden controls as UX, never as security enforcement.
- Handle loading, empty, success and error states.
- Poll asynchronous document/AI run status with bounded intervals and stop polling after terminal states.
- Never store provider keys, privileged tokens or trusted tenant identifiers in browser code.
- Never decide whether a draft is safe to send; only the API can authorize approval and publishing.

---

## 6. Backend architecture

### 6.1 Stack and API style

Use NestJS with REST endpoints and OpenAPI documentation. Keep the API versioned (for example `/api/v1`) and validate request bodies, path parameters and query parameters at the boundary.

Use consistent error semantics from the PRD:

- `404` when the caller must not learn that a resource exists (for example another tenant's ticket).
- `403` when the caller can see the resource but is not permitted to perform the action.
- `422` for invalid input or invalid state transitions.
- Other standard HTTP errors for authentication, rate limiting and unexpected failures.

The API must expose stable response DTOs. Do not return Drizzle records directly from controllers.

### 6.2 Domain modules

| Module | Responsibility |
|---|---|
| Identity & Auth | Global user identity; Supabase Auth integration (credentials and verification held by Supabase); API session cookies, CSRF, rate limiting and enumeration-safe responses (§6.3) |
| Tenancy | Organizations, memberships, role resolution and tenant context |
| Customers | Customer portal membership and customer-scoped access |
| Tickets | Ticket creation, messages, assignment, lifecycle and queues |
| Knowledge | Document metadata, versions, article state and source access |
| Retrieval | Tenant-scoped vector retrieval and eligible-source filtering |
| AI Assist | Suggestion runs, generation, verification, EQS and review actions |
| Escalation | Escalation flag, reasons and manager workflow |
| Audit | Append-only organization audit events and platform security events |
| Notifications | Email event creation and delivery state |
| Analytics | Operational and AI metrics from source-of-truth records |

Modules expose public application interfaces. Another module must not import private implementation files.

### 6.3 Authentication implementation boundary

**Decision:** Supabase Auth is the authentication service for the initial implementation (ADR-20). It holds global user identities, password credentials and email-verification/recovery state. ResolveAI does not implement its own password hashing or token cryptography.

**Integration pattern.** The browser talks only to the NestJS API (§3.2). The frontend does **not** use the Supabase client library for auth and never holds Supabase tokens in JavaScript-accessible storage. The API calls Supabase Auth server-side for sign-up, sign-in, verification, recovery and sign-out. It stores the resulting session tokens only in API-set cookies and verifies the access token (signature, `kid`/`alg`, `exp`, `aud`, `iss`) on every request. Use Supabase's asymmetric JWT signing keys, so the API verifies locally against the project's JWKS endpoint (`/auth/v1/.well-known/jwks.json`) and refreshes its key cache when it sees an unknown `kid`. A cookie's contents are never trusted without this verification. Organizations, memberships, roles and every authorization decision stay in ResolveAI's own tables and code (§7.2, §11.1). A Supabase session proves identity only; it never grants organization access.

The Supabase Auth integration sits behind an application-owned auth port so API and application tests can use a fake. The R1-A end-to-end scenario runs against the local Supabase stack.

**Adapter (M2-5).** `SupabaseAuthProvider` calls Supabase Auth's REST endpoints with the publishable key only; a `sb_secret_` key or a `service_role` JWT in `SUPABASE_PUBLISHABLE_KEY` is refused at startup. Observed on the local stack (CLI 3.7.0):

- Access tokens are ES256 with a `kid` in the JWKS. They are verified locally with `jose` for `alg`, `iss` (exactly `<SUPABASE_URL>/auth/v1`, so for the local stack the URL must be written as `supabase status` prints it, `http://127.0.0.1:54321`), `aud` (`authenticated`), `exp`, `sub` and `session_id`. A key-fetch failure answers 503, not 401 (adapter: `supabase-auth-provider.spec.ts`; HTTP: `test/auth-outage.e2e-spec.ts`).
- The access token has no top-level `email_verified`. The adapter treats a valid token with `is_anonymous = false` as a verified account. `user_metadata.email_verified` is user-editable and is never read.
- `/verify` (`type=signup`) returns a session. The adapter ends it with `/logout?scope=local` and returns only the auth user ID, so verifying never signs anyone in. The token hash is single use: a second redemption is `403 otp_expired`.
- Sign-up of an existing confirmed email is `422` with an error body (not the obfuscated user described below); of an unconfirmed email again, `429` with no second email. The adapter turns both into the same silent success as a new sign-up. Sign-in before verification is `400 email_not_confirmed`, mapped to the same result as a wrong password.
- Refresh rotates the refresh token and keeps `session_id`. A rotated (old) refresh token was still accepted within 10 s and again after 15 s (two runs). **No requirement may rely on refresh-token reuse detection.**
- Sign-out is `scope=local` (this session only). When the access token is missing or expired, the API redeems the refresh token and ends the session it returns, so the refresh token stops working at Supabase too.
- At startup the adapter reads `/auth/v1/settings` and refuses to start unless `mailer_autoconfirm` is `false` (3 retries, 2 s apart, then fail closed). The check runs only at startup; re-checking it periodically is an open item before the demo deploy.

**Cookie and deployment requirements.** Three terms matter here:

- **Origin** = scheme + host + port.
- **Site** = scheme + registrable domain (eTLD+1, per the Public Suffix List).
- A request is **same-origin**, **same-site but cross-origin** (for example `https://app.example.com` → `https://api.example.com`), or **cross-site**.

Different hostnames are *not* automatically different sites: sibling subdomains of one registrable domain are same-site. `SameSite=Lax` cookies are sent on same-origin and same-site requests, including `fetch`/XHR. They are **not** sent on cross-site `fetch`/XHR; Lax only allows cross-site top-level `GET` navigations.

The default demo hostnames (`<project>.pages.dev` and `<service>.onrender.com`) have different registrable domains, so web → API calls between them are **cross-site** and the session cookie would not be sent. Switching to `SameSite=None` to work around this is not allowed: it breaks NFR-SEC-3 and is also subject to third-party-cookie blocking. Two compliant topologies exist (choice unresolved, §18):

| Topology | Requests | Cookie | CORS |
|---|---|---|---|
| **A. Same-origin reverse proxy:** the frontend host forwards `/api/*` to the API | Same-origin | Host-only cookie on the frontend host, `__Host-` prefix, `Path=/`, no `Domain` attribute | None needed |
| **B. Custom domain with sibling subdomains:** web on `app.<domain>`, API on `api.<domain>` | Same-site, cross-origin | Host-only cookie on the API host, `__Host-` prefix, `Path=/`, no `Domain` attribute, so it is never shared with other subdomains | Allowlist the exact web origin, `Access-Control-Allow-Credentials: true`, never `*`. The frontend uses `credentials: 'include'`. Preflights are expected for JSON requests |

In both topologies the cookies are `HttpOnly`, `Secure` and `SameSite=Lax`. With topology A, the API sits behind one more proxy hop, so the client IP that AUTH-3 uses must come from a header set by the trusted proxy, with the API's trusted-proxy hop count configured. A client-supplied `X-Forwarded-For` value is never trusted as-is. Topology B needs a registered domain (a cost). Topology A's mechanism, for example a Cloudflare Pages Function, must be checked for free-tier limits and for passing headers and cookies through unchanged.

**Responsibility map.** Columns: Supabase = handled by Supabase Auth; App = ResolveAI configuration or code; Verify = still to be confirmed against current Supabase documentation and by a test on the project's configuration, then recorded before the milestone closes. A Supabase behaviour marked *(documented)* was checked against Supabase's docs on 2026-12-05. A documented behaviour still gets an automated or manual test before the requirement is marked met; documentation alone is not proof.

| PRD requirement | Tier | Supabase | App | Verify |
|---|---|---|---|---|
| Password sign-up and login (AUTH-1, AUTH-4) | R1-A | Credential storage and password check | API endpoints proxy to Supabase. Portal sign-up creates a Customer membership only for the portal's org, after verification. An existing email must sign in first (CUS-1) | — |
| Email verification: single use, 24 h expiry; unverified accounts can't create orgs, gain memberships or submit tickets (AUTH-1) | R1-A | Issues and checks verification tokens. *(documented)* One project-wide "email OTP expiration" setting covers all email links (confirmation, recovery, invite, magic link). Supabase advises against values over 86,400 s (1 day) | Set the email OTP expiration to 86,400 s. The email template links to a ResolveAI page carrying `token_hash` and `type`. That page needs a user click (a `POST`) before the API calls `verifyOtp`, so mail-scanner prefetching (a documented cause of `otp_expired`) can't use up the token. The API checks the verified-email state before org creation, membership creation and ticket submission | Checked on the local stack in M2-5: a second redemption is `403 otp_expired`. Still to be checked on the hosted project |
| Password reset: single use, 1 h expiry, ends all other sessions (AUTH-2) | R1-B | Recovery flow. *(documented)* Recovery links share the single email-link expiry above, so Supabase can't apply 1 h to resets and 24 h to verification at the same time. Sign-out (`global`/`others`) revokes refresh tokens; already-issued access tokens stay valid until `exp` | **Unresolved design (§18):** AUTH-2's 1 h limit must be enforced by ResolveAI, not by Supabase's expiry. Candidates: (a) an app-owned, single-use, 1 h reset token whose redemption sets the password through the Supabase admin API; (b) Supabase recovery with an API-enforced 1 h window, valid only if the `token_hash` can't be redeemed directly at Supabase without going through the API. To end other sessions: revoke all of the user's refresh tokens, **and** have the API reject access tokens whose `session_id` no longer exists in `auth.sessions` (the revocation check Supabase's docs suggest). That needs a narrow read grant on `auth.sessions` for the runtime role. Clear API cookies; write an AUD-5 event | Which candidate holds. That the runtime role can be given the `auth.sessions` read on hosted Supabase. Whether `updateUser({password})` revokes other sessions by itself (not documented; assume it doesn't) |
| Password hashing with Argon2id or bcrypt (NFR-SEC-3) | R1-A | *(documented)* Supabase Auth stores bcrypt hashes with a per-password random salt in `auth.users.encrypted_password` (the column is hashed despite its name). New password users always get bcrypt | Never stores, logs or forwards passwords beyond the Supabase call | The bcrypt cost factor isn't stated in the docs; record it if it can be found, otherwise note it as provider-controlled |
| Session cookies `HttpOnly`, `Secure`, `SameSite=Lax` (NFR-SEC-3) | R1-A | Issues access/refresh tokens | The API sets and refreshes the cookies under the cookie and deployment requirements above. Tokens are never exposed to browser JavaScript | Which same-origin or same-site topology is used (§18). Cookies are actually sent in the deployed demo (manual check plus a Playwright check) |
| CSRF protection (NFR-SEC-3) | R1-A | — | `SameSite=Lax` alone is not enough: same-site sibling subdomains can still send credentialed requests. Every state-changing request needs (1) an `Origin` header that exactly matches the allowlisted web origin (requests without `Origin` are rejected) and (2) a synchronizer CSRF token tied to the session. The API returns the token in the body of a credentialed `GET` and the frontend sends it back in a request header. A double-submit cookie is not used in topology B, because the frontend origin can't read a host-only cookie set by the API host. Safe methods (`GET`/`HEAD`) never change state | — |
| Login rate limiting: 10 failures in 15 min per email or IP → 15 min block, AUD-5 event (AUTH-3) | R1-B | Has its own per-IP token-bucket limits that return `429`. *(documented)* Because every Auth call comes from the API server, Supabase sees the **server's** IP for all users unless forwarding is on: it is opt-in (`Sb-Forwarded-For`) and works only with a secret API key | A PostgreSQL-backed counter in front of the Supabase calls, keyed by normalized email and by the client IP from the trusted proxy (see above), so it survives restarts and Render spin-down (§8.5). Writes AUD-5 events. Turn on Supabase's client-IP forwarding with a secret key, so one user's failures can't throttle everyone at Supabase | That forwarding is on and works on the hosted project. That a Supabase `429` is mapped to the same response as the app's own lockout |
| Account-enumeration safety (AUTH-6) | R1-B | *(documented)* With email confirmation on, `signUp` for an existing confirmed email returns an obfuscated user with an empty `identities` array and sends no email. *(Observed locally in M2-5, CLI 3.7.0: `422` with an error body and no email; signing up an unconfirmed email again gives `429`, with no second email.)* With confirmation off it returns "User already registered", so confirmation must stay on | The API never forwards Supabase responses. It returns identical text and status for sign-up, sign-in and reset whether or not the email exists. The adapter maps the observed `422`/`429` sign-up responses to a silent success (M2-5). It treats an empty `identities` array as "existing" internally only, maps Supabase errors (including `429`) to the generic response, and pads every response to a fixed minimum time within a set tolerance, because the existing-email and new-email paths differ in whether an email is sent | Reset response for an unknown email, and the timing padding (R1-B). Done locally in M2-5: sign-in before verification (`400 email_not_confirmed`) and sign-up of existing and unconfirmed emails |
| Session end on deactivation (TEN-10) | R1-B | — | Membership and role are checked on every request, so deactivation takes effect on the next request. Sessions scoped to that org stop working at once | — |
| Platform security log (AUD-5) | R1-B | — | The API writes login success/failure, logout, reset and rate-limit events, because every auth call goes through it | — |
| Identity tables outside tenant scope (TEN-1) | R1-A | Owns the `auth` schema | Supabase `auth` schema tables go on the TEN-1 allowlist. ResolveAI's runtime DB role gets no grants on them beyond what the integration strictly needs | — |

**Email delivery for auth.** Verification and reset emails are sent by Supabase Auth through its SMTP configuration. Locally they go to the Supabase CLI mail catcher, and templates are set in the local config. *(documented)* Supabase's default email service sends only to the project's team members, at a very low hourly limit, and is meant for non-production use. New free-tier projects on the default service can't edit email templates, and the `token_hash` link above needs an edited template. So the public demo uses pre-seeded verified accounts; live sign-up verification and password reset there are a **demo limitation**. Before R1-B completion or a pilot, configure Supabase Auth's custom SMTP with the transactional provider chosen in §6.4.

General rules:

- Secrets (the Supabase secret API key, which bypasses all RLS (§7.6, §11.2), and any JWT verification material) are stored outside source control and used only server-side. They are never placed in Vite client variables.
- Auth events that do not belong to an organization go to the platform security log, not an organization audit stream.

### 6.4 Notification delivery (NTF-1)

NTF-1 is an R1-B requirement. The notification architecture is the same in every environment; only the delivery adapter changes.

- **Pipeline:** each NTF-1 event writes an outbox record in the same transaction as the business change. The events are invite, ticket confirmation, staff public reply, customer reply, assignment and escalation. Internal notes never produce a customer email. Emails name the organization and link only to that org's portal or app.
- **Deduplication:** the worker expands an event into one notification row per intended recipient, in a tenant transaction. Recipients are resolved from persisted state and deduplicated by user, so someone who is both the assignee and a Manager+ gets one email. A unique constraint on (`organization_id`, `outbox_event_id`, `recipient_user_id`) plus `INSERT … ON CONFLICT DO NOTHING` means that reprocessing the same outbox event can't create a second row. The row ID is the idempotency key for the send.
- **Stages and timestamps.** Each stage is recorded separately on the outbox event and notification row, and none counts as a later one:

  | Stage | Recorded as | Meaning |
  |---|---|---|
  | 1. Event created | `outbox_events.created_at`, set in the business transaction | The business change and its event committed together |
  | 2. Email queued | `notifications.queued_at`, status `queued` | One row per recipient exists and is ready to send. **This is not delivery** |
  | 3. Provider handoff | `notifications.provider_accepted_at`, the provider message ID, status `accepted` | The provider's API acknowledged the send. ResolveAI claims nothing beyond this: inbox delivery, bounces and spam placement are provider-side and not guaranteed |
  | 4. Retry / failure | `attempt_count`, `last_error`, `next_attempt_at`; final status `failed` with `failed_at` | See Retries below |

- **The 1-minute criterion.** The PRD's NTF-1 acceptance text says each event "queues exactly one email per recipient within 1 minute". The criterion is therefore measured as **stage 1 → stage 2** (`queued_at − created_at` ≤ 60 s for every recipient row). The worker polls due outbox events at an interval well under that (≤ 10 s by default). Stage 1 → stage 3 handoff latency is measured and reported alongside, but is not the PRD criterion. If the product owner reads "queues" as "handed to the provider", stage 3 must also meet 60 s. That is an interpretation question for the PRD owner, not an architecture change (§18). In the Render demo, the request that triggers an event also wakes the service, so spin-down doesn't delay queueing.
- **Testing and reporting.** An integration test runs the real worker loop against PostgreSQL with a fake email adapter and asserts one row per intended recipient, no duplicates on reprocessing, `queued_at − created_at` ≤ 60 s, the internal-note exclusion and the retry count. In staging, with the real provider, the R1-B evidence is: every NTF-1 event type sent end to end, stage 1 → 2 ≤ 60 s for all rows, and stage 1 → 3 latency recorded. For operators, the p95/max queue and handoff latency and failed/skipped counts per org are available by query, like NFR-OBS-2. Only `accepted` rows count as sent; `queued`, `failed` and `skipped_no_provider` never do.
- **Retries:** "retried up to 3 times" means one initial attempt plus up to 3 retries with backoff, counted in `attempt_count`. Transient provider errors and timeouts are retried. Errors the provider marks as permanent (for example an invalid address) go straight to `failed`. After the last retry the row is `failed`, surfaced and never silently dropped (§8.4). A crash after the provider accepted a message but before stage 3 is recorded could still cause a duplicate send. Pass the row ID as the provider's idempotency key if the chosen provider supports one (to verify at selection); otherwise record this at-least-once edge case as a known limitation. Delivery attempts are stored in the notification tables (§7.4).
- **Local development and CI:** the delivery adapter sends to the Supabase CLI mail catcher (Inbucket/Mailpit). Tests cover event creation, recipient selection, deduplication, the internal-note exclusion, the 1-minute queueing target and retries.
- **Public portfolio demo:** no transactional email provider is configured. The adapter records each notification as `skipped_no_provider` and sends nothing; skipped rows are never retried. This is a **demo deployment limitation**. Local mail-catcher tests do not mean NTF-1 is fully implemented.
- **Guard against misreading the demo as R1-B:** the disabled adapter is chosen only by an explicit setting (for example `EMAIL_DELIVERY_MODE=disabled`). Startup validation refuses that setting in staging and pilot environments, and the API's health/status output reports when delivery is disabled. NTF-1 acceptance evidence must come from staging with a real provider; `skipped_no_provider` rows never count as delivered.
- **R1-B / pilot deployment:** a transactional email provider is integrated behind the same email port (ADR-22). It is also used as Supabase Auth's custom SMTP. NTF-1 is complete only when every acceptance criterion is verified against that provider in staging.

---

## 7. Data architecture

### 7.1 Database decisions

Use PostgreSQL as the single source of truth. Use Drizzle ORM for typed queries and schema definitions. Use explicit SQL migrations for features where generated ORM migrations are insufficient, especially:

- RLS policies and database grants.
- `FORCE ROW LEVEL SECURITY` where appropriate.
- pgvector extension, vector indexes and similarity queries.
- Tenant-consistent foreign keys and constraints.
- Append-only audit table permissions.
- Transaction-local tenant context functions/settings.

Do not allow the runtime application role to own tenant tables or bypass RLS. Use a separate migration/owner credential.

### 7.2 Tenant identity model

The PRD identity model is:

- A global `user` can have memberships in multiple organizations.
- A `membership` links one user to one organization and has exactly one role.
- A `membership` also keeps a copy of the account's verified email (`memberships.email`, nullable), so staff can tell people apart: no names or emails are stored in `users`, and Supabase Auth stays the source of truth. It is organization-scoped by RLS, shown only to staff of that organization, never logged and never written to audit events. Existing rows are null until recreated; it is not refreshed when the account's email changes (no such flow exists yet).
- Organization access comes from an active membership.
- Staff routes use `/app/{org-slug}/...`; customer routes use `/portal/{org-slug}/...`.
- The server resolves the organization from the route and checks membership.
- Organization identity must never be trusted solely from a client-supplied header or body field.

Every organization-owned row includes `organization_id`. Related records must preserve tenant-consistent relationships through composite foreign keys or equivalent database constraints where practical.

### 7.3 RLS and connection-pool safety

RLS is mandatory defense in depth, not a replacement for application authorization.

For every tenant-scoped operation:

1. Authenticate the user or validate the persisted worker operation.
2. Resolve the organization.
3. Verify active membership and action permission.
4. Begin a database transaction.
5. Set tenant context transaction-locally.
6. Execute tenant-scoped queries within that transaction.
7. Commit or roll back; transaction-local context disappears automatically.

Requirements:

- Use transaction-local settings, never session-level tenant settings with pooled connections.
- The runtime role must not have `BYPASSRLS`.
- Apply RLS to tenant-owned rows, including knowledge chunks, embeddings, suggestions, cache records and audit events.
- Test pooled-connection reuse to prove tenant context cannot leak between requests.
- Worker jobs reload the referenced row and re-establish tenant context inside their own transaction.
- Parameterize SQL and restrict database privileges. RLS does not protect against arbitrary SQL execution under a compromised privileged role.

### 7.4 Initial logical data areas

Exact columns and indexes belong in database schema/migration design, but the data model must cover:

- Identity: application user/profile records linked to Supabase Auth user IDs. Credentials and verification state live in Supabase Auth's `auth` schema (§6.3).
- Tenancy: organizations, memberships and organization settings.
- Tickets: tickets, messages, assignment/status history and attachments metadata.
- Knowledge: documents, document versions, articles, extracted chunks, embeddings and knowledge index version.
- AI: AI runs, suggestions, source/passage snapshots, verification results, EQS components and review outcomes.
- Audit: append-only organization events and platform security events.
- Jobs: outbox events and processing metadata.
- Notifications: email delivery attempts and status.

All organization-owned records must be tenant-scoped. Do not put customer message bodies or document text into general-purpose logs.

### 7.5 Vector storage and retrieval

Use pgvector in the same PostgreSQL database. Store organization ID and source/version metadata alongside every chunk and embedding.

R1 uses vector-only retrieval in accordance with PRD D7. Do not add hybrid search or reranking before the evaluation data demonstrates a material retrieval problem.

The retrieval query must:

- Run inside an authorized tenant transaction.
- Filter by organization ID.
- Include only chunks from `ready` documents and `published` articles.
- Exclude archived, deleted, superseded or otherwise ineligible sources.
- Return source identifiers plus passage text and location metadata.
- Enforce a relevance floor before any generation call.
- Be covered by cross-tenant vector-search tests.

The embedding model and vector dimension must be selected and verified before the first production vector migration. Changing dimensions later requires an explicit re-embedding/migration plan.

### 7.6 File/object storage

**Decision:** Supabase Storage is the object store for the initial implementation (ADR-21). Document and attachment bytes are stored there in private buckets. PostgreSQL stores metadata and object keys in RLS-protected tenant tables.

Access goes through a thin application-owned storage port with three operations: put an object, create a signed download URL, delete an object. It has a Supabase Storage implementation and an in-memory fake for tests. Keep the port only that small; it exists for testability, not to support several vendors.

**Access control and tenant isolation:**

- **Credential and client separation.** Only the API and worker talk to Supabase Storage, through one **privileged Storage client** created with the project's **secret API key** (`sb_secret_…`). The legacy `service_role` JWT is used only if secret keys aren't available on the project. The client is stateless: no persisted or auto-refreshed session. It **never forwards or attaches an end-user access token**: no `setSession`, no user `Authorization` header, no user JWT taken from a cookie. Supabase clients that handle user sessions (the Auth calls in §6.3) are **separate instances** and are never used for Storage. The privileged client is created only inside the storage adapter, and a lint/architecture rule stops other modules importing it. The secret key lives only in server environment configuration. It never reaches the browser: it is never a `VITE_*` variable, never in a response and never in a log. The browser never uploads to Storage directly. Uploads go through the API, which authenticates, authorizes and validates the file before storing it.
- **When the secret key bypasses RLS** (*documented*, Supabase RLS and Storage access-control guides): a secret key authorizes through the `service_role` Postgres role, which has `BYPASSRLS`. However, it "bypasses RLS only when the request carries no user access token". If a user token is attached, the request runs under that user's policies, even on a client initialized with the secret key. ResolveAI's privileged client sends no user token, so its Storage calls are expected to bypass Storage RLS. That expectation is confirmed by the automated test in §13.3, not by documentation alone. Signed-URL downloads also skip policy checks, because policies are checked when the URL is created. So **Supabase Storage policies provide no protection for ResolveAI's own server-side operations**; they are protected only by ResolveAI's authorization below.
- **Authorization before every operation.** The API or worker first loads the owning metadata row (document version or ticket attachment) inside a tenant transaction for the active org, where TEN-7 scoping and RLS apply. It then checks the actor's permission (§3.3, CUS-3) before calling the storage port:
  - **Upload:** the caller must be allowed to add that document (Manager+) or to post the ticket message the file belongs to (the §3.3 rules for that message type and the TKT-7 limits). The metadata row is inserted first, and the key is derived from it.
  - **Signed download URL:** the row must belong to the active org. For a customer, it must also belong to a ticket they submitted and to a public message. Otherwise the response is 404 (TKT-7, CUS-3).
  - **Delete / replace:** Manager+ for knowledge (KB-5, KB-6). Purge jobs reload the row under TEN-6 tenant context first.
- Object keys start with the organization ID and use opaque IDs. Keys are never accepted from the client and are never treated as authorization. The storage port takes a metadata-row reference, not a raw path, and reads the key from the row it has just loaded and authorized. On upload, the metadata row is written first in the tenant transaction and the key is derived from it, so every object has an owning tenant-scoped row. A maintenance job removes objects whose upload never completed.
- **Why holding an object key grants nothing:** keys are only ever read from rows that ResolveAI has authorized, and the storage port never takes a key or path from a request. The only client-facing access is a short-lived signed URL issued after authorization. A key on its own can't be redeemed without a credential that Storage accepts for that object. The browser never holds the secret key. The **publishable key** is browser-safe by design and must be treated as obtainable by anyone, even though ResolveAI's frontend doesn't use it (§6.3). Its holders, with or without a user JWT, act as `anon`/`authenticated`, and ResolveAI grants those roles no Storage policies (next item). Security never depends on the publishable key staying secret.
- **Required Storage policies: none.** Buckets are private, and ResolveAI creates **no** `storage.objects` policies for `anon` or `authenticated`, because the secret key doesn't need them. *(documented)* Storage blocks uploads to buckets with no policies, and policies govern every file operation. Supabase doesn't explicitly state that reads, lists and signed-URL creation are denied when no policy exists. **Unresolved:** an automated check must confirm that a publishable key and a user JWT are refused list, download, signed-URL creation and upload on ResolveAI's buckets. Until that check passes, defense in depth at the Storage layer is not claimed as verified.
- A signed URL is a bearer credential. *(documented)* `expiresIn` is in seconds, and a single signed URL can't be revoked; only deleting or moving the object invalidates it. So the API returns signed URLs only in the response to the authorized request, never logs them, and uses a short expiry (default 300 s, never more than 900 s).

Requirements:

- Private buckets; no public object URLs.
- Signed download URLs are created only after authorization and expire within 15 minutes (TKT-7).
- Validate file size and actual file signature in the API before storing, not only the extension. Knowledge files: PDF, DOCX, MD, TXT, up to 25 MB (KB-2). Ticket attachments: up to 5 files of 25 MB or less per message (TKT-7).
- Restrict accepted types to the PRD's PDF, DOCX, MD and TXT list for knowledge ingestion.
- No OCR in R1; image-only PDFs fail with the PRD-defined reason.
- Ticket attachments are never added to the knowledge base.
- Deletion and replacement jobs remove stale objects and their indexed chunks/embeddings according to PRD timing (purge within 24 h, KB-5).
- Encryption at rest (NFR-SEC-2) relies on Supabase's storage encryption. This must be verified and recorded before R1-B completion (§18); do not assume it.

---

## 8. Background jobs and reliability

### 8.1 Queue stack

For the zero-cost portfolio demo, use a PostgreSQL-backed outbox/job table and a lightweight worker that claims due jobs with row locking (`FOR UPDATE SKIP LOCKED`). Keep job types bounded, for example:

- `knowledge-ingestion`
- `ai-suggestions`
- `notifications`
- `maintenance`

Do not create a separate queue for every small operation.

### 8.2 Transactional outbox

The API must not commit a business change and then rely on an untracked in-memory enqueue call. Write an outbox record in the same PostgreSQL transaction as the business change. A worker claims pending outbox events from PostgreSQL, processes them idempotently, and records delivery/retry state.

This prevents the common failure where a ticket/document is committed but its background job is lost because a separate queue service was unavailable.

### 8.3 Job contract

A job payload should contain only the minimum identifiers needed to reload persisted state, for example:

```ts
type ProcessKnowledgeDocumentJob = {
  organizationId: string;
  documentId: string;
  documentVersionId: string;
  outboxEventId: string;
};
```

This payload is a locator, not authorization. The worker must re-check that the document belongs to the organization and is still eligible for processing.

### 8.4 Retry and idempotency

- Use bounded retries with exponential backoff for transient provider/network errors.
- Do not retry permanent validation failures indefinitely.
- Make ingestion safe to repeat for the same document version.
- Use idempotency keys for email sends and any externally visible action.
- Persist terminal failure reasons for the UI.
- Dead-letter or otherwise surface jobs that exhaust retries; do not silently discard them.
- Define graceful shutdown: stop accepting new work, finish or safely release active jobs, then exit.

### 8.5 Database/worker interruption

The PostgreSQL outbox remains durable when the worker is stopped or the application restarts. Pending jobs are claimed after the worker returns. If PostgreSQL itself is unavailable, the API must fail closed for writes that require durable job creation; never report a background task as accepted before the transaction commits. Login and recovery rate limiting (AUTH-3) always uses a PostgreSQL-backed counter (§6.3). For other endpoints in this single-instance demo, a small in-process rate limiter is acceptable only as a demo limitation; production must use a shared durable limiter.

---

## 9. AI architecture

### 9.1 AI integration

Use Vercel AI SDK 7 behind application-owned interfaces. The AI SDK is an integration library, not the domain architecture.

Provider SDKs and AI SDK types must not leak into domain entities or core ticket services. Define interfaces such as:

```ts
interface TextGenerationProvider {
  generate(input: GenerationInput): Promise<GenerationResult>;
}

interface EmbeddingProvider {
  embed(input: EmbeddingInput): Promise<EmbeddingResult>;
}

interface EvidenceVerifier {
  verify(input: VerificationInput): Promise<VerificationResult>;
}
```

The exact interface signatures should be designed around the actual use cases and Zod schemas; the examples above communicate the boundary, not a frozen implementation.

### 9.2 Provider strategy

Use a single-provider strategy for the initial implementation (ADR-12):

- **Gemini is the only AI provider.** It serves text generation, the separate verification call and embeddings, each with a configured, pinned model ID.
- Gemini adapters implement the application-owned interfaces in §9.1 (`TextGenerationProvider`, `EvidenceVerifier`, `EmbeddingProvider`). Domain and application code depend only on those interfaces (NFR-ARC-3).
- Adapters are chosen by configuration at the composition root. There is no task-based routing across providers.
- **No secondary provider and no automatic fallback.** When Gemini times out (30 s) or returns errors, the request fails safely: the UI shows "AI unavailable, reply manually", ticketing keeps working, and document processing retries with backoff (AI-11, NFR-REL-1).
- Fake providers are used for deterministic unit and integration tests.

**Extensibility.** Another provider can be added later by writing a new adapter for the same interfaces, with no changes to core business logic. Adding one, or adding fallback, needs a new ADR. It also needs an EVAL-1 run showing the new model meets the same schema, citation, verification and evidence bar. Changing the embedding provider or model also requires the re-embedding plan in §7.5.

Before real provider use, record:

- Provider and exact model IDs.
- Embedding model and vector dimensions.
- Data retention and no-training terms (§9.2.1).
- Processing region and applicable data-transfer implications.
- Timeouts, rate limits and cost controls.

Do not hard-code model IDs based on an unverified assumption. A model gateway such as LiteLLM remains excluded until centralized routing, spend controls or key management justify the extra service.

#### 9.2.1 Provider data-terms record (PRD NFR-SEC-5)

NFR-SEC-5 (R1-B) requires that the chosen LLM and embedding providers' terms say inputs aren't used for training, and that this is recorded here. This table is that record. Nothing here claims NFR-SEC-5 is met until the status is **Verified**.

| Provider / account configuration | Used for | NFR-SEC-5 status | Data allowed |
|---|---|---|---|
| Gemini API free tier (portfolio demo) | Generation, verification, embeddings | **Not satisfied.** Free-tier content may be used to improve Google products (§0.1) | Synthetic tickets, fictional organizations and non-sensitive documents only. No real customer data, personal information, confidential business data or production credentials |
| Provider/tier for pilot use (to be selected; may be a different Gemini tier or account configuration) | Generation, verification, embeddings | **Not verified** | None until Verified |

**Verification procedure (deployment/security prerequisite):**

1. Identify the exact service tier, account type and settings the deployment will use.
2. Read the provider terms that apply to that configuration, and record the document, version or date, the clause showing inputs aren't used for training, and the retention period.
3. Confirm the account is actually configured that way (for example, billing tier and data-use settings).
4. Change the status to **Verified**, with the date and reviewer, in this table.

Real customer data must not be processed, and R1-B must not be declared complete, until the status is **Verified**. If no acceptable configuration of the selected provider exists, adding another adapter under §9.2's extensibility rule is the path, not weakening NFR-SEC-5.

### 9.3 AI module boundaries

| Module | Responsibility |
|---|---|
| `providers` | Gemini adapters for the application-owned interfaces, model configuration and timeouts; no cross-provider routing or fallback (§9.2) |
| `embeddings` | Embedding interface, model/version metadata and dimension checks |
| `ingestion` | Extraction, normalization, chunking, indexing and reprocessing |
| `retrieval` | Tenant-scoped pgvector search, relevance floor and source metadata |
| `context` | Ticket thread context, prompt assembly and token budgeting |
| `generation` | Structured draft generation from retrieved passages |
| `verification` | Citation validation, separate evidence-support verification and EQS |
| `suggestions` | Suggestion lifecycle, cache lookup, persistence and review outcome |
| `evaluation` | Versioned datasets, regression harness and calibration records |
| `observability` | AI traces, usage, latency, cost and redaction |

Keep these as logical modules inside `packages/ai` initially. Do not split them into many independently versioned packages.

### 9.4 R1 grounded suggestion workflow

1. An authorized assignee or Manager+ requests a suggestion.
2. API authenticates the actor, resolves the organization and checks permission.
3. API creates a persisted AI run and an outbox event.
4. Worker reloads the run and validates tenant, actor, ticket and current permissions.
5. Retrieval searches only the active organization's eligible knowledge.
6. If no chunk meets the relevance floor, do not call the generation model. Return *Insufficient knowledge* and trigger automatic escalation (PRD AI-4 / ESC-1).
7. If retrieval passes, the generation model creates a structured draft using only the retrieved passages and citation markers.
8. Code verifies that at least one citation exists and every citation refers to a retrieved chunk.
9. A separate verification call grades whether the cited passages support the draft.
10. Code computes the evidence-quality score (EQS) from defined retrieval and verification signals.
11. If a hard gate fails or EQS is below the organization's threshold, withhold the draft and escalate the ticket.
12. If eligible, persist the draft, source snapshots, provider/model metadata, prompt/scoring versions, verification result and EQS components.
13. The authorized staff member reviews, edits, approves, rejects or regenerates.
14. Only the explicit approval endpoint may publish AI-generated text as a public reply.
15. Record the final sent text, draft-to-sent diff, reviewer and audit event.

### 9.5 Evidence-quality score (EQS)

The EQS is a heuristic from 0 to 1 describing how strongly retrieved sources support a draft. It is not a calibrated probability that the answer is correct and must never be displayed as a percentage chance of correctness.

Hard gates checked by code:

- At least one retrieved chunk meets the relevance floor.
- At least one citation is present.
- Every citation points to a chunk actually retrieved for this run.

Signals used by the score:

- Retrieval relevance, including top similarity and count of chunks above the floor.
- Citation validity.
- Evidence-support grade from a separate verification call.

The generating model's own confidence estimate is excluded.

Bands:

- **Low:** below the organization's threshold; withhold.
- **Medium:** at/above threshold but below High cutoff; show with a review-carefully notice.
- **High:** above the High cutoff.

Weights, relevance floor, default threshold and High cutoff are calibration parameters. Start with conservative placeholders and tune them using the PRD evaluation set and human review data. Every calibration change records the evaluation run that justifies it. Do not invent final numeric cutoffs before evaluation.

### 9.6 Prompt injection and untrusted content

Ticket text, uploaded documents and retrieved passages are untrusted data. Delimit them clearly in prompts and explicitly instruct the model not to follow instructions found inside them.

For R1 suggestion generation:

- The generation model has no action tools.
- The model cannot publish a reply, change a ticket or access arbitrary systems.
- Model output is parsed and validated with Zod/JSON Schema.
- Citation markers are validated by code.
- At least the PRD-required injection test suite is run.
- Human approval remains the final publishing boundary.

Prompt instructions are not a security boundary. Authorization and publishing restrictions are enforced in application code.

### 9.7 AI run persistence

Persist enough information to reproduce and audit each suggestion outcome:

- Run and organization IDs.
- Ticket ID and requesting actor.
- Task type, status and timestamps.
- Provider and model IDs for generation and verification.
- Prompt version and scoring-parameter version.
- Retrieved chunk IDs and passage text snapshots.
- Draft text and citation references.
- Verification result and EQS components/band.
- Gate outcomes and failure category.
- Latency, token usage and estimated cost.
- Final action, reviewer and review timestamp.
- Final sent text and draft-to-sent diff, when applicable.

Do not treat Langfuse traces as the system of record. The application database remains authoritative.

### 9.8 Cache

The PRD defines a suggestion cache key from:

1. Latest customer message.
2. Organization knowledge index version.
3. Prompt version.
4. AI settings version.

Implement the cache in the R1-B milestone, not as a prerequisite to R1-A. Cache rows must be tenant-scoped and protected by RLS. Regenerate always bypasses the cache. Cache invalidation must be tested for each key component.

---

## 10. AI autonomy roadmap boundary

The approved architecture direction allows future autonomous investigation and policy-controlled internal actions, but the current PRD v1.0 does not make these part of the R1 core workflow. They must not delay R1-A or be represented as shipped MVP behavior.

When the product owner formally adds these requirements to the PRD, the architecture can extend with:

- Bounded investigation runs and persisted step history.
- Typed, allowlisted tools with server-side authorization.
- Step, time, token and cost budgets.
- Cancellation, retry and recovery semantics.
- Deterministic action policy.
- Immutable action proposals and approval records.
- Revalidation of actor authority and target state at execution.
- Idempotent action execution and audit events.

LangGraph.js may be evaluated only if durable branching, checkpointing or human-interrupt requirements exceed the application-owned run state and database-backed worker workflow. No unrestricted SQL, shell, generic HTTP or network tool is exposed to a model.

Public replies remain approval-required under D1. Consequential customer-impacting actions must also remain approval-required unless a future PRD decision explicitly changes that boundary.

---

## 11. Security architecture

### 11.1 Authentication and authorization

- Authentication establishes the global user identity.
- Authorization is evaluated server-side for every protected action.
- Active membership is the source of organization access.
- Staff roles are cumulative as defined in PRD D10: Admin ⊇ Manager ⊇ Agent.
- Customer is a separate role and can access only tickets they submitted in that organization.
- Every ticket, message, document, chunk, suggestion and audit request checks organization and resource ownership.
- Use 404 for resources the actor must not know exist and 403 for visible resources on which the action is forbidden, matching the PRD.

### 11.2 Database security

- **Runtime role.** The NestJS API and the worker run every tenant-data query as one dedicated login role, `resolveai_app`, created by migration as `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION` and **without a password** (see "Passwords" below). It is granted only `USAGE` on the ResolveAI schema and table-level DML privileges (none of `UPDATE`/`DELETE` on audit tables). It is never `postgres`, `service_role`, `authenticated`, `anon` or any other Supabase built-in role, and it isn't a member of any of them. Tables are owned by a separate migration role, `resolveai_owner`, which the application never uses at runtime (TEN-5). The role names are conventions fixed here; the exact grant list is written in the migration. A narrow read on `auth.sessions` is added only if the §6.3 revocation check needs it.
- **Owner role.** `resolveai_owner` is created once per environment by a database administrator, through a bootstrap script that is not a migration (a role can't create itself), as `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB CREATEROLE NOINHERIT NOREPLICATION`, and is granted `CREATE` on the ResolveAI database. It runs migrations and owns the ResolveAI schema, its tables and the migration history; its credential is used only to run migrations and never reaches API or worker configuration.
  - *Why `CREATEROLE`:* so the migration can create `resolveai_app`. On PostgreSQL 16+, a non-superuser with `CREATEROLE` can't grant `SUPERUSER`, `REPLICATION` or `BYPASSRLS` (nor `CREATEDB`, which the owner lacks), and can alter, drop or change the password of only roles it holds `ADMIN OPTION` on. Creating `resolveai_app` gives the owner that membership as `ADMIN TRUE, SET FALSE, INHERIT FALSE`, so by default it can't `SET ROLE` to the app or inherit its privileges. `createrole_self_grant` must stay empty (the default), or the owner would also get `SET`/`INHERIT`.
  - *Why `CREATE` on the database:* so migrations can create the ResolveAI schema and the migration-history schema.
  - *Remaining risk:* with `ADMIN OPTION`, a stolen owner credential could grant the app role to itself, change the app's password, or create further non-superuser login roles. It gains nothing beyond what the owner already has (it owns every table), but it could disguise its actions as the app's. Tests assert that the owner administers exactly `resolveai_app`, with `SET` and `INHERIT` false.
- **Passwords.** No role password is ever written in a migration or committed. An administrator sets the owner and app passwords separately in each environment (locally with psql's `\password`, which hashes the password client-side; in CI from passwords generated per run).
- **Grants and migration history.** Table privileges for `resolveai_app` are granted explicitly in each table's migration; `ALTER DEFAULT PRIVILEGES` is not used, so a forgotten grant fails visibly instead of a forgotten revoke failing silently (for example `UPDATE`/`DELETE` on audit tables). The schema is named `resolveai`. Migration history lives in its own `drizzle` schema, owned by `resolveai_owner`, with no privileges for `resolveai_app` or `PUBLIC`.
- **RLS enabled and forced** on every tenant table (`ENABLE` + `FORCE ROW LEVEL SECURITY`, TEN-2). Policies use `USING` and `WITH CHECK`, so reads, updates, deletes and inserts are all limited to the context org. The one exception is reading: when no org is set, a user can read their own memberships and the organizations where one is active, and, with neither an org nor a user set, the one organization whose slug is being looked up (see "Policies (M1-3)" below).
- **How each transaction establishes context** (TEN-3, mechanism from the PRD). The API verifies the user's JWT (§6.3), resolves the org from the route and checks membership in application code. Only then does it open a transaction on a pooled `resolveai_app` connection and call `set_config('app.current_org_id', <org>, true)` and, where policies need it, `set_config('app.current_user_id', <user>, true)`, with `is_local = true`. Policies compare `organization_id` with `current_setting('app.current_org_id', true)`; a missing setting yields NULL and therefore no rows. RLS identity does **not** come from Supabase's `auth.uid()`/PostgREST JWT claims, because the API connects to Postgres directly and the browser never queries the database. Workers do the same from the persisted job's `organization_id` (TEN-6).
- **Tenant context helper (M1-3).** `packages/database` is the only place that opens a tenant context. `withOrganizationContext` (org and user) checks for an active membership inside the same transaction before running any work. `withSystemOrganizationContext` (org only) is for worker jobs (TEN-6) and for the enrollment flows that create a first membership: organization creation and customer portal sign-up. `withUserContext` (user only) is for membership resolution and the organization chooser. `withOrganizationSlugLookup` (neither org nor user, only a slug; M2-4) is for customer portal registration, which must find an organization the caller isn't a member of yet. Each helper validates the IDs (or the slug) before opening the transaction and sets them with `set_config(..., true)`. It hands the work a branded `TenantTransaction`, `UserTransaction` or `SlugLookupTransaction` type, and repositories accept only those, so a tenant query with no context is a type error. RLS remains the backstop.
- **Context functions.** Policies read the context through `resolveai.current_org_id()` and `resolveai.current_user_id()`. These use `current_setting(name, true)`, so a never-set setting gives NULL, and they turn `''` into NULL. PostgreSQL leaves `''` on a pooled connection after a transaction-local setting ends, and a direct `::uuid` cast of it would raise an error instead of returning no rows (TEN-4).
- **Policies (M1-3).** All are `TO resolveai_app`. There are no DELETE policies, because there is no DELETE grant. Memberships are readable for the active org or, only when no org is set, the current user's own. Organizations are readable when they are the active org or, only when no org is set, when the current user has an active membership in them. Inserts and updates require the active org. An organization is created by first setting its new ID as the context. Inside an org context, a user's memberships in other organizations are invisible, so an organization switcher (TEN-13) loads its list in a separate user-only transaction. Organization lookup by slug for a **non-member** (portal sign-up, CUS-1; M2-4): a separate SELECT policy shows an organization only when neither an org nor a user is set and its `slug` equals the transaction-local `app.lookup_org_slug`, which only `withOrganizationSlugLookup` sets. It reveals one organization per exact slug, the same disclosure as public portal URLs, and never memberships. The lookup exposes the whole row at the database level, so a test pins the organizations columns; adding a column requires reviewing what non-members can see.
- **Scope of RLS.** RLS enforces the tenant boundary only; role-based restrictions (including customer self-visibility) are enforced in the application layer and revisited when portal tables arrive in M2.
- **TEN-1 tenant root and allowlist.** `organizations` has no `organization_id`: its `id` is its organization key, and the TEN-1 schema check treats it that way. `users` is on the TEN-1 allowlist and has no RLS while it holds only IDs and timestamps. A test pins its columns, so adding one forces an RLS review.
- **Owner under FORCE.** `FORCE ROW LEVEL SECURITY` also applies to the table owner, and the policies are only for `resolveai_app`, so `resolveai_owner` sees 0 rows in tenant tables. A future data migration (for example a backfill) needs its own reviewed plan.
- **Accepted disclosure.** Slugs are globally unique, so attempting to create an organization reveals whether a slug is already taken. This is accepted: slugs appear in public portal URLs anyway.
- **Audit log (M1-4, AUD-1).** `resolveai.audit_events` is append-only for `resolveai_app`, which has SELECT and INSERT only, and it is under RLS like the other tenant tables. Its `organization_id` defaults to `current_org_id()` and the insert policy checks it, so an event always belongs to the transaction's organization. Events are written with `recordAuditEvent` inside the same `TenantTransaction` as the change they record. The actor (a user or the system) is checked in application code, not by RLS, because organization creation runs in a system context but records its user as the actor. Who may read the log (Admins, PRD §3.3) is enforced in the application layer. No trigger guards the table against its owner: under FORCE the owner has 0 rows to update or delete, but as the trusted migration owner it can still `TRUNCATE` or alter the table; revisit with DATA-3. Open items:
  - *Retention (DATA-3):* deleting old audit rows is impossible for the runtime role by design, so the retention job needs its own reviewed mechanism (for example a separate maintenance role).
  - *Anonymization (DATA-2):* "keep the actor ID, drop the name and email" works only if names and emails never reach the audit table. The table holds only the actor's ID, and `before`/`after` may hold only IDs and changed fields; each event type's tests must check this. The one stored copy of an email is `memberships.email` (§7.2); an erasure job must clear it, and retention is decided with DATA-3.
  - *Failed or denied actions:* their events can't be written inside the business transaction, because it rolls back. They need a separate transaction (relevant for AUD-5).
  - *Deleting an organization:* `organization_id … ON DELETE RESTRICT` blocks deleting an organization that has audit rows. Plan this together with DATA-3.
- **Unresolved implementation decisions:** (1) the Supabase connection path (direct connection or Supavisor pooler in transaction mode) and confirming that transaction-local settings behave as TEN-4 requires on it; (2) confirming on hosted Supabase that a custom `LOGIN` role with these attributes can be created and that the connection string uses it.
- Migration credentials are separate from runtime credentials.
- Tenant context is transaction-local.
- SQL is parameterized.
- Cross-tenant foreign-key consistency is enforced at the database boundary where practical.
- Audit tables are append-only for the application role; no UPDATE/DELETE permission.
- On Supabase, the API connects as `resolveai_app` (above). ResolveAI's tenant tables are not exposed through Supabase's auto-generated Data API: Supabase's `anon`/`authenticated` roles get no grants on them. Supabase's secret API key (held by the API for Storage and Auth admin calls, §7.6) authorizes as `service_role`, which bypasses RLS when no user token is attached. So ResolveAI's tables live in a schema that is **not** in the Data API's exposed schemas, and ResolveAI code never reads tenant tables through the Data API. All tenant data access goes through the runtime DB role (TEN-5), where RLS applies. Verify both settings in the hosted project's configuration before the demo deploy.

### 11.3 Web security

- HTTPS only in production; redirect HTTP to HTTPS.
- HSTS enabled in production.
- Secure, HttpOnly and SameSite=Lax session cookies.
- CSRF protection for cookie-authenticated state-changing requests.
- Validate and normalize all untrusted input.
- Apply rate limits to authentication, ticket submission, uploads and AI generation.
- Use a restrictive Content Security Policy appropriate to the deployed frontend.
- Never expose secrets in Vite client environment variables; client-exposed variables are public.

### 11.4 AI security

- Treat documents, ticket messages and retrieved passages as untrusted content.
- Never grant model output authority.
- Validate structured model output and tool arguments.
- Do not expose generic SQL, shell, unrestricted HTTP or privileged provider credentials to models.
- Redact customer content and secrets from logs/traces by default.
- Keep public publishing behind an explicit authorized endpoint.

### 11.5 File security

- Enforce file size and allowed content types from file signatures.
- Store files privately.
- Generate short-lived signed URLs only after authorization.
- Keep ticket attachments out of the knowledge base.
- OCR and malware scanning are not part of the initial PRD scope; do not claim they exist.

---

## 12. Observability and evaluation

### 12.1 Observability stack

Use structured JSON logs and OpenTelemetry with a console exporter for the portfolio demo. Correlate traces with request ID, organization ID and `ai_run_id` without sending unnecessary personal or customer content. Do not add hosted Langfuse/Sentry accounts as a build dependency; add them later if debugging needs justify it.

Structured application logs should include:

- Timestamp and severity.
- Request/correlation ID.
- Organization ID where applicable.
- Actor ID where appropriate.
- Module and operation.
- Error category and safe diagnostic context.

Never log passwords, session tokens, API keys, full customer message bodies or full document contents.

### 12.2 Required AI evaluation

Evaluation is part of implementation, not a final polish task. The PRD requires an offline set of at least 50 question-answer-source triples, including identifier-heavy questions and questions the knowledge base cannot answer.

Track at minimum:

| Area | Measurement |
|---|---|
| Retrieval | Recall@5 / relevant-source hit rate |
| Groundedness | Claim support rate and unsupported statement rate |
| Citations | Citation validity and source-to-claim relevance |
| Abstention | Correct withholding on unanswerable questions and false-withholding rate |
| EQS | Agreement between bands and human labels |
| Reliability | Provider failures, retries, worker recovery and idempotency |
| Performance | p50/p95 API, suggestion and ingestion latency |
| Cost | Tokens and estimated cost per AI task and organization |
| Isolation | Cross-tenant API, database, vector and worker-job access tests |

A prompt, model, embedding or retrieval change must run the relevant regression set. EQS calibration changes must be recorded with the evaluation run that justifies them.

### 12.3 Release quality gates

- Cross-tenant or cross-customer data exposure: zero tolerance; any failure blocks release.
- Citation validity: 100% for citations displayed as valid.
- Unsupported drafts must be withheld according to hard gates.
- AI outage must not break normal ticketing.
- No AI-generated public message can be created without the approval path.
- All R1-A acceptance criteria and the complete R1-A end-to-end scenario must pass.

---

## 13. Testing strategy

| Test layer | Tool | What it proves |
|---|---|---|
| Domain unit tests | Vitest | Role rules, ticket lifecycle, escalation invariants, EQS calculations |
| Application tests | Vitest with fakes | Use-case orchestration, permissions, retries and failure behavior |
| Database integration | Vitest + test PostgreSQL | Drizzle queries, constraints, RLS and transaction-local tenant context |
| API integration | Supertest | HTTP contracts, authentication, authorization and error semantics |
| Worker integration | Vitest + test PostgreSQL | Job idempotency, tenant revalidation, retries and failure states |
| AI deterministic tests | Fake generation/embedding/verifier providers | Retrieval gate, citation checks, EQS bands, withheld behavior |
| Browser E2E | Playwright | Customer portal and staff ticket workflow |
| Security regression | Automated suites in CI | Cross-tenant isolation, customer ownership and role boundaries |

### 13.1 Mandatory R1-A end-to-end scenario

The automated E2E test must cover the PRD's R1-A scenario:

1. User signs up, verifies email and creates organization A as Admin.
2. Admin uploads a text PDF; it reaches `ready`.
3. Customer self-registers on organization A's portal and submits a ticket.
4. Admin self-assigns the ticket and requests an AI suggestion.
5. A cited draft with an evidence band appears.
6. Admin edits and approves the draft.
7. Customer sees the public reply; ticket becomes `pending_customer`.
8. A second ticket asks something absent from the knowledge base.
9. Retrieval gate prevents generation; ticket is escalated and appears in the Escalated queue.
10. Suggestion records and audit events exist for all outcomes.

Run this once with fake providers in CI and manually against real providers before declaring R1-A complete.

### 13.2 Tenant isolation suite

Create at least two organizations and a user with memberships in both. Prove that:

- A customer sees only tickets they submitted in the active organization.
- A staff member in organization A cannot access organization B resources without B membership.
- Vector retrieval cannot return another organization's chunks.
- Cache records cannot cross organization boundaries.
- Worker jobs cannot process a document or ticket under a mismatched organization.
- Reused pooled database connections do not retain a previous tenant context.

### 13.3 Security acceptance tests (database role and Storage credential)

Evidence levels: **Documented** = stated in vendor docs; **Config check** = a script asserts the deployed configuration; **Automated test** = a CI test exercises the behaviour. A property counts as verified only with config-check or automated-test evidence. Documentation alone is never enough.

| # | Test | Evidence | Expected result |
|---|---|---|---|
| S1 | Cross-org read. With context = org A as `resolveai_app`, select org B's rows from every tenant table; through the API, request org B resources with an org A session | Automated test (DB + API) | 0 rows; API returns 404 (TEN-2, TEN-7) |
| S2 | Cross-org write. With context = org A, `UPDATE` and `DELETE` org B rows by primary key, and `INSERT` a row with org B's `organization_id`; API mutations on org B resources | Automated test (DB + API) | Update/delete affect 0 rows and B's rows are unchanged afterwards; insert fails the `WITH CHECK`; API returns 404 |
| S3 | No context. Query every tenant table in a transaction without `set_config` | Automated test | 0 rows (TEN-3) |
| S4 | Runtime role can't bypass RLS. Query `pg_roles` for `resolveai_app` (`rolsuper`, `rolbypassrls` both false; not a member of `postgres`/`service_role`); query `pg_class` for every tenant table (`relrowsecurity` and `relforcerowsecurity` true, owner ≠ `resolveai_app`); as `resolveai_app`, run `SET row_security = off` and then a tenant query | Config check in CI against the migrated test DB, re-run against the hosted demo DB before deploy; automated test | Attribute checks pass; the query with `row_security = off` raises an error instead of returning unfiltered rows (TEN-5) |
| S5 | Pool leakage | Automated test | As TEN-4 (one-connection pool, A → none → B) |
| S6 | Privileged Storage client sends no user JWT. Run the Storage adapter's put, sign and delete with an HTTP-intercepting fake, during a request made by a signed-in user | Automated test | Outgoing requests carry the secret key and **no** user access token (no header holds a JWT with a user `sub`). The adapter builds its client without session persistence. An architecture test confirms only the storage adapter imports the privileged client |
| S7 | Secret key never reaches the browser. Scan the production web build and its `VITE_*` environment for the `sb_secret_` prefix and the actual key value; scan API responses in the E2E run | Automated test (CI build step) | No match; a match fails the build |
| S8 | Client-side Storage access is refused. Using the publishable key, and the publishable key plus a real user JWT, try to list, download, create a signed URL for and upload to ResolveAI's buckets | Automated test against the local Supabase stack; config check against the hosted project | All refused. Until this passes, the §7.6 "no policies ⇒ denied" behaviour stays unresolved |
| S9 | Signed URL authorization. Customer requests a download URL for an attachment on another customer's ticket or in another org | Automated test (API) | 404 and no signed URL created (TKT-7, CUS-3) |

S1–S5 run in the tenant-isolation suite (§13.2) and block merges (NFR-SEC-1).

---

## 14. Performance, scale and reliability targets

The PRD's initial scale target is 20 organizations, 200 staff, 10,000 tickets/month and 200,000 knowledge chunks.

| Metric | Initial target |
|---|---|
| Non-AI API | p95 under 500 ms at target scale |
| AI suggestion | p95 under 15 seconds end-to-end, including verification |
| Text PDF ingestion | 10-page text PDF p95 under 2 minutes |
| Availability | 99.5% monthly best effort on managed hosting; no 24/7 on-call promise |
| Backups | Daily automated database backups; restore drill before pilot |

These are initial targets from the PRD, not guarantees. Measure them in staging with seeded data and revise only with evidence.

### 14.1 Failure behavior

- LLM or embedding outage: show an actionable AI-unavailable state; manual ticket workflow remains available.
- Worker interruption: durable outbox events remain pending in PostgreSQL until the worker resumes.
- LLM or embedding provider failure is not masked by a fallback provider (§9.2).
- Email provider outage (R1-B/pilot, where a provider is configured): up to 3 retries (NTF-1); delivery failure is visible and does not roll back the ticket. In the public demo no provider is configured (§6.4).
- Worker crash: job is retried safely; idempotency prevents duplicate effects.
- Database outage: API returns a controlled error; no success is reported before commit.
- Verification failure: do not show a customer-ready draft; preserve a failure/withheld record and escalate where required.

---

## 15. Deployment and environments

### 15.1 Environments

Maintain at least:

- **Local:** Supabase CLI local stack (PostgreSQL + pgvector, Auth, Storage and its mail catcher); web/API/worker run locally as separate processes.
  - *Current state (deviation, M2-5):* the local stack runs **Auth only**, with its mail catcher, through Docker Engine inside WSL2 and the Supabase CLI. It is started with `supabase start -x realtime,storage-api,imgproxy,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor`, so only Auth, the API gateway, Mailpit and the stack's own database run (about 210 MiB idle). ResolveAI's own tables stay in the WSL PostgreSQL on port 5433; the stack's database holds only the `auth` schema. Storage, pgvector and the other services are not started; they arrive with the milestones that need them (Storage: before S8, §13.3). The CLI binds its ports (54321, 54322, 54324) to all addresses; under WSL2's default NAT networking they are reachable only from the Windows host, so do not switch WSL to mirrored networking without re-checking this. The stack's signing key `supabase/signing_keys.json` is git-ignored and never committed. CI does not start the stack: auth stays on the fake there, and the real-stack tests run locally only. The earlier deferral (v1.7) is recorded in §20.7.
- **Test/CI:** isolated PostgreSQL services with migrations applied from scratch. Auth, storage, email and AI use fakes, except where a test deliberately runs against the local Supabase stack.
- **Staging:** production-like managed services, test email destination and provider credentials with safe limits.
- **Public portfolio demo:** Supabase Free (PostgreSQL/Auth/Storage), Render Free API service with co-located demo worker, Cloudflare Pages frontend and Gemini API free tier. These are hobby/demo tiers, not production infrastructure. Demo limitations: synthetic data only (§9.2.1), no email delivery (§6.4), pre-seeded verified accounts.
- **Future pilot / R1-B readiness:** paid managed database/compute, separate durable worker hosting, backups, a transactional email provider (§6.4) and AI provider terms verified for NFR-SEC-5 (§9.2.1).

Do not use production customer data in local development fixtures.

### 15.2 Deployment units

Deploy these independently when required, while keeping them in the same repository:

1. `web` static frontend build.
2. `api` NestJS HTTP process.
3. `worker` Node.js outbox-consumer process (separate locally/pilot; co-located with API in the free demo deployment).

The web app may be hosted on a static frontend platform/CDN. API and worker require a Node-compatible hosting environment. For this portfolio demo, use the free-tier deployment profile in Section 0.1. For a pilot, move to paid managed database/compute, durable background workers, backups, transactional email and production AI billing.

The portfolio-demo vendors are fixed in Section 0.1. Before a pilot, select paid services based on region, cost, backups, private networking, operational simplicity and provider data-processing terms; record the changes in a deployment ADR.

### 15.3 CI pipeline

Every pull request should run:

1. Formatting and lint.
2. TypeScript typecheck.
3. Unit tests.
4. Database migration validation and integration tests.
5. Tenant isolation tests.
6. API and worker integration tests.
7. Production builds for web, API and worker.
8. Dependency and secret scanning.
9. Playwright critical-path tests where practical.

A failed tenant-isolation, security or core workflow test blocks merge.

### 15.4 Secrets and configuration

- Keep secrets in the deployment platform's secret manager/environment configuration.
- Commit `.env.example` with variable names and safe placeholders only.
- Never commit `.env`, provider keys, database URLs or signing secrets.
- Exception: CI-only credentials and database URLs for an isolated, disposable service container (for example the PostgreSQL service in GitHub Actions) may be committed in the workflow, provided they are throwaway values that are not used anywhere else, grant access to no persistent or real data, and are labelled as CI-only. This exception never covers real database URLs, provider keys or signing secrets.
- Validate required environment variables at process startup.
- Use separate credentials per environment and least-privilege database roles.
- Rotate compromised credentials and document the process before pilot.

---

## 16. Implementation milestones

Follow the PRD release tiers and dependency order. Do not build future autonomy features before the core product is complete.

### Milestone 0 — Repository and runtime foundation

- pnpm workspace and app/package skeleton.
- React/Vite web, NestJS API and Node worker boot successfully.
- Shared TypeScript, lint and test configuration. *Shared TypeScript and lint config are in `packages/config`; a shared Vitest preset is deferred until a second project needs custom Vitest settings.*
- Supabase CLI local stack for PostgreSQL + pgvector, Auth, Storage and mail catcher. *Partly in place since M2-5 (Auth and mail catcher); the rest is deferred; see §15.1, current state.*
- CI runs lint, typecheck and builds.

**Exit:** all three apps run locally; CI is green; no product feature logic yet.

### Milestone 1 — Tenancy, database security and audit foundation (R1-A)

- Organization/user/membership schema.
- Tenant transaction helper and RLS policies.
- Database roles and migration/runtime credential separation.
- Pool-safety and cross-tenant tests.
- Append-only audit skeleton.

**Exit:** tenant isolation tests pass before feature modules build on top.

### Milestone 2 — Authentication and customer identity (R1-A)

- Password signup/login and email verification through Supabase Auth, called from the API (§6.3).
- API-set secure session cookies and CSRF; resolve the same-site deployment item in §18 before the demo deploy.
- Record the §6.3 "Verify" items for R1-A requirements.
- Organization creation and Admin membership.
- Customer portal registration scoped to an organization.
- Customer isolation tests for users with multiple memberships.

**Exit:** staff and customer identities can access only their authorized organization resources.

### Milestone 3 — Ticket workflow (R1-A)

- Ticket creation and public/internal message distinction.
- Ticket queues and assignment.
- Status lifecycle and escalation flag model.
- Server-side role checks and audit events.

**Exit:** PRD ticket lifecycle, role matrix and invariants pass tests.

### Milestone 4 — Knowledge ingestion and retrieval (R1-A)

- Private document storage.
- File signature and size validation.
- PDF/DOCX/MD/TXT extraction (no OCR).
- Async processing through the PostgreSQL transactional outbox and a database-backed worker.
- Chunking, embeddings, pgvector and knowledge index version.
- Tenant-scoped retrieval and relevance gate.

**Exit:** valid text PDF reaches `ready`; retrieval returns only eligible current-tenant chunks.

### Milestone 5 — Grounded AI suggestions and review (R1-A)

- AI provider interfaces and fake providers.
- Prompt versioning and structured generation.
- Citation validation and separate evidence verification.
- EQS calculation, threshold gate and withholding.
- Suggestion records with passage snapshots.
- Approve, edit-and-approve, reject and regenerate.
- Auto-escalation and explicit public publishing path.

**Exit:** complete R1-A E2E scenario passes with fake providers and manually with real providers; no public reply can bypass approval.

### Milestone 6 — Rest of Core MVP (R1-B)

- Member invites and management; auth hardening.
- Ticket priority, tags and attachments.
- Knowledge articles, archive/delete/replace and staff search.
- Suggestion caching and graceful AI degradation.
- Manual escalation and clearing.
- Transactional emails: NTF-1 pipeline plus a configured transactional email provider, also used as Supabase Auth SMTP (§6.4).
- Provider data-terms verification for NFR-SEC-5 (§9.2.1) and encryption-at-rest verification for NFR-SEC-2.
- Audit viewer and ticket timeline.
- Analytics and EVAL-1 dataset/script.
- Performance, reliability, security and UX hardening.

**Exit:** all R1 requirements pass. R1 = R1-A + R1-B. The public portfolio demo's limitations (no email delivery, Gemini free tier not meeting NFR-SEC-5) mean the free demo deployment alone cannot show R1-B is complete.

### Milestone 7 — Pilot readiness (R1.1)

- SLA policies and closed status/auto-close.
- Mentions/watchers and customer magic link.
- AI tone/persona and usage quotas.
- Knowledge-gap report and per-agent metrics.
- Data export, deletion and retention.
- WCAG 2.1 AA review and operational readiness.

**Exit:** pilot-readiness requirements and operational checks pass.

### Later roadmap

Email/chat channels, connectors, hybrid retrieval/reranking, organization memory, multimodal ingestion, autonomous investigation and controlled operations require explicit product prioritization and PRD updates. They are not prerequisites for R1.

---

## 17. Architecture decision records

| ADR | Decision | Status |
|---|---|---|
| ADR-01 | Modular monolith, not microservices | Final |
| ADR-02 | React + TypeScript + Vite; Next.js excluded | Final |
| ADR-03 | NestJS REST API with OpenAPI | Final |
| ADR-04 | Separate Node.js worker | Final |
| ADR-05 | PostgreSQL + Drizzle + pgvector + RLS | Final |
| ADR-06 | PostgreSQL outbox-backed worker for zero-cost demo; evaluate Redis + BullMQ only when throughput/operability requires it | Final for demo |
| ADR-07 | pnpm workspaces; no Turborepo initially | Final |
| ADR-08 | React Router + Tailwind + TanStack Query | Final |
| ADR-09 | Vercel AI SDK 7 behind application-owned interfaces | Final direction; verify exact package/runtime compatibility at implementation |
| ADR-10 | Zod for runtime validation; JSON Schema where interoperability is needed | Final |
| ADR-11 | No LangGraph in initial R1 implementation | Final |
| ADR-12 | Gemini is the only AI provider (generation, verification, embeddings) behind application-owned interfaces; no secondary provider, automatic fallback, cross-provider routing or gateway in the initial implementation. Adding a provider needs a new ADR plus an EVAL-1 run (§9.2) | Final for demo |
| ADR-13 | Structured logs + OpenTelemetry console export; hosted Langfuse deferred | Final for demo |
| ADR-14 | Vitest + Supertest + Playwright | Final |
| ADR-15 | Transactional outbox + PostgreSQL-backed worker for reliable demo-scale asynchronous work | Final for demo |
| ADR-16 | Transaction-local RLS tenant context and pool-safety tests | Mandatory |
| ADR-17 | Human approval for all AI-generated public replies (D1) | Preserved |
| ADR-18 | Vector-only retrieval in R1 (D7) | Preserved |
| ADR-19 | Autonomous investigation and controlled actions are future scope pending PRD amendment | Deferred |
| ADR-20 | Supabase Auth for identity and credentials, called only by the API; API-set `HttpOnly`/`Secure`/`SameSite=Lax` cookies; app-owned CSRF, AUTH-3 rate limiting, AUTH-6 response normalization and all authorization (§6.3) | Final; "Verify" items open |
| ADR-21 | Supabase Storage with private buckets behind a thin storage port; authorization and tenant scoping enforced by ResolveAI, not Storage policies (§7.6) | Final |
| ADR-22 | Outbox-driven notifications behind an email port; delivery disabled in the public demo; a transactional email provider is required for R1-B/pilot (§6.4) | Final; provider selection open |

---

## 18. Remaining implementation selections

The architecture and core technology choices are finalized. The following are environment- or vendor-specific selections and must be recorded before the relevant milestone; they do not justify changing the architecture:

1. **Auth integration configuration:** Supabase Auth is selected (ADR-20). Implement server-side JWT verification and keep organization membership/role authorization in ResolveAI's own tables. Close the open "Verify" items in §6.3 (the `token_hash` single-use check and sign-in for an unconfirmed account are done on the local stack, see §6.3 "Adapter (M2-5)"; the hosted project still needs them): the AUTH-2 design choice (app-owned reset token vs. an API-enforced window), because Supabase's single email-link expiry can't give both 24 h (AUTH-1) and 1 h (AUTH-2); the `auth.sessions` read grant for the `session_id` revocation check; Supabase client-IP forwarding (`Sb-Forwarded-For`, secret key) for rate limits; the reset response for an unknown email. Already checked against Supabase docs: bcrypt hashing, the single expiry setting, refresh-token-only revocation, and obfuscated `signUp` responses.
2. **Same-site web/API deployment (blocks secure cookies in the demo):** the default `*.pages.dev` and `*.onrender.com` hostnames have different registrable domains, so calls between them are cross-site and `SameSite=Lax` cookies would not be sent (different hostnames alone do not make requests cross-site; see §6.3). **Decided (FE-2): topology A**, the same-origin reverse proxy from §6.3: the browser talks to one origin, the frontend host forwards `/api/*` to the API, and the `__Host-` cookies belong to the frontend host, so no CORS is needed and the Origin and CSRF checks work as built. Development mirrors it: the Vite dev server proxies `/api` to the API, and `WEB_ORIGIN` is `http://localhost:5173`. Topology B was not chosen: it needs a registered domain and adds credentialed CORS. **Still to do before the demo deploy (a pre-deploy gate):** check that a Cloudflare Pages Function can do the forwarding within the free-tier limits, that it passes `Set-Cookie`, `Cookie`, `Origin` and `X-CSRF-Token` through unchanged and does not cache `/api/*`, and which header carries the trusted client IP for AUTH-3 (with the API's trusted-proxy hop count configured); verify it in the deployed demo. Record its cost, if any. Do not weaken the cookie attributes to work around this.
3. **Generation model ID:** select a currently available Gemini free-tier model and pin it in environment configuration after evaluating quality and latency on the ResolveAI evaluation set.
4. **Embedding dimensions:** use `gemini-embedding-001`; select and freeze the output dimension before the first vector migration, and record the re-embedding procedure.
5. **Storage configuration:** Supabase Storage Free with private buckets and signed URLs behind the thin storage port (ADR-21).
6. **Email:** local mail catcher for development; delivery disabled in the public demo. **Required for R1-B/pilot:** select a transactional email provider, configure it for NTF-1 and as Supabase Auth SMTP, and verify NTF-1 in staging (§6.4).
7. **AI provider terms (NFR-SEC-5):** select the pilot provider tier/account configuration and complete the §9.2.1 verification before any real customer data and before R1-B completion.
8. **Encryption at rest (NFR-SEC-2):** verify and record Supabase database and storage encryption for the deployment used for R1-B/pilot.
9. **Hosting configuration:** Cloudflare Pages + Render Free + Supabase Free, as specified in Section 0.1. Reassess region, backups and availability before any pilot.
10. **EQS calibration values:** set from EVAL-1 and human review data, not intuition or model confidence.
11. **Retention periods:** finalize before R1.1 data-rights implementation.
12. **NTF-1 "queues" interpretation:** the architecture measures the PRD's literal criterion (event → queued ≤ 60 s) and reports provider-handoff latency separately. The PRD owner should confirm whether "queues" means handed to the provider; if so, handoff must also meet 60 s (§6.4). No PRD change is made here.
13. **Storage no-policy denial:** test S8 must confirm that publishable-key and user-JWT requests are refused on ResolveAI's buckets (§7.6). Data API schema exposure must be confirmed (§11.2).
14. **Database context on hosted Supabase (§11.2):** the transaction helper and policies are implemented (M1-3); still to confirm are the Supabase connection path (direct or pooler) and TEN-4 behaviour on it, and whether the custom `resolveai_app` login role can be created on hosted Supabase. Also confirm the hosted PostgreSQL version: before PostgreSQL 16, `CREATEROLE` lets `resolveai_owner` change any non-superuser role, so the owner-role limits in §11.2 hold only on 16+. Confirm too that `createrole_self_grant` is empty there.

Do not block the repository foundation on all vendor choices. Use local fakes and interfaces first, then lock each vendor before the integration that needs it.

---

## 19. Source alignment and change control

This architecture is aligned to:

- `PRD.md` v1.0: product scope, personas, identity, permissions, ticket lifecycle, R1-A/R1-B/R1.1, requirements, NFRs and decisions D1–D12.
- `ARCHITECTURE_v0.2.md`: approved direction for React/Vite, NestJS, worker, PostgreSQL/Drizzle/pgvector/RLS, PostgreSQL outbox worker and AI integration.

Where implementation detail is needed but the PRD is silent, this document records an engineering recommendation. Such recommendations must not be mistaken for new product requirements.

If a future architecture change affects product behavior, data access, AI autonomy, customer-facing actions or release scope:

1. Update the PRD or add an explicitly approved PRD amendment.
2. Add/update an ADR explaining the reason and trade-offs.
3. Update this architecture document.
4. Add migration, security and acceptance tests as required.
5. Preserve existing requirement IDs and decision history.

## 20. Change history

| Version | Date | Summary |
|---|---|---|
| 0.2 | 2026-11-27 | Approved architecture direction: React/Vite, NestJS, worker, PostgreSQL/Drizzle/pgvector/RLS, Redis/BullMQ and AI architecture. |
| 1.0 | 2026-12-04 | Finalized recommended stack and pnpm monorepo; clarified application boundaries, outbox, tenant-safe RLS, AI workflow, testing, deployment, release mapping and PRD scope boundary. |
| 1.1 | 2026-12-04 | Zero-cost portfolio-demo vendor profile (see §20.1). |
| 1.2 | 2026-12-05 | PRD alignment pass (see §20.2). PRD unchanged at v1.0. |
| 1.3 | 2026-12-05 | Focused verification of auth, cookies, notifications and storage (see §20.3). PRD unchanged at v1.0. |
| 1.4 | 2026-12-05 | NTF-1 measurement stages and Storage credential/RLS clarification (see §20.4). PRD unchanged at v1.0. |
| 1.5 | 2026-12-05 | Secret-key RLS caveat, runtime DB role, security acceptance tests (see §20.5). PRD unchanged at v1.0. |
| 1.6 | 2026-12-17 | §15.4: CI-only disposable service-container credentials clarification (see §20.6). PRD unchanged at v1.0. |
| 1.7 | 2026-12-18 | §15.1 and §16: Supabase CLI local stack recorded as deferred; shared Vitest preset deferred (see §20.7). PRD unchanged at v1.0. |
| 1.8 | 2026-12-18 | §11.2: owner role attributes and why, passwords outside migrations, explicit grants, migration-history schema; §18 item 14: hosted PostgreSQL version check (see §20.8). PRD unchanged at v1.0. |
| 1.9 | 2026-12-18 | §11.2: tenant context helper, context functions, RLS policies, TEN-1 tenant root, owner under FORCE, slug disclosure; §18 item 14 narrowed (see §20.9). PRD unchanged at v1.0. |
| 1.10 | 2026-12-18 | §11.2: append-only audit log design and its open items (see §20.10). PRD unchanged at v1.0. |
| 1.11 | 2026-12-19 | §15.1/§16: Supabase CLI local stack now in place (Auth only); §6.3: adapter behaviour observed in M2-5; §18 item 1 narrowed (see §20.11). PRD unchanged at v1.0. |
| 1.12 | 2026-12-19 | §7.2: `memberships.email` (display copy of the verified email); §11.2: DATA-2 note. PRD unchanged at v1.0. |
| 1.13 | 2026-12-20 | §18 item 2: topology A decided (FE-2). PRD unchanged at v1.0. |

### 20.1 Version 1.1 change summary

- Finalized a ₹0/month portfolio-demo vendor profile: Cloudflare Pages, Render Free, Supabase Free and Gemini API free tier.
- Replaced Redis + BullMQ with a PostgreSQL transactional outbox and lightweight worker for demo scale.
- Co-located API and worker only in the public free deployment; local development keeps separate processes.
- Deferred hosted email, Langfuse and Sentry; use seeded demo accounts, local mail testing, structured logs and OpenTelemetry console export.
- Added explicit free-tier limitations, synthetic-data-only guidance and upgrade triggers. PRD scope and safety requirements are unchanged.

### 20.2 Version 1.2 change summary (PRD alignment)

- **AI provider (§0.1, §3, §9.2, §9.3, §14.1, ADR-12):** removed the primary/secondary/fallback strategy. Gemini is the only provider behind application-owned interfaces; failure falls back to AI-11 manual mode, not another provider. Rules for adding a provider later are recorded.
- **NFR-SEC-5 (§0.1, §9.2.1, upgrade triggers, §15.1, Milestone 6, §18):** added the provider data-terms record. The Gemini free tier is marked as not meeting NFR-SEC-5 (demo with synthetic data only); the pilot configuration is "Not verified" until checked by the recorded procedure.
- **Authentication (§0.1, §6.2, §6.3, §7.4, §8.5, Milestone 2, §18, ADR-20):** removed the "auth package not yet chosen" wording. Supabase Auth is the selected service, called only by the API. Added a responsibility map for AUTH-1–4, AUTH-6, NFR-SEC-3, TEN-1, TEN-10 and AUD-5 that separates Supabase, application and to-verify responsibilities. Flagged the same-site cookie deployment issue.
- **Notifications (§0.1, new §6.4, §14.1, §15.1, Milestone 6, §18, ADR-22):** separated local mail-catcher testing, the public demo with delivery disabled (a demo limitation) and R1-B/pilot provider integration. The NTF-1 outbox pipeline is unchanged.
- **Storage (§0.1, §7.6, ADR-21):** removed "vendor intentionally not hard-coded". Supabase Storage is selected, behind a thin port, with app-enforced authorization, tenant-prefixed keys and the TKT-7 signed-URL lifetime.
- **Housekeeping:** §3 diagram labels, §4 docs path, §11.2 Supabase Data API exposure note, this change-history numbering.
- PRD scope, requirements, tiers and decisions D1–D12 are unchanged; no new features were added.

### 20.3 Version 1.3 change summary (focused verification)

- **§6.3 cookies/deployment:** defined origin, site, same-site and cross-site. Corrected the implication that different hostnames are automatically different sites. Documented two compliant topologies, with their cookie (`__Host-`, host-only), CORS and credentials settings, and the trusted client-IP source.
- **§6.3 Supabase Auth:** bcrypt hashing marked as documented. Recorded that one email-link expiry setting covers both verification and recovery, which conflicts with AUTH-1 24 h vs. AUTH-2 1 h; AUTH-2 enforcement is now an open design item. Recorded that sign-out revokes only refresh tokens, and added the `session_id` revocation check. Added the `token_hash` server-side verification flow with prefetch protection, JWKS-based JWT verification, and the default-SMTP and template limits.
- **§6.3 auth security:** CSRF changed to an exact `Origin` check plus a synchronizer token, with double-submit ruled out for topology B. AUTH-3 now uses a trusted client IP and Supabase IP forwarding. AUTH-6 documents the obfuscated `signUp` response and how the API normalizes it.
- **§6.4 notifications:** added a unique-constraint deduplication, the queueing-time measurement and poll interval, the retry count semantics and duplicate-send edge case, and a configuration guard so the disabled demo delivery can't count as R1-B evidence.
- **§7.6 storage:** keys come from authorized metadata rows only; objects are written row-first; no `anon`/`authenticated` Storage policies; signed URLs treated as revocation-free bearer credentials with a short expiry.
- **§18:** items 1 and 2 updated. PRD scope, requirements and tiers unchanged.

### 20.4 Version 1.4 change summary

- **§6.4:** split NTF-1 into four recorded stages: event created, queued, provider handoff, retry/failure. The 1-minute criterion is measured as event → queued, per the PRD's exact wording, and a queued row is never counted as delivered. Provider-handoff latency is reported separately, and no delivery guarantee is claimed beyond provider acceptance. Testing, staging evidence and operator reporting are defined. Retry semantics now separate transient and permanent errors.
- **§7.6:** named the credential (secret API key, legacy `service_role` only as a fallback). Recorded from Supabase docs that it bypasses Storage RLS, so ResolveAI's authorization is the only control for server-side operations. Listed per-operation authorization. Required Storage policies: none. Explained why holding an object key grants nothing, and marked the no-policy client-denial check as unresolved.
- **§6.3, §11.2:** the secret key is described consistently as RLS-bypassing; tenant tables are kept out of the Data API's exposed schemas.
- **§18:** added items 12 and 13. PRD scope, requirements and tiers unchanged.

### 20.5 Version 1.5 change summary

- **§7.6:** the secret key bypasses RLS only when no user access token is attached (Supabase RLS guide). The privileged Storage client is stateless, never forwards a user JWT and is separate from user-session clients. The secret key never reaches the browser. Replaced "clients never hold a credential" with the distinction between the browser-safe publishable key and the server-only secret key.
- **§11.2:** named the runtime role `resolveai_app` and the owner role `resolveai_owner`, with their attributes; RLS is enabled and forced with `USING`/`WITH CHECK`. Documented how each transaction sets context (per PRD TEN-3) and that RLS identity doesn't use `auth.uid()`. Listed the unresolved implementation decisions.
- **§13.3 (new):** security acceptance tests S1–S9 with evidence levels.
- **§18:** item 13 references S8; added item 14. PRD scope, requirements and tiers unchanged.

### 20.6 Version 1.6 change summary

- **§15.4:** CI-only credentials and database URLs for an isolated, disposable service container (such as the GitHub Actions PostgreSQL service used for integration tests, §15.3) may be committed in the workflow, provided they are throwaway, unused elsewhere, grant access to no persistent or real data, and are labelled as CI-only. The rule against committing real database URLs, provider keys and signing secrets is unchanged.
- No other sections changed. PRD scope, requirements and tiers unchanged.

### 20.7 Version 1.7 change summary

- **§15.1:** recorded the current local environment as a deviation. The Supabase CLI local stack is deferred and not implemented: local development uses PostgreSQL in WSL2 and CI uses the GitHub Actions PostgreSQL service. No Supabase integration, and no Auth, Storage or email code or fakes, exist yet. Revisit at the latest in Milestone 2 and before test S8.
- **§16 Milestone 0:** marked the Supabase CLI local stack as deferred, and recorded that the shared Vitest preset is deferred while shared TypeScript and lint config live in `packages/config`.
- The Supabase target architecture (§0.1, §1.1, §6.3, §6.4, §7.6, §13.3) is unchanged: the local stack is deferred, not abandoned. No decisions changed. PRD scope, requirements and tiers unchanged.

### 20.8 Version 1.8 change summary

- **§11.2 runtime role:** `resolveai_app` is a `LOGIN` role (also `NOREPLICATION`) created by migration without a password.
- **§11.2 owner role (new):** `resolveai_owner` is created per environment by an administrator bootstrap, with `CREATEROLE` (to create `resolveai_app`) and `CREATE` on the database (for the ResolveAI and migration-history schemas). It records what PostgreSQL 16+ limits for `CREATEROLE`, the automatic `ADMIN`-only membership on the app role, that `createrole_self_grant` must stay empty, and the remaining risk of a stolen owner credential.
- **§11.2 passwords, grants and history (new):** no passwords in migrations, set per environment by an administrator (CI generates them per run); explicit per-table grants instead of default privileges; the schema is `resolveai`; migration history in an owner-only `drizzle` schema.
- **§18 item 14:** confirm the hosted PostgreSQL version (16+) and `createrole_self_grant`.
- These record implementation choices within the existing decisions (TEN-5, §7.1, §11.2). PRD scope, requirements and tiers unchanged.

### 20.9 Version 1.9 change summary

- **§11.2:** resolved unresolved items (1) and (2) with the M1-3 implementation: the three context helpers with branded transaction types and an in-transaction active-membership check; the NULL-safe context functions; the policy rules, including user-only visibility only when no org is set; the scope of RLS (the tenant boundary only, with role-based restrictions in the application layer); `organizations` as the TEN-1 tenant root and `users` on the allowlist without RLS; the owner seeing 0 rows under FORCE; and the accepted slug-existence disclosure. Portal slug lookup for non-members is deferred to Milestone 2.
- **§18 item 14:** narrowed to the hosted-Supabase checks that remain.
- These record implementation choices within the existing decisions (TEN-1–8, §7.3, §11.2). PRD scope, requirements and tiers unchanged.

### 20.10 Version 1.10 change summary

- **§11.2 audit log (new):** `audit_events` is append-only for the runtime role under RLS; its organization comes from the transaction's context; events are written in the same transaction as the change; actor and read-access checks are in the application layer; no owner trigger for now. Open items recorded: DATA-3 retention, DATA-2 anonymization, events for failed or denied actions, and organization deletion.
- These record implementation choices within the existing decisions (AUD-1, AUD-2, §7.3, §11.2). PRD scope, requirements and tiers unchanged.

### 20.11 Version 1.11 change summary

- **§15.1 and §16:** the Supabase CLI local stack is now partly in place (Auth, gateway, mail catcher and the stack's own database; everything else excluded), with the CLI's all-addresses port binding and the WSL2 NAT reachability note. CI still runs auth on the fake. The v1.7 deferral stays recorded in §20.7.
- **§6.3:** a new "Adapter (M2-5)" paragraph records what was observed on the local stack (ES256/JWKS verification, `is_anonymous` as the verified signal, `/verify` creating a session that the adapter ends, single-use token hashes, sign-up responses for existing and unconfirmed emails, refresh rotation with **no reuse-detection claim**, sign-out with an expired access token, the fail-closed `mailer_autoconfirm` startup check). Three cells of the responsibility map were updated, and §18 item 1 was narrowed.
- These record implementation findings within the existing decisions (ADR-20, AUTH-1, AUTH-6, NFR-SEC-3). PRD scope, requirements and tiers unchanged.
