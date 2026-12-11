# Release checklist (Step 18)

## Before a release
1. CI is green on the commit: install, build/typecheck, full test suite, cross-tenant suite.
2. Deploy to **staging** first and run `TEST-PLAN.md` (at least the smoke rows).
3. If the eval gate is configured (`ANTHROPIC_API_KEY` CI secret), the staging eval pass rate is not below the recorded baseline.
4. `wrangler deploy --dry-run --env production` shows the expected bindings and no D1/foreign resource.
5. The changelog entry is written (see below).

## Versioning and changelog
- Each production release gets a date-based version in `CHANGELOG.md`: `## 2026-12-10` with Added / Changed / Fixed.
- The Worker version ID from `wrangler deployments list --env production` is recorded next to it.

## Gradual rollout
- Deploy to staging, observe for 15 minutes (logs, error rate, task success).
- Deploy production with `wrangler deploy --env production`.
- If Cloudflare supports gradual deployments for the account, shift traffic in stages; otherwise watch the first 15 minutes closely.

## Rollback (practice on staging first)
1. `npx wrangler deployments list --env staging` → note the previous version.
2. `npx wrangler rollback --env staging` (or the version ID).
3. Re-run the smoke rows of `TEST-PLAN.md`.
4. Record the result here.

Practice rollback date/result: ______________

## What to watch after each release
- Workers Logs: filter `event=tool_call`, look for `result=error` spikes.
- Queue metrics: backlog and retries on the import/event queues; dead-letter messages.
- Workflow instances: stuck in `waiting`.
- Workers metrics: request errors and CPU time.
- OAuth failures: 401/403 spikes on `/mcp`.

## After the release
- Update `NOTES.md` with the live URL and version.
- Screenshot the passing client tests (`claude.png`, `chatgpt.png`).
- Tag `step-18-done` only when every checklist item has evidence.
