# OBSERVABILITY.md

Where to look when the Step 17 server misbehaves.

## Structured logs

Every authenticated MCP call writes one JSON line from `src/observability.ts`
(`logToolCall`), emitted at the auth boundary in `src/index.ts`:

```json
{"event":"tool_call","tool":"list_orders","userId":"...","orgId":"...","requestId":"...","durationMs":42,"result":"ok","httpStatus":200,"ts":"..."}
```

- **Never logged:** tool arguments, tokens, passwords, connection strings, customer names or emails.
- `result` is `ok`, `error` (transport/JSON-RPC error), or the same tool outcome helpers used elsewhere.
- Search by `tool`, `orgId`, `requestId` or `result` in Workers Logs.

## Spans

Custom spans wrap the units that cross services (`withSpan`):

- `db.tenant` around each tenant database transaction (`src/tenant-db.ts`).
- `queue.events` and `queue.order-imports` around queue message processing (`src/index.ts`).

Workers traces show these nested under the request that caused them; a Workflow run
shows its own steps.

## Where to look

| Symptom | Where |
| --- | --- |
| A tool returned an error | Workers Logs, filter `tool=<name>` |
| Wrong company's data suspected | Workers Logs by `orgId`, then the RLS tests |
| A background import failed | Queue metrics + `queue.order-imports` spans, then the DLQ |
| A report task stalled | Workflow instances in the dashboard, `reports` table |
| Slow requests | Traces (duration by span), Workers metrics |
| Deploy broke something | CI run, then Workers Logs for the new version |

## Metrics

Cloudflare Workers metrics show requests, errors and CPU time per Worker; queue metrics
show backlog and retries; Workflow metrics show running/waiting instances.

## Privacy rules

Logs carry identifiers (user ID, company ID, request ID), never full personal data or
secrets. When adding a log line, log the smallest thing that answers "who did what".
