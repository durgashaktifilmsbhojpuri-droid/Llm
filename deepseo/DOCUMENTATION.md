# OpenSEO — Full Documentation (DeepSEO)

This folder (`deepseo/`) contains a complete copy of the open-source project
[every-app/open-seo](https://github.com/every-app/open-seo), taken from `main`
at commit `326d056` (2026-12-24). All files are kept the same as the original.
This document explains the whole project in one place.

> Note: OpenSEO is the original project name. The folder name `deepseo` is only
> a local name for this copy. Licenses, code and credits stay with the original
> project (MIT license, see `LICENSE`).

---

## 1. What is OpenSEO?

OpenSEO is an open-source SEO tool. It is a pay-as-you-go alternative to paid
tools like Semrush and Ahrefs. You host it yourself, add your own DataForSEO
API key, and pay only for the data you use. It also works with AI agents
(Claude Code, OpenClaw, Hermes, Codex, ChatGPT, Cursor) through an MCP server
and ready-made Agent Skills.

Original hosted site: [openseo.so](https://openseo.so/)

### Main features

- **Keyword research** — find keywords, suggestions, search volume, difficulty.
- **Rank tracking** — track Google organic and Google Maps rankings over time.
- **Competitor insights** — compare domains and find content gaps.
- **Backlinks** — backlink overview, profile and link prospects.
- **Site audits** — crawl a site, find SEO issues, run Lighthouse checks,
  schedule weekly or monthly audits.
- **AI visibility** — track brand mentions, citations and competitors in AI
  answers (ChatGPT, Gemini, Google AI Overviews and AI Mode).
- **Local SEO** — local rankings and maps (needs a Google Maps key).
- **Google integration** — Search Console (GSC) and Analytics (GA4) data.
- **Reports and sharing** — build reports, share them by link, export share
  images, and embed widgets.
- **MCP server + Agent Skills** — AI agents use your SEO data directly.
- **Accounts and teams** — email/password accounts, invitation links,
  API keys, billing (hosted mode).

---

## 2. Tech stack

| Layer | Tools |
| --- | --- |
| Language | TypeScript (`^7.0.2` is listed in devDependencies) |
| UI | React 19, TanStack Router / Start / Query / Form / Table, Tailwind CSS 4, shadcn-style components on Base UI, Phosphor icons, Leaflet maps |
| Server | TanStack Start server functions, Cloudflare Workers runtime (`wrangler`), Vite 8 |
| Database | Drizzle ORM with SQLite (Cloudflare D1) as the default, and optional Postgres (`postgres`, `pg`) |
| Auth | Better Auth (email/password), Cloudflare Access JWT, Every App Gateway, `local_noauth` for trusted local use |
| AI / MCP | `@modelcontextprotocol/sdk`, MCP server, OpenRouter (`ai` SDK) |
| SEO data | DataForSEO (primary), treg (reseller), optional Moz and Cloro keys, Google Search Console / GA4, Context API for rendering |
| Web / docs site | `web/` is a separate Vite + Fumadocs project (marketing site, blog, docs) |
| Tests | Vitest (unit), Playwright (E2E and performance) |
| Lint / format | oxlint, oxfmt, knip, tsc `--noEmit` |
| Package manager | pnpm 10.30.1 (Corepack) |
| Deployment | EveryApp (recommended), Docker Compose (standalone image on `celld`), plain Cloudflare Workers (Alchemy / Wrangler) |

---

## 3. Repository structure

```
deepseo/
├── src/                     main app (Cloudflare Worker + React app)
│   ├── routes/              file-based routes (TanStack Router)
│   ├── client/              React UI: features, components, hooks, layout, widgets
│   ├── server/              backend services: features, auth, billing, mcp, workflows
│   ├── serverFunctions/     TanStack server functions (API boundary)
│   ├── db/                  Drizzle schemas (SQLite/D1 + pg), migrations helpers
│   ├── shared/              code shared by client and server (types, rules, limits)
│   ├── lib/, middleware/    helpers and request middleware (ensure-user)
│   ├── report-widgets/      embeddable report widgets
│   ├── audit-worker.ts      separate Worker that runs site audits
│   ├── standalone-server.ts entry for standalone Docker mode
│   └── worker-configuration.d.ts  generated Cloudflare binding types
├── drizzle/                 migration configs and SQL migrations (sqlite + pg)
├── deploy/
│   ├── standalone/          Docker Compose setup (runtime, storage, crawl-gateway, web)
│   ├── docker/              older single-container image files
│   ├── alchemy/             Cloudflare deploy scripts (selfhost / preview)
│   └── stripe-app/          Stripe app integration
├── plugins/
│   ├── openseo/             agent plugin (Claude Code, Codex, Cursor) + 12 skills
│   └── openclaw/            OpenClaw plugin
├── web/                     marketing site and docs (Fumadocs) — separate pnpm project
├── tests/                   Playwright E2E, performance and MCP isolation tests
│   └── badseo/              small test site used as an audit target (separate project)
├── scripts/                 migration, seeding, release, backup and CI scripts
├── docs/                    user docs + maintainer docs + release notes
├── patches/, .agents/, .claude/, .github/, .oss-scanner/
├── everyapp.config.ts       Every App resources, settings and secrets
├── cloudflare.config.ts     builds the Workers from everyapp config
├── wrangler*.json*          Cloudflare Worker configs (app, audit, standalone)
├── compose.yaml             older single-container Docker Compose file
├── .env.example             all environment variables and comments
├── package.json             scripts and dependencies
└── pnpm-lock.yaml           lockfile
```

### Key server folders (`src/server`)

`account-deletion`, `auth`, `billing`, `email`, `everyapp`, `features`
(activation, agent, ai-search, ai-visibility, analytics, audit, backlinks,
dashboard, domain, embeds, ga4, google, gsc, indexnow, keywords, local-seo,
notifications, plausible, posthog, project-context, projects, rank-tracking,
reports, umami, websites, weekly-report, wrapped), `lib`, `mcp`, `referrals`,
`standalone`, `stripe-projects`, `trustpilot`, `workflows`.

### Key routes (`src/routes`)

- `_app/` — main app pages: projects, agent, AI, billing, settings, support,
  dashboard, wrapped.
- `_auth*`, `_authenticated*` — sign-in, sign-up, onboarding, subscribe.
- `r/$reportId.ts`, `s/`, `e/`, `report-map/` — public report, share and embed routes.
- `api/` — health, CSP report, privacy region, sign-up status.
- `[.well-known]/` — HTTP message signatures directory, OpenAI apps challenge.
- `accept-invitation.$id.tsx`, `forgot-password.tsx`, `reset-password.tsx`,
  `verify-email.tsx`, `stripe-projects.login.tsx`.

### UI feature modules (`src/client/features`)

`agent`, `ai-mcp`, `ai-search`, `ai-visibility`, `analytics`, `audit`,
`backlinks`, `billing`, `crawler-access`, `dashboard`, `domain`, `embeds`,
`every-app`, `gsc`, `help`, `integrations`, `keywords`, `lighthouse`,
`local-seo`, `notifications`, `onboarding`, `optic`, `projects`,
`rank-tracking`, `reports`, `saved-keywords`, `search-performance`,
`search-tabs`, `settings`, `team`, `wrapped`.

---

## 4. Running it locally

### Requirements

- Node.js 20+ (Corepack enabled; it comes with Node 22/24)
- pnpm 10.30.1 (from `packageManager` in `package.json`)
- A DataForSEO API key (base64 of `login:password`) or a treg API token

### Steps

```sh
corepack enable
pnpm install --frozen-lockfile

# once per fresh local DB
pnpm run db:migrate:local

cp .env.example .env.local
# In .env.local:
#   DATAFORSEO_API_KEY=<base64 of login:password>
#   AUTH_MODE=local_noauth

pnpm run dev            # or pnpm dev:agents (portless + log file .logs/dev-server.log)
```

Make the base64 key:

```sh
printf '%s' 'YOUR_LOGIN:YOUR_PASSWORD' | base64
```

Other local projects:

```sh
pnpm --dir web install --frozen-lockfile && pnpm --dir web run dev
pnpm --dir tests/badseo install --frozen-lockfile && pnpm --dir tests/badseo run dev
```

More details: `docs/LOCAL_DEVELOPMENT.md`, `docs/LOCAL_POSTGRES.md`,
`docs/GOOGLE_MAPS_SETUP.md`.

### Auth modes

| Mode | What it does |
| --- | --- |
| `cloudflare_access` | Validates Cloudflare Access JWT (`TEAM_DOMAIN` + `POLICY_AUD`). |
| `local_noauth` | No sign-in, single admin user. Only for trusted/private networks. |
| `hosted` | Better Auth email/password accounts. Needs `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`. |
| `password` | Email/password accounts (used by the new Docker setup). |
| `everyapp` | Identity comes from the Every App Gateway. |

---

## 5. Environment variables

Main variables (full list and comments in `.env.example` and
`deploy/standalone/.env.example`):

| Variable | Needed? | Purpose |
| --- | --- | --- |
| `DATAFORSEO_API_KEY` | Yes (or treg) | Base64 `login:password` for all SEO data. |
| `TREG_API_TOKEN` | Optional | Buy DataForSEO calls per call through treg instead of your own key. |
| `OPENROUTER_API_KEY` | Optional | Website research and AI prompt suggestions. |
| `OPENROUTER_BASE_URL`, `OPENROUTER_MODEL` | Optional | Use another OpenAI-compatible server or model. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional | Your own Google OAuth app for Search Console and Analytics. |
| `CONTEXT_API_KEY` | Optional | JavaScript rendering for site audits and web research tools. |
| `GOOGLE_MAPS_API_KEY` | Optional | Maps for Local SEO. |
| `MOZ_API_TOKEN` | Optional | Moz Data API for backlinks. |
| `CLORO_API_KEY` | Optional | Cloro data for organic SERPs and AI visibility. |
| `SERP_PROVIDER`, `AI_VISIBILITY_PROVIDER` | Optional | Choose provider (DataForSEO / Cloro). |
| `CRAWLER_ACCESS_SECRET` | Optional | 32+ random chars; encrypts saved Shopify crawler signatures. |
| `STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY` | Docker | Storage credentials (RustFS). Use a unique secret. |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Accounts | Session secret and public URL. |
| `AUTH_MODE`, `TEAM_DOMAIN`, `POLICY_AUD` | Per mode | See auth modes above. |

---

## 6. NPM scripts (main ones)

| Script | What it does |
| --- | --- |
| `dev`, `dev:agents` | Start Vite dev server (agents version uses portless and a log file). |
| `build` | Build report widgets, Vite build and `tsc --noEmit`. |
| `build:standalone` | Standalone build for Docker (`celld`). |
| `lint`, `format:check`, `format:write`, `check` | oxlint and oxfmt checks/fixes. |
| `types:check` | `tsc --noEmit`. |
| `test` | Vitest unit tests. `test:ci` uses dot reporter. |
| `test:e2e`, `test:e2e:performance`, `test:e2e:mcp-isolation`, `test:e2e:free-tools` | Playwright suites. |
| `db:generate`, `db:migrate:local`, `db:migrate:prod`, `db:migrate:pg` | Drizzle migrations (D1 local/remote, Postgres). |
| `db:check`, `db:check:pg-migrations` | Schema and migration checks. |
| `sync-plugin-skills` | Copy shipped skills into the plugin package. |
| `chatgpt:zip` | Build the ChatGPT plugin zip. |
| `release:notes`, `release:publish` | Release tooling. |
| `deploy`, `deploy:selfhost`, `deploy:preview`, `deploy:prod`, `deploy:web` | Deployment scripts (Wrangler / Alchemy / GitHub Actions). |
| `standalone:admin` | Run the standalone admin command inside Docker. |
| `ci:check` | Full CI check script (`scripts/ci-check.sh`). |

---

## 7. Database

- Default: SQLite on Cloudflare D1. Schemas live in `src/db/*.schema.ts`, migrations
  in `drizzle/sqlite/`.
- Optional: Postgres. Dialect schemas in `src/db/pg/`, config in
  `drizzle/pg.config.ts`, migrations run with `tsx scripts/migrate-pg.ts`.
- Migrations must work on both SQLite and Postgres. `scripts/check-db-schema.ts`
  and `scripts/check-pg-migrations.ts` guard this.
- Better Auth schema is generated with `pnpm auth:generate`.

---

## 8. Self-hosting and deployment

### EveryApp (recommended)

Runs in your own Cloudflare account, about $5/month. Resources and secrets are
declared in `everyapp.config.ts`.

```sh
npm install -g everyapp
everyapp setup --domain apps.yourcompany.com
everyapp install https://github.com/every-app/open-seo
```

### Docker (standalone, prebuilt image)

Uses the new multi-service Compose file `deploy/standalone/compose.yaml` and
the image `ghcr.io/every-app/open-seo-standalone`. Services: `init` (secrets
and migrations at each start), `runtime` (app on `celld`), `storage` (RustFS),
`crawl-gateway`, `web` (Nginx on `127.0.0.1:3001`).

```sh
export COMPOSE_FILE=deploy/standalone/compose.yaml
cp deploy/standalone/.env.example deploy/standalone/.env
# set STORAGE_SECRET_KEY and DATAFORSEO_API_KEY
docker compose pull
docker compose up -d
docker compose logs -f init
```

The first visitor creates the admin account. Teammates join with invitation
links. Accounts, backups (`scripts/celld/backup.mjs`), scheduled audits, moving
from the old single-container image (`compose.yaml`) and troubleshooting are in
`docs/SELF_HOSTING_DOCKER.md`. It works with Coolify, Portainer and Dokploy.

### Cloudflare (without EveryApp)

Deployed with Alchemy (`pnpm deploy:selfhost`) using `.env.selfhost`. See
`docs/SELF_HOSTING_CLOUDFLARE.md` and its Operations file. Optional Cloudflare
Access can sit in front of the Worker.

### Costs

You pay DataForSEO (and OpenRouter or rendering providers if used) directly.
New DataForSEO accounts get $1 test credit, minimum top-up is $50. treg is an
option with no minimum top-up.

---

## 9. MCP server and agent skills

- The MCP endpoint is `/mcp`. Clients sign in with an OpenSEO account (OAuth)
  or use an API key from Settings.
- Tools are in `src/server/mcp/tools/` (keyword research, domain overview,
  backlinks, SERP results, rank tracking, audits, AI visibility, Google
  connections, analytics, projects, reports and more). Tool catalog:
  `src/server/mcp/catalog.ts`.
- `plugins/openseo/` is the agent plugin for Claude Code, Codex, Cursor and
  Grok Bot. It has 12 skills in `plugins/openseo/skills/`:
  `ai-prompt-research`, `ai-visibility-audit`, `competitive-landscape`,
  `competitor-analysis`, `keyword-clustering`, `keyword-research`,
  `link-prospecting`, `local-seo`, `seo-audit`, `seo-coach`,
  `seo-project-setup`, `seo-report`.
- `plugins/openclaw/` is the OpenClaw plugin.
- Setup guides: `openseo.so/docs/mcp`, `openseo.so/docs/skills/setup`,
  `openseo.so/docs/chatgpt`, `openseo.so/docs/codex-plugin`.
- Plugin versions live in `.codex-plugin/plugin.json`, `.claude-plugin/plugin.json`
  and `.cursor-plugin/plugin.json` and must stay equal. Run
  `pnpm sync-plugin-skills` after changing a shipped skill.

---

## 10. Tests and quality checks

- Unit tests: Vitest, next to source files (`*.test.ts`). Run `pnpm test`.
- E2E and performance tests: Playwright configs in `tests/`. The
  `tests/badseo` site is an audit fixture and has its own harness.
- Lint/format: `pnpm check` (format check + oxlint). `knip` finds unused files
  and exports.
- Migration tests: `src/db/sqliteMigrations.test.ts`,
  `scripts/pg-migration-statements.test.ts`, `scripts/serp-location-match.test.ts`.
- Agent guidance and coding rules: `AGENTS.md` and `docs/maintainers/`.

---

## 11. Documentation map

| Path | Content |
| --- | --- |
| `README.md` | Project overview and quick links. |
| `docs/LOCAL_DEVELOPMENT.md` | Local setup, website, BadSEO, DB commands, auth modes. |
| `docs/LOCAL_POSTGRES.md` | Running on Postgres locally. |
| `docs/DATAFORSEO_API_KEY.md` | Get a DataForSEO key, or use treg. |
| `docs/GOOGLE_MAPS_SETUP.md` | Google Maps key for Local SEO. |
| `docs/SELF_HOSTING_DOCKER.md` | Docker setup, accounts, backups, migration, troubleshooting. |
| `docs/SELF_HOSTING_DOCKER_LEGACY.md` | Older single-container Docker image. |
| `docs/SELF_HOSTING_CLOUDFLARE.md` | Cloudflare self-hosting, Access, operations. |
| `docs/SELF_HOSTING_GOOGLE_SEARCH_CONSOLE.md` | Connect Search Console with your own OAuth app. |
| `docs/SELF_HOSTING_GOOGLE_ANALYTICS.md` | Connect Analytics. |
| `docs/maintainers/` | Engineering notes, specs, runbooks, review rules. |
| `docs/release-notes/` | Release notes for every version (up to v0.1.38). |
| `web/content/docs/` | Public docs for the documentation website. |
| `AGENTS.md` | Rules for AI coding agents working on the repo. |
| `SECURITY.md`, `LICENSE` | Security policy (MIT license), contribution guide in `.github/CONTRIBUTING.md`. |

---

## 12. Copy details

- Source: `https://github.com/every-app/open-seo`
- Branch: `main`
- Commit: `326d05619022b6d31d6cf99f086730af4c6767bc` (2026-12-24)
- App version in `package.json`: `0.1.38`
- License: MIT
- Copy method: files copied as-is from the working tree. The `.git` folder of
  the original repo is not included, so this folder is a normal part of this
  repository. No source file was changed.
- Added file: only this `DOCUMENTATION.md` was added inside `deepseo/`.
