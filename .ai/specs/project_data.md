# Open Mercato — Project Specification

## TLDR

Open Mercato is an open-source, AI-supportive platform for building enterprise-grade CRMs, ERPs, and commerce backends. It is a modular, multi-tenant monorepo that lets teams compose their own business applications from a rich set of pre-built modules while retaining full extensibility.

---

## Overview

Open Mercato provides a production-ready foundation so teams can "start with 80% done" — using battle-tested modules for CRM, sales, catalog, workflows, and more, then building the remaining 20% that differentiates their product.

**Core use cases:**
- CRM — customers, companies, deals, activities, pipelines
- ERP — orders, production, service delivery, resource planning
- Commerce — CPQ flows, B2B ordering portals, full commerce backends
- Self-service portals — customer/partner portals with configurable forms and permissions
- Workflow automation — custom data lifecycles and document workflows per tenant
- Headless/API platform — rich, well-typed APIs for mobile and web apps

---

## Architecture

### Monorepo Structure

```
apps/
  mercato/          # Main Next.js 19 App Router application
  docs/             # Docusaurus documentation site
packages/
  core/             # All core business modules
  shared/           # Cross-cutting utilities, types, DSL helpers, i18n, data engine
  ui/               # UI components, forms, data tables, backend pages
  cli/              # CLI tooling and generator commands
  cache/            # Caching abstraction (memory / SQLite / Redis)
  queue/            # Background job workers (BullMQ)
  events/           # Event bus + DOM Event Bridge (SSE)
  search/           # Fulltext / vector / token search (Meilisearch)
  ai-assistant/     # AI assistant + MCP server tools
  content/          # Static content pages
  onboarding/       # Setup wizard and tenant provisioning
  enterprise/       # Commercial enterprise-only modules (opt-in)
  webhooks/         # Outbound/inbound webhooks (Standard Webhooks)
  scheduler/        # Cron-based task scheduler
  checkout/         # Checkout flow
  gateway-stripe/   # Stripe payment gateway provider
  sync-akeneo/      # Akeneo data sync provider
```

### Module System

Every feature lives in a module under `src/modules/<module>/`. Modules are auto-discovered by file path convention — no manual wiring required.

**Auto-discovery paths:**

| File path | Resolved as |
|-----------|-------------|
| `frontend/<path>.tsx` | Frontend page at `/<path>` |
| `backend/<path>.tsx` | Backend admin page at `/backend/<path>` |
| `api/<method>/<path>.ts` | API route at `/api/<path>` |
| `subscribers/*.ts` | Event subscriber |
| `workers/*.ts` | Background worker |

**Optional module files:**

| File | Export | Purpose |
|------|--------|---------|
| `index.ts` | `metadata` | Module metadata |
| `di.ts` | `register(container)` | Awilix DI registrar |
| `acl.ts` | `features` | Feature-based RBAC declarations |
| `setup.ts` | `setup` | Tenant init, role features, seed defaults |
| `data/entities.ts` | — | MikroORM entities |
| `data/validators.ts` | — | Zod validation schemas |
| `data/extensions.ts` | `extensions` | Entity extensions / cross-module links |
| `events.ts` | `eventsConfig` | Typed event declarations |
| `notifications.ts` | `notificationTypes` | Notification type definitions |
| `search.ts` | `searchConfig` | Search indexing configuration |
| `translations.ts` | `translatableFields` | Translatable field declarations |
| `ce.ts` | `entities` | Custom entities / custom field sets |
| `api/interceptors.ts` | `interceptors` | API route interception hooks |
| `data/enrichers.ts` | `enrichers` | Response enrichers for data federation |
| `widgets/injection/` | — | Injected UI widgets |
| `widgets/injection-table.ts` | — | Widget-to-slot mappings |
| `widgets/components.ts` | `componentOverrides` | Component replacement/wrapper overrides |

### Multi-Tenancy

Every entity carries `tenant_id` + `organization_id`. All API handlers filter by organization. The `directory` module defines tenants and organizations with multi-hierarchical organization trees.

### Dependency Injection

Awilix container constructed per request. Modules register services via `di.ts`. Never instantiate services with `new` — always resolve from the container.

### Data Layer

- MikroORM 6 with PostgreSQL
- Per-module entities and migrations — no global schema
- Migrations generated with `yarn db:generate`, applied with `yarn db:migrate`
- Never hand-write migrations
- Use `findWithDecryption` / `findOneWithDecryption` for encrypted fields
- All inputs validated with Zod; types derived via `z.infer<typeof schema>`

### Write Operations

All writes go through the Command pattern (`commands/` directory). This enables undo/redo and consistent audit trails.

### Event System

- Typed events declared with `createModuleEvents()` in `events.ts`
- Event IDs follow `module.entity.action` convention (e.g., `customers.person.created`)
- `clientBroadcast: true` bridges events to browser via SSE (DOM Event Bridge)
- `portalBroadcast: true` bridges events to customer portal via SSE
- Persistent subscribers for reliable processing; ephemeral for fire-and-forget

### RBAC

- Feature-based: `<module>.<action>` (e.g., `customers.view`, `customers.create`)
- Declarative guards in page metadata: `requireAuth`, `requireRoles`, `requireFeatures`
- Portal pages use `requireCustomerAuth` and `requireCustomerFeatures`
- `setup.ts` must declare `defaultRoleFeatures` for every feature in `acl.ts`

---

## Enabled Modules

### Core Platform
- `auth` — users, roles, sessions, JWT, RBAC
- `directory` — tenants, organizations, multi-hierarchy
- `configs` — system configuration
- `audit_logs` — immutable audit trail
- `query_index` — JSONB-based hybrid indexing for fast queries
- `attachments` — file uploads and storage
- `dictionaries` — key-value lookup tables
- `feature_toggles` — runtime feature flags
- `business_rules` — declarative rule engine
- `translations` — entity field translations
- `notifications` — in-app notification system
- `progress` — long-running operation progress tracking
- `events` — event bus and SSE bridge
- `scheduler` — cron-based task scheduling

### CRM
- `customers` — people, companies, deals, activities (reference CRUD module)
- `perspectives` — saved views and filters
- `messages` — messaging and inbox
- `inbox_ops` — inbox operations

### Commerce & Sales
- `catalog` — products, categories, variants, pricing, offers, channels
- `sales` — orders, quotes, invoices, shipments, payments
- `currencies` — multi-currency, exchange rates
- `payment_gateways` — payment gateway abstraction
- `gateway_stripe` — Stripe provider
- `shipping_carriers` — shipping carrier abstraction
- `checkout` — checkout flow
- `customer_accounts` — customer identity, portal auth, CRM auto-linking

### Planning & Resources
- `planner` — planning and scheduling
- `resources` — resource management
- `staff` — staff management

### Integrations & Automation
- `workflows` — step-based workflow automation, visual editor, saga pattern
- `integrations` — integration marketplace (registry, bundles, credentials, health)
- `data_sync` — data sync hub (adapters, run lifecycle, mapping APIs)
- `webhooks` — outbound/inbound webhooks (Standard Webhooks signing)
- `sync_akeneo` — Akeneo PIM sync provider

### Developer & Admin
- `api_keys` — API key management
- `api_docs` — OpenAPI documentation
- `entities` — custom entities and dynamic forms
- `dashboards` — configurable dashboards
- `search` — fulltext/vector/token search (Meilisearch)
- `ai_assistant` — AI chat + MCP tools (schema discovery, API execution)
- `onboarding` — setup wizard, tenant provisioning
- `content` — static content pages

### Customer Portal
- `portal` — customer portal shell, navigation, auth
- `customer_accounts` — customer RBAC, sessions, magic links

### Enterprise (opt-in)
- `record_locks` — optimistic/pessimistic record locking
- `system_status_overlays` — system status banners
- `sso` — SAML/OIDC single sign-on
- `security` — advanced security controls

---

## Tech Stack

| Layer | Technology | Version |
|-------|-----------|---------|
| Framework | Next.js App Router | 16.x |
| Language | TypeScript | 5.x |
| Runtime | Node.js | 24.x |
| ORM | MikroORM + PostgreSQL | 6.x |
| DI | Awilix | 12.x |
| Validation | Zod | 4.x |
| UI primitives | React | 19.x |
| Styling | Tailwind CSS + Radix UI | — |
| Icons | Lucide React | — |
| Search | Meilisearch | — |
| Queue | BullMQ + Redis | — |
| Cache | SQLite (dev) / Redis (prod) | — |
| Auth | JWT + bcryptjs | — |
| AI | Vercel AI SDK + MCP | — |
| Unit tests | Jest | 30.x |
| Integration tests | Playwright | 1.50.x |
| Build | Turborepo + esbuild | — |
| Package manager | Yarn | 4.x |

---

## Data Encryption

Tenant-scoped, field-level AES-GCM encryption for PII and sensitive data. Encryption maps managed in admin UI. MikroORM hooks encrypt on write, decrypt on read. Deterministic hashes (e.g., `email_hash`) maintained for lookups. Vault/KMS or derived-key fallback for per-tenant DEKs.

---

## AI Assistant

Built-in AI assistant using MCP (Model Context Protocol):

| MCP Tool | Purpose |
|----------|---------|
| `discover_schema` | Search entity schemas by name or keyword |
| `find_api` | Find API endpoints by natural language |
| `call_api` | Execute API calls with tenant context |
| `context_whoami` | Get current auth context |

Hybrid search (fulltext + vector) via Meilisearch for schema and endpoint discovery.

---

## API Design

- All CRUD routes use `makeCrudRoute` with `indexer: { entityType }` for query index coverage
- Every API route exports `openApi` for documentation generation
- Inputs validated with Zod; validators in `data/validators.ts`
- Interceptors in `api/interceptors.ts` for before/after hooks, body/query rewrite
- Response enrichers in `data/enrichers.ts` for cross-module data federation
- Rate limiting via `express-rate-limit`

---

## Frontend Architecture

### Backend Admin (`/backend/*`)
- Server components with `apiCall` from `@open-mercato/ui/backend/utils/apiCall`
- `CrudForm` for create/update forms
- `DataTable` for list views
- `LoadingMessage` / `ErrorMessage` for states
- All writes wrapped in `useGuardedMutation(...).runMutation(...)`

### Frontend / Customer Portal (`/*`)
- Auto-discovered from `frontend/<path>.tsx`
- Portal pages use `PortalShell`, `useCustomerAuth`, `useTenantContext`
- Portal event bridge via `usePortalEventBridge`

### Widget Injection
- Headless widgets in `widgets/injection/`
- Mapped to slots in `widgets/injection-table.ts`
- Available surfaces: `menu:sidebar:main`, `menu:sidebar:settings`, `menu:topbar:actions`, `menu:topbar:profile-dropdown`, `data-table:*`, `crud-form:*`, `section:*`

---

## Development Workflow

### Adding a New Module

1. Create `apps/mercato/src/modules/<module>/` (for app-specific) or `packages/core/src/modules/<module>/` (for platform)
2. Register in `apps/mercato/src/modules.ts`
3. Run `yarn generate`
4. Run `yarn db:generate` if entities added
5. Run `yarn db:migrate`

### Spec-First Development

Non-trivial changes start with a spec in `.ai/specs/` (OSS) or `.ai/specs/enterprise/` (enterprise). Filename: `{YYYY-MM-DD}-{kebab-title}.md`.

### Testing

- Unit tests: Jest, co-located with source
- Integration tests: Playwright in `.ai/qa/tests/`, scenarios in `.ai/qa/scenarios/`
- Integration tests must be self-contained: create fixtures in setup, clean up in teardown

---

## Backward Compatibility

13 contract surface categories are governed by `BACKWARD_COMPATIBILITY.md`. Key frozen surfaces:
- Auto-discovery file conventions
- Event IDs
- Widget injection spot IDs
- ACL feature IDs
- Notification type IDs

Deprecation protocol: add `@deprecated` JSDoc + bridge re-export for ≥1 minor version before removal.

---

## Deployment

### Environment Variables (minimum)
- `DATABASE_URL` — PostgreSQL connection string
- `JWT_SECRET` — JWT signing secret
- `REDIS_URL` / `EVENTS_REDIS_URL` — Redis connection

### Docker
- Dev (hot reload): `docker-compose.fullapp.dev.yml`
- Production: `docker-compose.fullapp.yml`
- Ephemeral/preview: `docker-compose.preview.yaml`

### Standalone App
```bash
npx create-mercato-app my-app
```
Custom modules in `src/modules/`, registered in `src/modules.ts` with `from: '@app'`.

---

## Changelog

| Date | Author | Summary |
|------|--------|---------|
| 2026-04-10 | — | Initial project specification created |
