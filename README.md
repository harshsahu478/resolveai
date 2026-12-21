# ResolveAI

**A multi-tenant customer support platform built with TypeScript, React,
NestJS, and PostgreSQL.**

ResolveAI is a B2B customer-support platform designed to help teams
manage customer conversations through a shared ticket workspace and
customer portal. The project focuses on secure tenant isolation,
reliable ticket workflows, role-based access, and an auditable
foundation for AI-assisted support.

> **Project status:** Milestones 0--3 are complete. The project is still
> under active development. Knowledge-base ingestion and grounded AI
> reply assistance are planned for later milestones and should not be
> presented as shipped functionality until implemented and verified.

## At a glance

-   **Project type:** Full-stack, multi-tenant B2B SaaS
-   **Backend:** NestJS, TypeScript, REST API
-   **Frontend:** React 19, TypeScript
-   **Database:** PostgreSQL
-   **ORM / migrations:** Drizzle ORM
-   **Authentication:** Supabase Auth, integrated through the API
-   **Monorepo:** pnpm workspaces
-   **Status:** Milestones 0--3 complete; further development in
    progress

## Why I built ResolveAI

Customer-support teams need more than a basic ticket CRUD application.
They need a system where multiple organizations can work independently,
users only access data they are authorized to see, ticket state changes
remain consistent, and important actions can be audited.

ResolveAI is my attempt to engineer that foundation as a
production-minded full-stack system. The emphasis is not only on
building UI features, but also on the backend boundaries, database
permissions, tenant isolation, and tests that make those features
dependable.

## Implemented scope

The following scope corresponds to the completed Milestones 0--3.

### Platform foundation

-   pnpm monorepo structure for the application and shared packages.
-   React-based web application.
-   NestJS REST API.
-   Background worker application.
-   Shared configuration and build tooling.
-   Continuous-integration workflow for validating the codebase.

### Database and tenant isolation

-   PostgreSQL data model for organizations and memberships.
-   Database-level tenant isolation using Row-Level Security (RLS).
-   Separate database roles for migrations and application runtime.
-   Runtime database permissions designed to follow least privilege.
-   Transaction-scoped tenant context for tenant-aware database
    operations.
-   Audit-log foundation for recording important application actions.

### Authentication and organization access

-   Supabase Auth integrated through the backend API.
-   Server-managed session cookies.
-   CSRF protections for cookie-authenticated requests.
-   Organization and membership-based access.
-   Role-aware authorization for protected operations.
-   Customer access scoped to the relevant organization.

### Ticket workflows

-   Ticket creation and management.
-   Public and internal message distinction.
-   Ticket assignment and support queues.
-   Ticket status lifecycle and escalation workflow.
-   Server-side role and permission checks.
-   Auditing of important ticket actions.

*Exact route coverage, workflow edge cases, and test counts should be
taken from the current repository test results rather than assumed from
this overview.*

## Engineering highlights

### Multi-tenant data isolation

A central design goal is preventing one organization from accessing
another organization's data. ResolveAI uses PostgreSQL Row-Level
Security alongside application-level authorization. Tenant context is
applied within database transactions so tenant-aware queries execute
under the intended organization scope.

### Least-privilege database access

The database separates the migration/owner role from the runtime
application role. The application runtime should not need schema-owner
privileges to serve requests. This separation reduces the permissions
available to the process that handles normal application traffic.

### Explicit authentication boundaries

Authentication is integrated through the API rather than relying on the
browser to make privileged database decisions. Session cookies and CSRF
protections are part of the request security model.

### Consistent ticket lifecycle

Ticket workflow rules belong in shared domain logic rather than being
scattered across UI components and controllers. Database transaction and
row-locking techniques are used where concurrent updates could otherwise
produce inconsistent outcomes.

### Automated verification

The project uses automated tests and CI to validate application behavior
and builds. The exact current test count and CI checks should be
confirmed from the latest successful run before publishing numerical
claims.

## Architecture

At a high level, the application is organized into these parts:

``` text
ResolveAI
├── Web application
│   └── React + TypeScript
├── REST API
│   └── NestJS + TypeScript
├── Worker
│   └── Background processing
├── Shared packages
│   └── Domain logic, database access, and shared configuration
└── PostgreSQL
    └── Tenant-aware data model, RLS, and audit records
```

The API is the application boundary for authentication, authorization,
and business operations. PostgreSQL provides persistent storage and an
additional tenant-isolation boundary through RLS. Shared packages help
keep domain rules and infrastructure contracts consistent across
applications.

## Technology stack

  Area                 Technology
  -------------------- ---------------------------------------------
  Language             TypeScript
  Frontend             React 19
  Backend              NestJS
  API style            REST
  Database             PostgreSQL
  ORM and migrations   Drizzle ORM
  Authentication       Supabase Auth
  Monorepo             pnpm workspaces
  Testing              Vitest (verify current package-level usage)
  CI                   GitHub Actions

## Repository structure

The repository is a pnpm monorepo. The exact package and directory names
may evolve as the project develops.

``` text
.
├── apps/
│   ├── api/
│   ├── web/
│   └── worker/
├── packages/
│   ├── database/
│   ├── domain/
│   └── config/
├── docs/
│   ├── PRD.md
│   └── ARCHITECTURE.md
├── package.json
└── pnpm-workspace.yaml
```

Check the current repository before relying on this illustrative tree;
remove or rename entries that do not match the actual checkout.

## Getting started

The commands and environment variables below must be checked against the
current `README`, package scripts, and example environment files before
treating this section as a verified setup guide.

### Prerequisites

-   Node.js version supported by the repository
-   pnpm version supported by the repository
-   PostgreSQL
-   Supabase project credentials if the current development environment
    requires Supabase Auth

### Installation

``` bash
git clone <your-repository-url>
cd resolveai
pnpm install
```

### Environment configuration

Create the environment files required by the applications, using the
repository's example files as the source of truth. Do not commit real
credentials or secrets.

### Run the application

Use the package scripts defined in the current `package.json` files.
Confirm the exact development commands and required database setup
before publishing this section.

## Project roadmap

  -----------------------------------------------------------------------
  Milestone               Scope                   Status
  ----------------------- ----------------------- -----------------------
  M0                      Workspace and           Complete
                          application foundation, 
                          shared configuration,   
                          CI                      

  M1                      PostgreSQL schema,      Complete
                          tenant isolation,       
                          database roles, audit   
                          foundation              

  M2                      Authentication,         Complete
                          sessions, organization  
                          membership,             
                          tenant-scoped access    

  M3                      Ticket workflows,       Complete
                          messages, assignment,   
                          status lifecycle,       
                          authorization, audit    
                          events                  

  M4                      Knowledge-base          Planned / not included
                          ingestion and           in completed scope
                          tenant-scoped retrieval 

  M5                      Grounded AI reply       Planned / not included
                          suggestions, evidence   in completed scope
                          checks, and human       
                          review workflow         
  -----------------------------------------------------------------------

The roadmap describes project direction, not a claim that future
milestones are already available.

## Current limitations

ResolveAI is actively being developed. The completed M0--M3 scope
establishes the platform, tenant-aware data access, authentication, and
core ticket workflows. Knowledge-base ingestion and grounded AI
assistance belong to later milestones and should be considered
unavailable until implemented and tested.

## What I learned

Building ResolveAI has involved working through engineering concerns
that are easy to overlook in a small demo application:

-   Designing a multi-tenant data model and enforcing isolation at the
    database layer.
-   Separating database migration privileges from runtime application
    privileges.
-   Integrating cookie-based authentication with CSRF protection.
-   Keeping authorization and business rules on the server.
-   Handling concurrent state changes in ticket workflows.
-   Organizing a multi-application TypeScript monorepo.
-   Using automated tests and CI to catch regressions.

## Documentation

-   [Product Requirements Document](docs/PRD.md)
-   [Architecture](docs/ARCHITECTURE.md)

## Author

**Harsh Sahu**

-   GitHub: `<your-github-profile-url>`{=html}
-   LinkedIn: `<your-linkedin-profile-url>`{=html}

------------------------------------------------------------------------

*This README is intended to describe the implemented project honestly.
Before publishing, verify the setup commands, directory tree, current CI
checks, test totals, and every feature statement against the
repository's current state.*
