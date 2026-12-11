# Step 17 â€” Testing, Evals and Observability: Notes

**Live `/mcp` URL:** not deployed yet (deployment requires approval).

## Status
- **Local implementation:** complete for the evals set, structured logging/tracing, observability documentation and CI.
- **Build/typecheck:** PASS (`npm run build`).
- **Automated tests:** PASS - full suite **20 files, 232/232 tests, 0 failed, 0 skipped** (includes the 6 new Step 17 tests).
- **Automated eval run:** NOT RUN. `npm run evals` calls the Claude API and costs money, and this workspace has a strict $0 budget (and no `ANTHROPIC_API_KEY`). The script refuses to run without the key.
- **Manual client pass:** NOT DONE (needs Claude/ChatGPT interaction).
- **Deployment:** NOT done.
- **Commit/tag/submission:** NOT done.

## Resources (Step 17 only, Free tier)
- Neon project `morning-poetry-77865408`, branch `step-17` = `br-weathered-sea-bd4x1vod` (parent `br-snowy-flower-bdzygi0i` = Step 16), endpoint `ep-autumn-wave-bda6q13c.c-8.us-east-2.aws.neon.tech`.
- KV `learn-mcp-step-17-cache` (`07a165c490d742f68317649869453c7c`).
- Queues `order-imports-17`, `order-imports-17-dlq`, `events-17`, `events-17-dlq`.
- Workflow `learn-mcp-step-17-sales-report`, Durable Object `USER_STATE`, Worker `learn-mcp-step-17`.
- No D1. No new migration (no schema change in Step 17).

## What was built
- `evals/prompts.json`: 30 realistic sales-manager/staff prompts, each with the expected tool, key arguments and widget.
- `evals/README.md`: how to run them and how to record the manual pass.
- `scripts/run-evals.mjs` (`npm run evals`): sends each prompt to the Claude API with the staging MCP server attached through the MCP connector, compares the chosen tool and writes `results-<timestamp>.json`/`.md`. Requires `ANTHROPIC_API_KEY`, `EVAL_MCP_URL`, `EVAL_MCP_TOKEN`.
- `src/observability.ts`: `logToolCall` (one JSON line per MCP call at the auth boundary), `classifyToolResult`, `withSpan`.
- Custom spans: `db.tenant` around every tenant transaction, `queue.events` / `queue.order-imports` around queue processing.
- `OBSERVABILITY.md`: where to look for logs, spans, metrics, and the privacy rules.
- `.github/workflows/ci.yml`: runs install, build and the full suite (including the cross-tenant suite) on every push; needs the listed repository secrets.
- Tests: `test/evals.test.ts` (30 prompts, unique IDs, valid widgets, required tool coverage) and `test/observability.test.ts` (JSON log shape, no arguments/secrets, outcome classification, span helper).

## Security decisions
- Log lines carry identifiers only (user ID, company ID, request ID), never arguments, tokens or personal data.
- Span names are fixed strings.
- Logging and spans never fail the request (wrapped in try/catch).

## Known limitations
- Eval automated run and manual client pass are pending (cost / client interaction).
- CI needs repository secrets to be configured by the owner.
- Deployment pending approval.

## Deployment preflight
- `wrangler deploy --dry-run` passes with Step 17 bindings (`USER_STATE`, `SALES_REPORT_WORKFLOW`, `CACHE` Step 17, `ORDER_IMPORTS` Step 17, `EVENTS_QUEUE` Step 17, `AI`).
- Secrets needed at deploy: `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `CONNECTOR_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_CONNECTOR_DATABASE_URL`, `MIGRATE_SECRET`, `CONFIRMATION_SECRET`.

