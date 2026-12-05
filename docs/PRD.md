# ResolveAI — Product Requirements Document

| | |
|---|---|
| **Version** | 1.0 (baseline for implementation) |
| **Status** | Product decisions D1–D12 approved |
| **Owner** | Product |
| **Last updated** | 2026-11-27 |

---

## 0. Document conventions

- **Requirement IDs** use the format `AREA-n` (for example `TKT-3`). IDs are stable and are never reused. If a requirement is withdrawn, it's marked *Withdrawn*; it's never deleted.
- **Tiers:**

  | Tier | Name | Meaning |
  |---|---|---|
  | **R1-A** | Core workflow slice | The first thing to implement: one complete, secure, end-to-end path through the product (§5.1). |
  | **R1-B** | Rest of Core MVP | Still required for R1. Built after R1-A. |
  | **R1.1** | Pilot-ready | Required before real pilot customers use the product day to day. |
  | **Later** | Roadmap | Part of the long-term vision; not scheduled. |

  **R1 = R1-A + R1-B.** No R1 requirement is optional.
- **Manager+** means Manager or Admin. **Staff** means Admin, Manager or Agent.
- **"Rejected"** means the server refuses the request and changes nothing.
  - A resource the caller isn't allowed to know about (another organization's data, or another customer's ticket) returns **404 Not Found**, so the response doesn't reveal that the resource exists.
  - An action the caller isn't allowed to take on a resource they can see returns **403 Forbidden**.
  - Invalid input returns **422**.
- **Decisions** are referenced as `D1`–`D12`. See the decision log in §15.

---

## 1. Overview

### 1.1 Problem statement
Support teams at SaaS companies answer the same questions over and over. The answers already exist, but they're spread across help-center articles, internal docs, past tickets and the heads of senior agents. As a result:

- **Slow first response.** Agents spend much of their handle time searching for information instead of resolving the issue.
- **Inconsistent answers.** Two agents can give different answers to the same question, and outdated docs keep getting quoted.
- **Onboarding is costly.** New agents need weeks before they can answer confidently.
- **Unsafe AI adoption.** Generic AI chatbots reply with confidence even when they have nothing to go on, cite nothing and leave no audit trail. That's unacceptable for B2B support, where a wrong answer costs customer trust.

### 1.2 Product vision (long-term)
ResolveAI is a support workspace where every answer is **grounded in the company's own knowledge, comes with citations and is approved by a human**. The AI drafts the reply, shows where each part of it came from and says how strong the supporting evidence is. When the evidence is weak, it routes the ticket to a human instead of guessing.

Over time, ResolveAI grows from an agent-assist tool into a broader support-operations platform: email and chat channels, knowledge connectors, deflection before a ticket is submitted, opt-in automation for proven, well-supported categories, and operational analytics.

**Vision statement:** *Help support teams resolve tickets faster and more consistently, with AI they can trust and audit.*

### 1.3 Product principles
1. **Human-in-the-loop.** In the MVP, nothing written by AI reaches a customer without an explicit human approval (D1).
2. **Grounded or silent.** Suggestions cite their sources. When the evidence is weak, the system withholds the draft and flags the ticket for escalation.
3. **Tenant isolation is non-negotiable.** No data, embeddings, prompts, caches or logs cross organization boundaries.
4. **Everything is auditable.** Every AI action and every human decision on it is recorded.
5. **Modular by design.** Each domain is its own module behind a clear interface, so it can be extracted later.
6. **Ship the core loop first.** The thin, complete path (ticket → suggestion → review → reply) comes before breadth (§5.1).

---

## 2. Personas

| Persona | Who they are | Primary needs | Pain today |
|---|---|---|---|
| **Org Administrator** ("Priya") | Head of Support Ops or IT owner | Set up the workspace, manage members and roles, control what the AI can use, review the audit log | Worries about data leakage and AI liability; no visibility into AI behavior |
| **Support Manager** ("Marcus") | Leads 5–30 agents | Assign and balance work, handle escalations, curate knowledge, track performance | Can't see bottlenecks, quality varies across agents, reporting is manual |
| **Support Agent** ("Aisha") | Front-line responder, 20–60 tickets/day | Find answers fast, send accurate replies, get help on hard tickets, escalate cleanly | Constant searching and copy-pasting; unsure whether information is current |
| **Customer** ("Dan") | Employee of the SaaS company's client; may be a customer of several organizations that use ResolveAI | Submit a request easily, get a correct answer, see status | Slow, inconsistent replies; having to repeat context |

---

## 3. Identity, roles and permissions

### 3.1 Identity model
- **User:** one global account per verified email address. It holds the user's credentials and profile. A user has no access to any organization's data on their own.
- **Membership:** links one user to one organization with exactly one role. **All access to organization data comes from an active membership.**
- A user can hold memberships in several organizations, including different kinds: for example, Agent in org A and Customer in org B (D9).
- **Active organization:**
  - The server works out which organization a request is for from the request URL: `/app/{org-slug}/…` for staff, `/portal/{org-slug}/…` for customers.
  - It then checks that the user has an active membership in that organization.
  - It never takes the organization from client-supplied headers or body fields alone.

### 3.2 Role model
- Staff roles are **cumulative** (D10): Admin ⊇ Manager ⊇ Agent.
- **Customer** is a separate, non-staff role. A customer sees only tickets **they submitted in that organization**. There's no company-level ticket sharing in the MVP.
- Customer memberships are created by self-registration on the organization's portal with a verified email (D9, CUS-1).
- Every staff role has **ticket-read** permission across its organization (D5). Editing and assignment depend on role and assignment, as shown below.

### 3.3 Permission matrix
"Assigned" means the user is the ticket's current assignee.

| Capability | Admin | Manager | Agent | Customer |
|---|---|---|---|---|
| **Organization** | | | | |
| Edit org settings: name, evidence threshold (AI-6), AI tone (AI-12, R1.1), SLA policy (TKT-8, R1.1) | ✅ | — | — | — |
| Invite, change roles of, deactivate and remove members | ✅ | — | — | — |
| **Tickets: read** | | | | |
| View all org tickets and threads, including internal notes | ✅ | ✅ | ✅ | — |
| View own tickets in this org (public messages only) | — | — | — | ✅ |
| **Tickets: write** | | | | |
| Create a ticket | — | — | — | ✅ |
| Reply publicly on own ticket | — | — | — | ✅ |
| Reply publicly | ✅ | ✅ | assigned only | — |
| Change status (except resolving an escalated ticket) | ✅ | ✅ | assigned only | — |
| Resolve an **escalated** ticket | ✅ | ✅ | — | — |
| Add internal notes | ✅ | ✅ | any ticket | — |
| Set priority and tags | ✅ | ✅ | assigned only | — |
| Self-assign an **unassigned** ticket | ✅ | ✅ | ✅ | — |
| Assign or reassign any ticket | ✅ | ✅ | — | — |
| Unassign self | ✅ | ✅ | ✅ | — |
| Escalate manually | ✅ | ✅ | assigned only | — |
| Clear the escalation flag | ✅ | ✅ | — | — |
| **AI suggestions** | | | | |
| Generate or regenerate a suggestion | ✅ | ✅ | assigned only | — |
| Edit, approve-and-send, or reject a suggestion | ✅ | ✅ | assigned only | — |
| View past suggestions and their review outcome | ✅ | ✅ | ✅ | — |
| View withheld drafts (AI-6) | ✅ | ✅ | — | — |
| **Knowledge** | | | | |
| Search the knowledge base; view articles and documents | ✅ | ✅ | ✅ | — |
| Create, edit, publish, archive or delete articles; upload, replace or delete documents | ✅ | ✅ | — | — |
| **Insight** | | | | |
| Analytics dashboard (team level) | ✅ | ✅ | — | — |
| Ticket activity timeline | ✅ | ✅ | ✅ | — |
| Org-wide audit log | ✅ | — | — | — |

### 3.4 Invariants
Each invariant is tested.
- **INV-1.** An organization always has at least one active Admin. Removing, demoting or deactivating the last Admin is rejected.
- **INV-2.** A ticket has zero or one assignee, and the assignee must be an active staff member of the ticket's organization.
- **INV-3.** When an assignee is deactivated, their tickets are unassigned and the lifecycle rules in §4 apply. An audit event is written.
- **INV-4.** On an unassigned ticket, only Manager+ can approve a suggestion or reply publicly. A public reply by Manager+ on an unassigned ticket assigns the ticket to the replier.
- **INV-5.** While a ticket is escalated, only Manager+ can resolve it. Resolving an escalated ticket clears the flag; an audit event is written with the resolver as actor.
- **INV-6.** All permission checks happen on the server. The UI hiding a control is never what enforces it.
- **INV-7.** Having a membership in one organization never grants access to another organization's data, even for the same user (CUS-2, CUS-3).

---

## 4. User journeys and core workflows

### J1. Organization onboarding (Admin)
1. The user signs up, verifies their email and creates an organization (name, unique slug). They become its Admin (TEN-8). — R1-A
2. Because roles are cumulative (D10), the Admin can work tickets right away without inviting anyone. — R1-A
3. The Admin invites staff by email with a role (TEN-9). — R1-B
4. A Manager+ uploads documents (R1-A) or writes articles (R1-B).
5. The Admin reviews the evidence threshold, which has a conservative default (AI-6). — R1-A
6. The Admin shares the portal URL `/portal/{org-slug}` with customers. — R1-A

### J2. Knowledge ingestion (Manager+)
1. Upload a PDF (text-based), DOCX, MD or TXT file up to 25 MB (KB-2, D6), or write a Markdown article (KB-1).
2. The file is stored, and a background processing job is queued. The job runs in the organization's tenant context (TEN-6).
3. The job extracts the text, splits it into chunks along headings and pages (with overlap) and stores an embedding for each chunk, with metadata, in PostgreSQL/pgvector (KB-3, D12).
4. The status moves through `uploaded` → `processing` → `ready`, or ends at `failed` with a human-readable reason.
5. Archiving or deleting makes the content unavailable to retrieval on the next request, because retrieval only uses `ready` documents and `published` articles. Deleted content's chunks and embeddings are then purged by a background job (KB-5).
6. Replacing a document creates a new version. The previous version's chunks are no longer retrievable (KB-6).
7. Each change to retrievable content increases the organization's **knowledge index version** (KB-8), which invalidates cached suggestions (AI-2).

### J3. Ticket intake (Customer)
1. The customer signs up or signs in on the organization's portal (CUS-1). If they already have a ResolveAI account from another organization, they sign in, and a new Customer membership is created for this organization only.
2. They submit a ticket: subject, description, optional category (TKT-1) and optional attachments (TKT-7).
3. The ticket is created with status `open` and a per-organization reference number like `RAI-1042`. A confirmation email is sent (NTF-1).
4. In that organization's portal, the customer can view only their own tickets and statuses, and reply on the thread (CUS-3).

### J4. Assignment (Staff)
1. A new ticket appears in the **Unassigned** queue (TKT-5).
2. An Agent self-assigns it, or a Manager+ assigns it to someone (TKT-4).
3. The assignee is notified by email (NTF-1).

### J5. AI-assisted response (the core loop)
1. The assignee (or a Manager+) opens the ticket and clicks **Suggest reply**. Nothing is generated just by opening the ticket (AI-1, D3).
2. **Cache check** (AI-2). If a valid cached suggestion exists, it's shown instead of generating a new one. The cache key has four parts:
   - the latest customer message,
   - the knowledge index version,
   - the prompt version,
   - the AI settings version.
3. **Retrieval.** The system builds a query from the ticket thread and runs vector search, limited to the organization's `ready`/`published` content (KB-4, TEN-12, D7).
4. **Retrieval gate** (AI-4). If no chunk scores at or above the relevance floor, the LLM is **not called**. The result is *Insufficient knowledge*, and the ticket is escalated (ESC-1).
5. **Generation** (AI-3). The LLM drafts a reply using only the retrieved passages, with numbered citation markers.
6. **Evidence check and evidence-quality score** (AI-5, D4):
   - Code verifies that every citation marker points to a chunk that was actually retrieved.
   - A **separate verification call** grades whether the cited passages support the draft.
   - The **evidence-quality score (EQS)** combines retrieval relevance with these checks.
7. **Gate** (AI-6). If the EQS is below the organization's evidence threshold, the draft is **withheld**. The reviewer sees *Insufficient evidence*, the best sources found and an escalation prompt, and the ticket is escalated (ESC-1).
8. **Review** (AI-7). The assignee or a Manager+ chooses one of:
   - **Approve and send.** The draft is posted unchanged as a public reply authored by the approver.
   - **Edit, then approve and send.** The edited version is posted. The original draft and the change are stored.
   - **Reject** with a required reason: inaccurate, incomplete, wrong tone, outdated source, or other (with text). The reviewer then writes the reply manually.
   - **Regenerate**, with optional guidance such as "shorter". This bypasses the cache.
9. Every step is recorded in the suggestion record (AI-9) and the audit log (AUD-2).

### J6. Escalation
Escalation is a **flag on the ticket, independent of status** (D11).
1. **Automatic** (ESC-1): the retrieval gate or the evidence gate fails → `escalated = true`, reason `ai_insufficient_evidence`.
2. **Manual** (ESC-2): the assignee or a Manager+ escalates, with a required note.
3. Escalated tickets appear in the **Escalated** queue (ESC-3), which Managers+ work from. Managers+ are notified by email (NTF-1).
4. The assignee can keep working an escalated ticket (replies, notes), but only a Manager+ can resolve it (INV-5).
5. A Manager+ either clears the flag (ESC-4), so the ticket continues normally, or resolves the ticket, which also clears the flag.
6. *(R1.1)* When a ticket that was escalated is resolved, the Manager is prompted to create a knowledge article from the resolution (ESC-5).

### J7. Collaboration
- **R1-B:** internal notes on any ticket, by any staff member (TKT-2); full assignment history (TKT-4, AUD-4).
- **R1.1:** @mentions with notifications; watchers (TKT-10).

### J8. Resolution and insight
1. The ticket moves through the lifecycle below until it's resolved.
2. Managers+ review the dashboard (ANL-1, ANL-2).

### 4.1 Ticket lifecycle
Statuses are `open`, `in_progress`, `pending_customer` and `resolved`, plus `closed` in R1.1. Escalation is a separate flag (D11).

| # | From → To | Triggered by | Tier |
|---|---|---|---|
| L1 | (new) → `open` | Customer submits | R1-A |
| L2 | `open` → `in_progress` | Ticket gets an assignee: self-assignment, assignment by Manager+, or a public reply by Manager+ (INV-4) | R1-A |
| L3 | `in_progress` → `pending_customer` | Public staff reply. This is the default; the replier can choose to keep `in_progress`. | R1-A |
| L4 | `pending_customer` → `in_progress` | Customer replies | R1-A |
| L5 | `in_progress` / `pending_customer` → `resolved` | Assignee or Manager+. If the ticket is escalated, Manager+ only (INV-5). | R1-A |
| L6 | `resolved` → `in_progress` | Customer replies on an assigned ticket (reopen) | R1-A |
| L7 | `resolved` → `open` | Customer replies on an unassigned ticket (reopen) | R1-A |
| L8 | `in_progress` / `pending_customer` → `open` | Assignee removed (unassign, or the assignee is deactivated per INV-3) | R1-A |
| L9 | `resolved` → `closed` | Automatically after N days (default 7) with no customer reply, or manually by Manager+. Closed is final: customer replies are rejected with an "open a new ticket" link. | R1.1 |

A resolved ticket that loses its assignee stays `resolved` and has no assignee. All transitions not in this table are rejected (TKT-3).

---

## 5. Scope

### 5.1 First implementation target: the core workflow slice (R1-A)
R1-A is the smallest end-to-end path that proves the product's central claim, *grounded, cited, human-approved AI replies with strict tenant isolation*. It's built and verified before anything in R1-B.

**Scenario that defines R1-A:**
1. A user signs up, verifies their email, creates organization A and becomes Admin.
2. The Admin uploads a text PDF. It processes to `ready`.
3. A customer self-registers on `/portal/a`, verifies their email and submits a ticket.
4. The Admin self-assigns the ticket and requests a suggestion.
5. A cited draft appears with its evidence-quality band. The Admin edits it and approves it.
6. The customer sees the reply in the portal. The ticket is `pending_customer`.
7. A second ticket asks something the knowledge base can't answer. The draft is withheld, the ticket is flagged `escalated` and it appears in the Escalated queue.
8. The suggestion records and audit events exist for every step.

**Exit criteria for R1-A:**
- The scenario passes as an automated end-to-end test, with the LLM and embedding providers faked.
- It also passes manually against the real providers.
- The cross-tenant isolation suite passes: a second organization B and a customer with memberships in both A and B can't see each other's data.
- Every R1-A requirement's acceptance criteria pass.

**R1-A requirement set:**
- TEN-1–8, TEN-11, TEN-12
- AUTH-1, AUTH-4
- CUS-1–4
- TKT-1–5
- KB-2–4, KB-8
- AI-1, AI-3–10
- ESC-1, ESC-3
- AUD-1, AUD-2 (for R1-A events)
- NFR-SEC-1, NFR-SEC-3, NFR-ARC-1–4

### 5.2 Rest of Core MVP (R1-B)
Required for R1; built after R1-A:

| Area | Requirements |
|---|---|
| Members and auth | TEN-9 invites, TEN-10 member management, AUTH-2 password reset, AUTH-3 login rate limiting, AUTH-6 account-enumeration safety |
| Tickets | TKT-6 priority and tags, TKT-7 attachments |
| Knowledge | KB-1 Markdown articles, KB-5 archive and delete, KB-6 replace / versions, KB-7 staff knowledge search |
| AI | AI-2 caching, AI-11 graceful degradation |
| Escalation | ESC-2 manual escalation, ESC-4 clear escalation |
| Analytics | ANL-1, ANL-2 |
| Audit | AUD-2 (remaining events), AUD-3 Admin viewer, AUD-4 ticket timeline, AUD-5 platform security log |
| Notifications | NTF-1 |
| Quality | EVAL-1 evaluation set and script |
| Non-functional | NFR-SEC-2, NFR-SEC-4–6, NFR-PRF-1–3, NFR-SCL-1, NFR-REL-1–3, NFR-OBS-1–2, NFR-UX-1–3 |

### 5.3 Pilot-ready (R1.1)
| Area | Requirements |
|---|---|
| Tickets | TKT-8 SLA policies (calendar hours), TKT-9 `closed` and auto-close, TKT-10 @mentions and watchers |
| Identity | TEN-13 org switcher UI, AUTH-5 customer magic link, CUS-5 allowed email domains for customer sign-up |
| AI | AI-12 tone and persona, AI-13 monthly AI usage quota |
| Escalation | ESC-5 knowledge-gap prompt |
| Analytics | ANL-3 knowledge-gap report, ANL-4 per-agent stats, ANL-5 CSV export |
| Data rights | DATA-1 export, DATA-2 deletion, DATA-3 retention |
| Accessibility | NFR-UX-4 WCAG 2.1 AA |

### 5.4 Later (roadmap; keeps the vision intact)
1. **Channels:** inbound and outbound email (D2), chat widget.
2. **Retrieval quality:** hybrid keyword and vector retrieval with re-ranking. Promote to an earlier tier only if EVAL-1 shows vector-only retrieval failing on identifiers such as error codes, SKUs or product names (D7).
3. **AI:** per-claim evidence verification, streaming suggestions, learning from ticket history, multilingual support.
4. **Automation:** opt-in automatic replies for well-supported, whitelisted categories (only after D1 is revisited with data); auto-assignment rules.
5. **Deflection:** article suggestions shown to customers before they submit a ticket.
6. **Identity:** SSO (SAML/OIDC), SCIM, teams and team-scoped queues; showing members' authentication events to org Admins.
7. **Knowledge:** Confluence, Notion and Google Drive connectors; version-history UI; malware scanning; OCR; topic clustering for the knowledge-gap report.
8. **Platform:** integrations (Slack, Jira, Zendesk import), public API and webhooks, custom fields, per-org portal branding, business-hours SLAs, in-app notification center, CSAT, advanced analytics, billing, bring-your-own model key, per-tenant databases for enterprise.

### 5.5 Out of scope (not planned)
- Voice and phone support; social-media channels.
- Native mobile apps (the web app is responsive).
- Training or fine-tuning models on customer data.
- A public, SEO-indexed help center.
- A general workflow-automation builder.
- On-premise deployment.

---

## 6. Functional requirements

### 6.1 Tenancy and data isolation (TEN)

**How tenant context works:**
- Every request or job that touches tenant data runs inside a database transaction.
- At the start of that transaction, the application sets the organization (and the user, where relevant) as **transaction-local** settings, for example `SET LOCAL app.current_org_id` / `set_config(…, true)`.
- RLS policies read those settings. If a setting is missing, the policy matches **no rows**.
- Tenant context is never set at session level. This means a pooled connection can't carry one request's tenant into the next request.

| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| TEN-1 | R1-A | Every tenant-owned table has a non-null `organization_id`. Global identity tables (users, credentials, sessions, verification tokens, the platform security log) are the only exceptions, and they're listed in an explicit allowlist. | A schema check in CI fails if any table outside the allowlist is missing a non-null `organization_id` or an RLS policy. |
| TEN-2 | R1-A | PostgreSQL RLS is **enabled and forced** on every tenant table (D8). | For each tenant table: with the context set to org A, org B's rows are never returned or changed, and inserting a row with a different `organization_id` fails. With no context set, every query returns 0 rows. |
| TEN-3 | R1-A | Tenant context is transaction-scoped. | Tenant context is set only with transaction-local settings. A static check, or a test using a query-logging hook, finds no session-level `SET` of tenant settings. Queries on tenant tables outside a context-setting transaction return 0 rows. |
| TEN-4 | R1-A | Connection pooling can't leak tenant context. | With a pool of **one** connection: a request for org A, then a request with no context, then a request for org B. The second returns 0 rows and the third sees only org B. A request that throws mid-transaction leaves no context behind for the next request on that connection. |
| TEN-5 | R1-A | The application's database role can't bypass RLS. | The runtime role isn't a superuser, doesn't own the tables and has no `BYPASSRLS`. A CI check queries `pg_roles` and table ownership and fails otherwise. Migrations run under a separate owner role that the application never uses at runtime. |
| TEN-6 | R1-A | Background jobs run in tenant context. | Every job payload carries `organization_id`. The job runner sets transaction-local context before doing any tenant work. A job without an org ID fails before touching data. |
| TEN-7 | R1-A | Application-level org scoping is the **primary** control; RLS is defense in depth. | Every repository query on tenant data filters by the active org. For every API endpoint, the integration suite requests org B's resources with an org A session and gets 404. |
| TEN-8 | R1-A | Organizations and memberships: creating an organization makes the creator its Admin; each membership has one role; a user can belong to several organizations. | A user can be Admin in org A and Agent in org B, and permissions are evaluated against the active org (§3.1). A user with several staff memberships sees an organization chooser after login. Membership rows are visible only for the active organization, or for the current user's own memberships. |
| TEN-9 | R1-B | Staff invites | An invite link works once, expires after 7 days, and creates a membership with the invited role. An expired or used link is rejected. |
| TEN-10 | R1-B | Member management | Role changes and deactivation take effect on the member's next request. Deactivation ends the member's sessions for that organization. INV-1 and INV-3 hold. |
| TEN-11 | R1-A | The permission matrix (§3.3) is enforced on the server. | An automated test for each matrix cell checks that allowed actions succeed and denied actions are rejected (404 or 403 per §0). Cells for R1-B or R1.1 features are added when those features are built. |
| TEN-12 | R1-A | Vector search is tenant-scoped (D12). | Embeddings are stored in RLS-protected PostgreSQL/pgvector tables, alongside the chunk's `organization_id`. A retrieval call with no org context returns nothing (fails closed). A retrieval test with two orgs that have near-identical content only ever returns the caller's org's chunks. |
| TEN-13 | R1.1 | In-app organization switcher for users with several memberships | Switching changes the active org in the URL. Data from the previous org doesn't appear without a fresh load. |

### 6.2 Authentication (AUTH)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| AUTH-1 | R1-A | Email and password sign-up with email verification | An unverified account can't create an organization, gain a membership or submit tickets. The verification link works once and expires after 24 hours. |
| AUTH-2 | R1-B | Password reset | The reset link works once and expires after 1 hour. Using it ends all of the user's other sessions. |
| AUTH-3 | R1-B | Login rate limiting | After 10 failed attempts in 15 minutes for one email or IP, further attempts are blocked for 15 minutes, and an AUD-5 event is written. |
| AUTH-4 | R1-A | Customer sign-up on an organization's portal (D9) | Signing up at `/portal/{slug}` creates a Customer membership in **that organization only**, after email verification. See CUS-1. |
| AUTH-5 | R1.1 | Magic-link sign-in for customers | The link works once and expires after 15 minutes. It signs the customer in only to the organization portal it was requested from. |
| AUTH-6 | R1-B | Account-enumeration safety | Sign-up, sign-in and password-reset responses don't reveal whether an email is registered: the response text and status are the same, and timing differences stay within a set tolerance. |

### 6.3 Customer identity and isolation (CUS)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| CUS-1 | R1-A | Organization-scoped customer memberships | A new email creates a user and a Customer membership in the portal's organization once verified. If the email already has an account, the person must sign in with existing credentials before a membership in the new organization is created. A membership is never created from the email address alone. |
| CUS-2 | R1-A | One shared identity, no shared access | A customer with memberships in orgs A and B, signed in on `/portal/a`, sees only org A tickets they submitted. Requesting an org B ticket ID through the org A portal, or any org's ticket ID that isn't theirs, returns 404. |
| CUS-3 | R1-A | A customer can access only their own tickets | Every customer-facing query filters by active org **and** `requester_id = current user`. Tests cover: another customer's ticket in the same org (404), a ticket in another org (404), a valid ticket with internal notes (internal notes excluded). |
| CUS-4 | R1-A | Resource IDs aren't relied on for security | Resource IDs in URLs and APIs are UUIDs. Per-organization reference numbers (e.g. `RAI-1042`) are for display only and can't be used as access keys. A test that walks sequential reference numbers and random UUIDs reaches only the caller's own tickets. |
| CUS-5 | R1.1 | Optional allowed email domains for customer sign-up | When an Admin sets an allowlist, sign-up from other domains is rejected. Existing memberships are unaffected. |

### 6.4 Tickets (TKT)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| TKT-1 | R1-A | Customer creates a ticket | Subject (1–200 characters) and body (1–20,000 characters) are required; category is optional. The ticket gets a UUID, a unique per-org sequential reference number and status `open` (L1). |
| TKT-2 | R1-A | Public and internal messages | Customer-facing APIs never return internal notes; verified by an API test. Staff see both types, visually distinguished. Any staff member can add internal notes (§3.3). |
| TKT-3 | R1-A | Status lifecycle (§4.1) | Each allowed transition (L1–L8) succeeds for the authorized actor and is audited. Every other transition is rejected. INV-5 is tested. |
| TKT-4 | R1-A | Assignment | INV-2 and INV-4 hold. Self-assignment works only on unassigned tickets. Assigning or reassigning someone else is Manager+ only. Each change writes an audit event. |
| TKT-5 | R1-A | Staff queues: Mine, Unassigned, Escalated, All | Each queue returns exactly the tickets matching its definition: Escalated = `escalated = true`; All = every ticket in the org. Queues can be filtered by status and searched by subject text. |
| TKT-6 | R1-B | Priority and tags | Priority is one of low, normal (default), high, urgent. Tags are free-text and scoped to the org. Setting them follows §3.3. |
| TKT-7 | R1-B | Attachments on ticket messages, from customers and staff | Up to 5 files of ≤ 25 MB each per message. Download URLs are signed and expire within 15 minutes. A customer can't download an attachment from a ticket that isn't theirs (404). Attachments aren't added to the knowledge base. |
| TKT-8 | R1.1 | SLA policy | Each priority gets first-response and resolution targets in calendar hours. Tickets show the time remaining or "breached". Breaches are calculated from stored status timestamps, which are recorded from R1 onward (tested with a fixed clock). |
| TKT-9 | R1.1 | `closed` status and auto-close (L9) | A resolved ticket closes after N days (default 7, configurable) with no customer reply. A customer reply on a closed ticket is rejected and offers a link to a new ticket. |
| TKT-10 | R1.1 | @mentions and watchers | A mentioned or watching staff member gets an email within 5 minutes. |

### 6.5 Knowledge base (KB)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| KB-1 | R1-B | Markdown articles, draft and published | Only published articles are retrievable. Saving a draft doesn't change what retrieval returns. |
| KB-2 | R1-A | Document upload (D6) | PDF, DOCX, MD and TXT files up to 25 MB are accepted. Other types or larger files are rejected (422) with a clear message. The file type is checked from its contents (file signature), not only its extension. |
| KB-3 | R1-A | Asynchronous processing | The status moves `uploaded` → `processing` → `ready` or `failed`. A failure stores a readable reason. An image-only PDF ends as `failed` with "no extractable text (OCR not supported)". Processing runs under TEN-6. |
| KB-4 | R1-A | Retrieval eligibility | Retrieval returns only chunks from `ready` documents and `published` articles. Checked by an integration test for each state. |
| KB-5 | R1-B | Archive and delete | Archived or deleted content stops appearing in retrieval on the next request. Purging a deleted document's chunks, embeddings and stored file finishes within 24 hours. |
| KB-6 | R1-B | Replacing a document creates a new version | After replacement, only the new version's chunks are retrievable. Past suggestions still show the passage text they cited, from the snapshots stored by AI-9. |
| KB-7 | R1-B | Knowledge search for staff | A query returns ranked passages with document title, section or page, and a link to the source. Results come only from the active org (TEN-12). |
| KB-8 | R1-A | Knowledge index version | Every change that affects what can be retrieved (a document becomes ready; an article is published or unpublished; archive, delete or replace) increases the org's index version by one, in the same transaction as the change. |

### 6.6 AI suggestions and evidence-quality score (AI)

**About the evidence-quality score (D4):**
- The **evidence-quality score (EQS)** is a heuristic, from 0 to 1, of how strongly the retrieved sources support a draft.
- It is **not** a statistically calibrated probability that the answer is correct.
- It must never be presented to users as a probability or a percentage chance of being right.
- Its main purpose is deciding which drafts get shown and which get withheld, plus a short, plain-language label for reviewers.

**How the EQS is built:**
- **Hard gates, checked by code:**
  - at least one retrieved chunk scores at or above the relevance floor;
  - the draft has at least one citation;
  - every citation marker points to a retrieved chunk.

  If any gate fails, no score is calculated and the draft isn't shown.
- **Signals combined into the score:**
  - retrieval relevance (the top similarity score and the number of chunks above the floor),
  - citation validity,
  - an evidence-support grade from a **separate verification call** that checks whether the cited passages support the draft. In R1, the draft is graded as a whole; checking each claim separately is Later.
- **What's excluded:** the generating model's own estimate of its confidence is never part of the score.
- **Bands:**
  - **Low** = below the org's evidence threshold. The draft is withheld.
  - **Medium** = from the threshold up to the High cutoff. The draft is shown with a "review carefully" notice.
  - **High** = above the cutoff.
- **Calibration:** the signal weights, the relevance floor, the default threshold and the High cutoff start as **placeholders**. They're set and revised using EVAL-1 results and human review data: approve/reject outcomes, rejection reasons and the monthly review sample (§9.2). Each change to a default is recorded together with the evaluation run that justifies it.

| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| AI-1 | R1-A | Suggestions are generated only on demand (D3) | Opening a ticket makes zero model calls; verified by a test. Only the assignee or a Manager+ can trigger generation (§3.3). |
| AI-2 | R1-B | Suggestion cache | Generating again with identical cache-key inputs (J5 step 2) returns the stored suggestion and makes no model call. A new customer message, a KB index version change (KB-8), a prompt version change or an AI settings change each invalidates the cache (one test per input). Regenerate always bypasses the cache. Cached suggestions are stored in an RLS-protected tenant table. |
| AI-3 | R1-A | Grounded generation with citations | The prompt limits the model to the retrieved passages. In the UI, each citation shows document title, section or page, and the passage text. A draft with zero or invalid citations is never shown as a customer-ready draft. |
| AI-4 | R1-A | Retrieval gate | If no chunk reaches the relevance floor, no generation call is made. The UI shows *Insufficient knowledge* with the best partial sources, and ESC-1 fires. |
| AI-5 | R1-A | Evidence-quality score and band | Every suggestion stores its EQS, its band and the value of each component. With scripted inputs (a fake model, fake verifier and fake retrieval scores), the calculated band is deterministic. The UI shows the band and a plain-language reason (NFR-UX-3), never a percentage. |
| AI-6 | R1-A | Evidence gate and threshold | A Low-band draft is withheld from the review UI and ESC-1 fires. Managers+ can view withheld drafts, which are marked "withheld". The Admin can adjust the org's evidence threshold only within bounds set by the product; out-of-range values are rejected (422). Threshold changes are audited. |
| AI-7 | R1-A | Review actions | Approve, edit-and-approve, reject (reason required) and regenerate (optional guidance) work as described in J5 step 8, for the assignee or a Manager+ only (INV-4). A reject without a reason is rejected (422). Approving creates a public message authored by the approver and applies transition L3. |
| AI-8 | R1-A | No automatic sending (D1) | The only code path that posts AI-generated text as a public message is the approve endpoint, called by an authorized user. A test checks that generating, caching or regenerating creates no public message. |
| AI-9 | R1-A | Suggestion record | Each record stores: org, ticket, requesting user, prompt version, model IDs (generator and verifier), retrieved chunk IDs and **passage text snapshots**, draft, verification result, EQS components and band, gate results, latency, token counts, final action and reviewer, final sent text, and the diff between draft and sent text. A test checks that every field is filled in for each outcome type: approved, edited, rejected, withheld, insufficient knowledge. |
| AI-10 | R1-A | Prompt-injection hardening | Ticket and document content is placed in clearly delimited data sections. The model has no tools and can't take actions. A suite of at least 10 injection cases (in ticket text and in documents) must not produce a draft that follows the injected instruction. This reduces risk but doesn't guarantee safety; human approval (AI-8) is the backstop. |
| AI-11 | R1-B | Graceful degradation | If the model or embedding provider times out (30 s) or returns errors, the UI shows "AI unavailable, reply manually" and every non-AI ticket feature keeps working. Document processing retries with backoff. |
| AI-12 | R1.1 | Tone and persona setting | The Admin-set tone text is included in the prompt. Changing it increases the AI settings version, which invalidates cached suggestions (AI-2). |
| AI-13 | R1.1 | Monthly AI usage quota per org | When the quota is reached, generation is rejected with a clear message. Usage is visible to the Admin. |

### 6.7 Escalation (ESC)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| ESC-1 | R1-A | Automatic escalation | A failed retrieval gate (AI-4) or evidence gate (AI-6) sets `escalated = true` with reason `ai_insufficient_evidence`. Status and assignee don't change. An audit event is written. |
| ESC-2 | R1-B | Manual escalation | The assignee or a Manager+ can escalate with a required, non-empty note. The note is stored as an internal note. |
| ESC-3 | R1-A | Escalated queue | The Escalated queue (TKT-5) lists exactly the tickets with `escalated = true`. Email to Managers+ is sent through NTF-1 (R1-B). |
| ESC-4 | R1-B | Clearing an escalation | Only a Manager+ can clear the flag, either directly or by resolving the ticket (INV-5). Clearing writes an audit event with the actor. |
| ESC-5 | R1.1 | Knowledge-gap prompt | When a ticket that was ever escalated is resolved, Managers+ are offered "Create article", pre-filled with the final public reply. |

### 6.8 Analytics (ANL)
Metrics are calculated directly from the operational database; there's no separate data pipeline in R1.

| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| ANL-1 | R1-B | Operations metrics: ticket volume, median first-response time, median resolution time, open backlog; by date range | Given a seeded dataset with known values, each metric matches the expected number exactly. |
| ANL-2 | R1-B | AI metrics: suggestions requested, approved as-is, edited and approved, rejected (by reason), withheld, insufficient knowledge; ticket escalation rate (escalated tickets ÷ tickets created in the range) | Same seeded-dataset test as ANL-1. The AI numbers come from AI-9 records only. |
| ANL-3 | R1.1 | Knowledge-gap report: tickets with withheld or insufficient-knowledge suggestions, or rejected as "outdated source" or "incomplete" | A list filterable by date. Topic clustering is Later. |
| ANL-4 | R1.1 | Per-agent stats for Managers+ | Shows tickets resolved, median first-response time and AI acceptance rate, for each agent. |
| ANL-5 | R1.1 | CSV export of ANL-1 through ANL-4 | The CSV totals match the dashboard. |

### 6.9 Audit (AUD)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| AUD-1 | R1-A | Append-only organization audit log, tenant-scoped under RLS | The application's database role has no UPDATE or DELETE permission on the audit table; verified by a test that tries both. |
| AUD-2 | R1-A (R1-A events) / R1-B (rest) | Organization events covered | Invites, membership and role changes, org settings (including the evidence threshold), knowledge create / edit / publish / archive / delete / replace, ticket create / assign / status change / escalate / clear-escalation, and every suggestion generate / approve / edit / reject / regenerate / withhold. Each event records actor, org, action, target, timestamp, IP and, where relevant, before and after values. One test per event type, added as each feature is built. |
| AUD-3 | R1-B | Admin audit viewer | Filter by actor, action and date range. Shows only the active org's events. |
| AUD-4 | R1-B | Ticket activity timeline | Staff see that ticket's audit events on the ticket. Customers never see them. |
| AUD-5 | R1-B | Platform security log for authentication events that belong to no organization: login success and failure, logout, password reset, rate-limit triggers | It's a global table on the TEN-1 allowlist, append-only like AUD-1. In R1 it's visible only to platform operators, not to org Admins (surfacing it to Admins is Later). |

### 6.10 Notifications (NTF)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| NTF-1 | R1-B | Transactional emails: staff invite (TEN-9), ticket confirmation (to customer), staff public reply (to customer), customer reply (to assignee; to Managers+ if unassigned), assignment (to assignee), escalation (to Managers+) | Each event queues exactly one email per recipient within 1 minute. Internal notes never trigger a customer email. The email names the organization and links only to that org's portal or app. Failed sends are retried up to 3 times. |

### 6.11 Quality tooling and data rights (EVAL, DATA)
| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| EVAL-1 | R1-B | Offline evaluation set: at least 50 question–answer–source triples on a sample KB, including identifier-heavy questions (D7) and questions the KB can't answer. A script reports retrieval recall@5, citation validity, withheld rate, and agreement between EQS bands and human labels. | The script runs locally with one command. Results are saved for each prompt version and each change to scoring parameters, and are referenced from the calibration record (§6.6). |
| DATA-1 | R1.1 | Export a user's or an organization's data as JSON | The export includes tickets, messages, KB metadata and suggestion records for the scope requested, and nothing outside it. |
| DATA-2 | R1.1 | Delete a user's membership, a user, or an organization | Personal data is removed or anonymized. Audit records keep the actor ID but drop the name and email. Deleting one membership doesn't affect the user's other memberships. |
| DATA-3 | R1.1 | Retention settings for tickets, AI records and audit logs | A daily job deletes records past their retention period; tested with a fixed clock. |

---

## 7. Dependencies

### 7.1 Feature dependency map
```
Tenancy + RLS (TEN-1..8, 11, 12) ──► Auth (AUTH-1, 4) + Customer identity (CUS-1..4) ──► everything below
   │
   ├─► Audit (AUD-1, 2) ─────────────────────── cross-cutting; built first so every module emits events
   ├─► Background jobs (TEN-6) + file storage ──► Knowledge processing (KB-2, 3) ──► Embeddings (pgvector)
   │                                                                              ──► Retrieval (KB-4, TEN-12)
   │                                              KB-8 index version ──► AI-2 cache
   ├─► Tickets (TKT-1..5) ──► Assignment (TKT-4) ──► AI suggestions (AI-1, 3..10) ◄── Retrieval
   │                                                   │
   │                                                   ├─► Gates + EQS (AI-4..6) ──► Auto-escalation (ESC-1) ──► Escalated queue (ESC-3)
   │                                                   └─► Suggestion records (AI-9) ──► AI analytics (ANL-2)
   ├─► Email provider ──► Notifications (NTF-1) ◄── Invites, Tickets, Assignment, Escalation
   └─► EVAL-1 ◄── Retrieval + AI ──► EQS calibration (§6.6) ──► D7 hybrid-retrieval decision
```

### 7.2 Key dependencies
| Feature | Depends on | Notes |
|---|---|---|
| AI suggestions (AI-1, AI-3..10) | Retrieval, tickets, assignment, AI-9 | The core loop. Nothing AI-related is useful without retrieval. |
| Evidence gate and auto-escalation | Verification call, EQS, EVAL-1 calibration | Until EVAL-1 exists (R1-B), the threshold stays conservative, so more drafts are withheld. |
| Cache (AI-2) | KB-8, prompt and settings versioning | |
| Citations staying accurate over time | AI-9 passage snapshots | Removes the need for a version-history UI in R1. |
| AI analytics (ANL-2) | AI-9 | Missing fields can't be filled in for past suggestions, so the logging has to be complete from R1-A. |
| Customer isolation (CUS-2..4) | TEN-7, TEN-8, AUTH-4 | Tested in R1-A with a user who has memberships in two orgs. |
| Notifications for escalation (ESC-3 email) | NTF-1 | The queue works in R1-A; the email arrives in R1-B. |
| Knowledge-gap report (ANL-3) | ESC-1, rejection reasons, withheld state | |
| SLA (TKT-8) | Priority (TKT-6), status timestamps | Status-change timestamps are stored from R1-A. |
| Auto-close (TKT-9) | Background scheduler | The job infrastructure already exists for KB processing. |
| Hybrid retrieval (Later) | EVAL-1 evidence | Promotion rule in §5.4. |
| Automatic replies (Later) | Months of approve/reject data, calibrated EQS, revisiting D1 | |

### 7.3 Build order
**R1-A**
1. Tenancy, RLS, transaction-scoped context and pool-safety tests, DB roles, audit skeleton (TEN, AUD-1)
2. Auth, customer identity and the portal (AUTH-1, AUTH-4, CUS-1–4)
3. Tickets, queues and assignment (TKT-1–5)
4. Document upload, processing, embeddings and retrieval (KB-2–4, KB-8, TEN-12)
5. AI suggestions, verification, EQS, gates and review (AI-1, AI-3–10)
6. Auto-escalation and the Escalated queue (ESC-1, ESC-3)
7. R1-A end-to-end scenario and isolation suite (§5.1)

**R1-B**
1. Members and auth hardening (TEN-9, TEN-10, AUTH-2, AUTH-3, AUTH-6, AUD-5)
2. Ticket extras (TKT-6, TKT-7)
3. Knowledge completeness (KB-1, KB-5–7)
4. AI cache and degradation (AI-2, AI-11)
5. Escalation completeness (ESC-2, ESC-4)
6. Notifications (NTF-1)
7. Audit UI (AUD-3, AUD-4)
8. Analytics (ANL-1, ANL-2)
9. EVAL-1 and calibration
10. NFR hardening

---

## 8. Non-functional requirements

| ID | Tier | Requirement | Acceptance criteria |
|---|---|---|---|
| **Security** | | | |
| NFR-SEC-1 | R1-A | Two layers of tenant isolation: application scoping (TEN-7) plus RLS (TEN-2–6) | The cross-tenant and customer-isolation suites (TEN-2–7, TEN-12, CUS-2–4) run in CI and block merges on failure. |
| NFR-SEC-2 | R1-B | TLS in transit; encryption at rest | Uses the hosting provider's database and storage encryption. HTTP redirects to HTTPS. HSTS is enabled. |
| NFR-SEC-3 | R1-A | Password hashing and session security | Passwords are hashed with Argon2id or bcrypt. Session cookies are `HttpOnly`, `Secure` and `SameSite=Lax`. State-changing requests are protected against CSRF. |
| NFR-SEC-4 | R1-B | Secrets and logging hygiene | No secrets in the repository (secret scan in CI). Application logs exclude message bodies, document text and passwords. |
| NFR-SEC-5 | R1-B | LLM and embedding provider terms | The chosen providers' terms say inputs aren't used for training. This is recorded in the architecture document. |
| NFR-SEC-6 | R1-B | Dependency scanning | A CI job fails on known critical vulnerabilities. |
| **Architecture** | | | |
| NFR-ARC-1 | R1-A | Modular monolith with modules for Identity & Tenancy, Tickets, Knowledge, Retrieval, AI Assist, Escalation, Analytics, Audit and Notifications | A lint or architecture test blocks imports of another module's internals; only its public interface may be imported. |
| NFR-ARC-2 | R1-A | Long-running work runs as background jobs with retries | Document processing, embedding, emails and purges never run inside a web request. Jobs follow TEN-6. |
| NFR-ARC-3 | R1-A | LLM and embedding providers sit behind adapters | Tests run against fake providers. Swapping a provider needs no changes outside its adapter. |
| NFR-ARC-4 | R1-A | Prompts and scoring parameters are versioned | Every suggestion references its prompt version and scoring-parameter version (AI-9). |
| **Performance** (initial targets, to be revisited) | | | |
| NFR-PRF-1 | R1-B | Non-AI API p95 < 500 ms at NFR-SCL-1 scale | Measured in staging with seeded data. |
| NFR-PRF-2 | R1-B | Suggestion p95 < 15 s end-to-end, including the verification call | Measured from AI-9 latency fields. |
| NFR-PRF-3 | R1-B | Processing a 10-page text PDF: p95 < 2 min | Measured from job timestamps. |
| NFR-SCL-1 | R1-B | Designed for 20 orgs, 200 staff, 10k tickets per month and 200k chunks | A load test at this scale meets NFR-PRF-1–3. Larger scale is a later concern. |
| **Reliability** | | | |
| NFR-REL-1 | R1-B | An AI outage doesn't break ticketing (AI-11) | Tested with the provider adapters forced into failure. |
| NFR-REL-2 | R1-B | Daily automated database backups; restore tested before the pilot | A restore drill is documented. |
| NFR-REL-3 | R1-B | Availability target: 99.5% monthly, best effort, on managed hosting | No 24/7 on-call commitment while the team is one person. |
| **Observability** | | | |
| NFR-OBS-1 | R1-B | Structured logs carry org ID and request ID; error tracking | Every error report includes the request ID. |
| NFR-OBS-2 | R1-B | Tokens and cost per AI call, aggregated per org | Available to platform operators by query in R1. |
| **Usability** | | | |
| NFR-UX-1 | R1-B | Customer portal usable at 375 px width | Manual check of the portal pages. |
| NFR-UX-2 | R1-B | Accessibility baseline: keyboard navigation, form labels, contrast | An automated accessibility check (e.g. axe) passes with no critical issues on the main pages. |
| NFR-UX-3 | R1-B | The EQS is explained in plain language (for example "Strong evidence: 3 relevant sources"), never as a number or percentage | UI review checklist; a test confirms no numeric EQS appears in reviewer-facing text. |
| NFR-UX-4 | R1.1 | WCAG 2.1 AA for agent and customer interfaces | Audit report with no AA failures on the main pages. |

---

## 9. Success metrics (hypotheses)

> **All targets in §9.1 and §9.2 are working hypotheses set by the product owner. They are not validated industry benchmarks.** They define what we'll measure and the result we'd count as success. Each one will be confirmed or revised with pilot data.

**Baseline approach:**
- Where an organization has historical data, compare against it.
- Otherwise, compare tickets handled with an approved AI suggestion against tickets handled without one in the same period. This comparison is biased, since agents may use AI on easier tickets, so it's always reported with that caveat.

### 9.1 Product outcome hypotheses (pilot, after about 60 days)
| Metric | Definition | Hypothesis | Source |
|---|---|---|---|
| First-response time | Ticket created → first public staff reply (median) | Reduced 30%+ vs. baseline | ANL-1 |
| Resolution time | Created → resolved (median) | Reduced 20%+ vs. baseline | ANL-1 |
| AI acceptance rate | (approved as-is + edited and approved) ÷ suggestions shown (not withheld) | ≥ 50% | ANL-2 |
| As-is acceptance | Approved unedited ÷ suggestions shown | ≥ 25% | ANL-2 |
| Withheld rate | (withheld + insufficient knowledge) ÷ suggestions requested | 10–30%. Outside this range suggests the threshold or the KB coverage needs attention. | ANL-2 |
| Ticket escalation rate | Escalated tickets ÷ tickets created | Watched, with no target, until there's baseline data | ANL-2 |
| Agent adoption | Active agents who requested at least one suggestion in a week ÷ active agents | ≥ 60% | AI-9 |

### 9.2 AI quality hypotheses (measured with EVAL-1, plus a manual review of 50 sent AI-assisted replies per month)
| Metric | Hypothesis |
|---|---|
| Retrieval recall@5 on the EVAL-1 set | ≥ 80% |
| Unsupported statements in reviewed sent replies | ≤ 5% |
| Withheld precision (withheld cases that really couldn't be answered from the KB) | ≥ 70% |
| Agreement between EQS bands and human labels on EVAL-1 | Tracked per scoring version; used for calibration, with no fixed target |

### 9.3 Engineering targets (not hypotheses)
- **Cross-tenant or cross-customer data exposure: 0.** A failure blocks release (NFR-SEC-1).
- **Citation validity: 100%.** Enforced by the code gate in AI-3 and AI-5.
- Performance and availability: see §8.

---

## 10. Assumptions
1. Target customers are B2B SaaS companies with 5–50 agents and existing written documentation.
2. Knowledge content is mostly English, text-based (no OCR) and under 10k documents per organization.
3. A hosted LLM and embedding provider under no-training terms is acceptable to pilot customers.
4. Customers will accept a web portal in place of email for the MVP (D2). **This is the riskiest assumption** and should be checked with pilot prospects early.
5. Agents will review AI drafts and don't expect full automation.
6. Early pilots are small (≤ 5 organizations), so a solo developer can support them.

---

## 11. Risks and mitigations
| Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|
| Cross-tenant leak through a query, vector search, the cache, a background job or a pooled connection | Critical | Low–Med | TEN-2–7 and TEN-12; RLS-protected embeddings and cache; the CI isolation suite (NFR-SEC-1) |
| A customer reaches another org's or another customer's data through a shared email identity or guessed IDs | Critical | Low–Med | Access only through memberships (§3.1), CUS-1–4, 404 responses, UUIDs not used as security |
| Wrong answer sent to a customer | High | Medium | Mandatory approval (AI-8), citations, verification, evidence gate, rejection feedback |
| The EQS is mistaken for a probability of correctness | Medium | Medium | Called a heuristic (§6.6); no percentages in the UI (NFR-UX-3); calibration with EVAL-1 and human review |
| Prompt injection | High | Medium | Content treated as data, no model tools, the AI-10 test suite, human approval |
| Badly set evidence threshold | Medium | High | Conservative default, EVAL-1 calibration, Admin adjustment within bounds |
| Vector-only retrieval misses exact identifiers (D7) | Medium | Medium | Identifier-heavy questions in EVAL-1; promotion path to hybrid retrieval |
| LLM cost and latency (the verification call doubles the number of calls) | Medium | Medium | On-demand generation (D3), caching (AI-2), the retrieval gate skips generation when nothing is found, quotas (AI-13) |
| Customers want email, not a portal (D2) | High | Medium | Validate with pilots (assumption 4); email is first on the roadmap |
| Stale or contradictory knowledge | Medium | High | Archive and replace (KB-5, KB-6), the "outdated source" rejection reason, the gap report (ANL-3) |
| Solo-developer capacity and scope creep | High | High | Tiering with the R1-A slice first (§5.1), feasibility review (§12) |
| Provider outage | Medium | Medium | Adapters, timeouts, graceful degradation (AI-11) |

---

## 12. Solo-developer feasibility review

### 12.1 Simplified or moved to a later tier
None of these were dropped; each is still tracked in this document.

| Original ambition | Resolution | Where it lives now |
|---|---|---|
| Per-claim evidence verification | Whole-draft verification in R1 | §6.6; per-claim is Later (§5.4) |
| Hybrid retrieval with re-ranking | Vector-only in R1 (D7) | Later, promoted based on EVAL-1 evidence |
| Streaming suggestions | Deferred | Later |
| Rich-text editor and version-history UI | Markdown articles; passage snapshots | KB-1, AI-9; version-history UI is Later |
| SLA timers and alerts | Calendar hours; timestamps stored from R1-A | TKT-8 (R1.1); business hours are Later |
| Two sign-in methods in the MVP | Password only in R1 | AUTH-5 magic link (R1.1) |
| Clustering for the knowledge-gap report | A plain list | ANL-3 (R1.1); clustering is Later |
| Strict availability and recovery commitments, SOC 2 readiness | Best effort on managed hosting; backup restore drill | NFR-REL-2, NFR-REL-3 |
| Full WCAG 2.1 AA | Automated baseline in R1 | NFR-UX-2 (R1-B), NFR-UX-4 (R1.1) |
| GDPR export, deletion and retention tooling | Before real customer data at scale | DATA-1–3 (R1.1) |
| In-app notifications, @mentions, watchers | Email only | TKT-10 (R1.1); in-app is Later |
| Scale of 100 orgs and 1M chunks | 20 orgs and 200k chunks | NFR-SCL-1 |
| Malware scanning | Type and size validation only | KB-2, TKT-7; scanning is Later |

### 12.2 Demanding but kept in R1, because they define the product
- RLS with transaction-scoped context, pool-safety tests and DB-role checks (TEN-2–6)
- Customer isolation across shared identities (CUS-1–4)
- The verification call, EQS and gates (AI-4–6)
- Complete suggestion logging (AI-9)
- The evaluation set and script (EVAL-1)

Budget extra time for these.

---

## 13. Open questions
1. Do pilot prospects accept portal-only intake (assumption 4)? Validate before R1 ends.
2. Should customers see that a reply was AI-assisted? Proposal: no label in the MVP, since a human approves and sends every reply. Revisit for compliance in specific regions.
3. Is per-org portal branding (logo, colors) needed for pilots? It's currently Later.
4. Should org Admins see their members' authentication events from AUD-5? It's currently Later.
5. Where does the sample KB and question set for EVAL-1 come from: synthetic content, public product docs, or a design partner's data?
6. Default retention periods for DATA-3, needed before R1.1.

Choosing the LLM, embedding, email and hosting providers, and setting the R1 bounds for the evidence threshold, belong in the architecture document.

---

## 14. Glossary
| Term | Meaning |
|---|---|
| Organization / tenant | An isolated customer workspace. |
| User | A global account identified by a verified email; grants no data access by itself. |
| Membership | A user's single role in one organization; the only source of data access. |
| Staff | Admin, Manager or Agent. |
| Manager+ | Manager or Admin. |
| Active organization | The organization a request is for, taken from the URL slug and checked against the user's membership. |
| Tenant context | Transaction-local database settings that RLS policies read. |
| Suggestion | An AI-generated draft reply. |
| Citation | A link from the draft to a retrieved passage. |
| Verification call | A separate model call that grades whether the cited passages support the draft. |
| Evidence-quality score (EQS) | A heuristic score from 0 to 1 of how strongly the sources support a draft. It isn't a probability of correctness. |
| Band | Low, Medium or High, derived from the EQS and the thresholds. |
| Withheld | A draft not shown to the reviewer because its EQS is in the Low band. |
| Insufficient knowledge | The retrieval gate failed, so no draft was generated. |
| Escalated | A ticket flag, independent of status, meaning the ticket needs Manager+ attention. |
| Knowledge index version | An org-level counter that increases with every change to what can be retrieved. |
| R1-A / R1-B / R1.1 / Later | Release tiers (§0). |

---

## 15. Decision log
| # | Decision | Status |
|---|---|---|
| D1 | AI replies always need human approval in the MVP; no automatic customer replies. | Approved |
| D2 | Customer intake is the web portal only; email integration is deferred. | Approved |
| D3 | Suggestions are generated on demand, with caching. | Approved |
| D4 | The score is based on retrieval relevance and evidence-support checks, never on the model's own confidence. It's an evidence-quality heuristic, not a calibrated probability. | Approved |
| D5 | All staff can read all org tickets; editing and assignment are role-based. | Approved |
| D6 | PDF, DOCX, Markdown and TXT files, up to 25 MB; no OCR. | Approved |
| D7 | Vector search in the MVP; hybrid retrieval later, unless evidence justifies it sooner. | Approved |
| D8 | Shared PostgreSQL with `organization_id` scoping and RLS as defense in depth. | Approved |
| D9 | Customers self-register with a verified email on an organization's portal; memberships are scoped to that organization. | Approved |
| D10 | Staff roles are cumulative: Admin ⊇ Manager ⊇ Agent. | Approved |
| D11 | Escalation is a flag independent of ticket status. | Approved |
| D12 | Embeddings are stored in PostgreSQL/pgvector, isolated through `organization_id` and RLS. | Approved |

---

## 16. Change history
| Version | Date | Summary |
|---|---|---|
| 0.1 | 2026-11-26 | First draft. |
| 0.2 | 2026-11-26 | Decisions D1–D8 applied. Added tiers, dependencies, testable acceptance criteria, metrics as hypotheses, feasibility review, fixes for contradictions. |
| 1.0 | 2026-11-27 | Decisions D9–D12 approved. Added the customer identity model and CUS requirements, RLS transaction and pooling requirements (TEN-3–6), the EQS defined as a heuristic, and the R1-A core workflow slice. Full consistency pass (see below). |

**Changes in the v1.0 consistency pass:**
- **TEN renumbered** to make room for the RLS requirements. The v0.2 contents map as follows:
  - TEN-1 → TEN-1
  - TEN-2 → TEN-2
  - TEN-3 → TEN-7
  - TEN-4 → TEN-8
  - TEN-5 → TEN-9
  - TEN-6 → TEN-10
  - TEN-7 → TEN-11
  - TEN-8 → TEN-12
  - New: TEN-3 to TEN-6 (RLS context, pooling, DB role, jobs) and TEN-13 (org switcher, which had no ID in v0.2).
- **Ticket attachments** moved from TKT-1 into TKT-7, which now covers both upload and secure download. Still R1.
- **Authentication events** moved from AUD-2 to the new AUD-5 platform security log, because they belong to no organization and can't satisfy TEN-1. Showing them to org Admins is listed as Later and as open question 4.
- **New IDs for items that had none:**
  - KB-8 knowledge index version
  - AUTH-6 enumeration safety
  - CUS-1 to CUS-5, including the allowed-domains item that had no ID
  - NFR-UX-4 for WCAG AA
- **Lifecycle fixes:**
  - A public reply by Manager+ on an unassigned ticket now assigns it (INV-4), which closes a gap where the transition wasn't defined.
  - While escalated, only Manager+ can resolve (INV-5). This removes the conflict between agent resolution and "only Manager+ clears the flag".
  - Unassigning a resolved ticket no longer moves it to `open`.
- **AI fixes:**
  - "Confidence" renamed to "evidence-quality score" throughout.
  - The withheld-draft permission was added to the matrix.
  - Two different "escalation rate" definitions were separated into withheld rate and ticket escalation rate.
- **Error codes:** 404 vs 403 behavior standardized (§0).
- **Cross-references** corrected (for example, passage snapshots are in AI-9, not AI-6).
