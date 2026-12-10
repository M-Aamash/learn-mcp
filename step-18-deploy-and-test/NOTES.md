# Step 18 â€” Deploying and Testing: Notes

**Live `/mcp` URLs:** production `https://learn-mcp-step-18-production.aamashkhan118.workers.dev/mcp` · staging `https://learn-mcp-step-18-staging.aamashkhan118.workers.dev/mcp` · dev `https://learn-mcp-step-18.aamashkhan118.workers.dev/mcp`

## Status
- Implementation of environments, CI/CD, test plan and release checklist: in progress.
- Automated tests: full suite run in this session (result in the final report).
- Deployment: **dev and staging deployed and verified**; production remains gated behind manual approval (no custom domain yet).
- Deployed versions: production `8e553897-1150-4c22-9ea8-bc5774f26871`, staging `686ba5f2-14b5-4898-a53d-5cc2ab9a6ff0`, dev `a14cf693-7cbd-4b7a-af59-f24a2b77ad73`.
- Live staging check: OAuth OK, 29 tools, `list_orders` returned data; root/OAuth discovery 200, unauth `/mcp` 401 on both.
- Full suite: **20 files, 232/232 tests PASS**.

## Environments (all Free tier, $0)

| Environment | Worker | KV `CACHE` | Queues | Workflow | Neon branch |
| --- | --- | --- | --- | --- | --- |
| dev | `learn-mcp-step-18` | `d421d74d003c4a77bfe5a87c2c324342` | `order-imports-18`, `events-18` (+dlq) | `learn-mcp-step-18-sales-report` | `step-18` = `br-steep-shadow-bdzxu7bf` |
| staging | `learn-mcp-step-18-staging` | `242ab7e2c44343ba8a8b1f36538e953a` | `order-imports-18-staging`, `events-18-staging` (+dlq) | `learn-mcp-step-18-sales-report-staging` | `step-18-staging` = `br-rapid-dust-bdpjplr0` |
| production | `learn-mcp-step-18-production` | `6dc5b5efd2dd477ea9e46cd5ea4d9e57` | `order-imports-18-production`, `events-18-production` (+dlq) | `learn-mcp-step-18-sales-report-production` | `step-18-production` = `br-tiny-union-bdov6d38` |

Each environment has its own KV, queues, Workflow and Neon branch, so no tenant data or settings are shared. No D1 is used in this architecture (auth and business data are on Neon PostgreSQL).

## Scripts
- `npm run deploy` (dev), `npm run deploy:staging`, `npm run deploy:production`.

## Documentation
- `TEST-PLAN.md`: cross-client checklist for every tool and widget in claude.ai, Claude Desktop and ChatGPT.
- `RELEASE.md`: versioning, changelog, gradual rollout, rollback steps and what to watch after each release.
- `OBSERVABILITY.md`: where to look in logs, spans and metrics.
- CI: `.github/workflows/ci.yml` runs the Step 18 suite, deploys staging on main, gates production behind a manual approval environment, and runs the eval gate when `ANTHROPIC_API_KEY` is configured.

## Secrets (names only, per environment)
`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`, `CONFIRMATION_SECRET`.
They are stored with `wrangler secret put --env <env>` and never committed; `.dev.vars` is gitignored.

## Blockers / manual tasks
- **Custom domain: BLOCKED - DOMAIN NOT AVAILABLE.** No domain is owned/available in this workspace, so production stays on `workers.dev` (staging verified on its workers.dev URL).
- Production deploy: manual approval by design.
- **Eval gate: SKIPPED** - `ANTHROPIC_API_KEY` is unavailable and paid evaluation usage is not approved ($0 budget). The CI eval step is conditional and does not run.
- Claude/ChatGPT cross-client pass and screenshots.



