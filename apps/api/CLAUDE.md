# apps/api: instructions for Claude Code

This app follows the root `CLAUDE.md` and `docs/ARCHITECTURE.md`. The generated NestJS guidance in `AGENTS.md` and `.claude/skills/` is general advice. Where it disagrees with ARCHITECTURE.md, ARCHITECTURE.md wins. In particular, don't act on these generated recommendations:

- **No NestJS Observe** (`@nestjs/observe`, `npx @nestjs/observe link`, the Observe MCP server). Use structured JSON logs and OpenTelemetry console export (§12.1, ADR-13).
- **No Redis, `@nestjs/bullmq` or `@nestjs/outbox`.** Background work goes through the application-owned PostgreSQL outbox, consumed by `apps/worker` (§8, ADR-06, ADR-15).
- **No `@nestjs/authentication` for sign-in, password hashing or self-issued tokens.** Identity is Supabase Auth, called only by the API, with API-set `HttpOnly` cookies and app-owned CSRF (§6.3, ADR-20). Memberships and roles live in ResolveAI's own tables.
- **No `@nestjs/ai`, `@nestjs/storage`, TypeORM or class-validator.** Use the Vercel AI SDK behind app-owned interfaces (§9, ADR-09, ADR-12), the storage port (§7.6, ADR-21), Drizzle (ADR-05) and Zod (ADR-10).
- **Tenant data only through the tenant transaction helper** (transaction-local `set_config('app.current_org_id', …, true)`, §7.3). Never through a bare `db.transaction`.

The skills remain useful for NestJS 12 mechanics: modules, controllers, ESM, Vitest and Supertest, and Zod with `@Body({ schema })`. This NestJS version may be newer than your training data; its docs are indexed at https://docs.nestjs.com/llms.txt.
