# Evals (Step 17)

`prompts.json` holds **30 realistic sales-manager and staff prompts**, each with the
expected MCP tool, the key arguments and (where a tool renders one) the expected widget.

| Field | Meaning |
| --- | --- |
| `id` | Stable name used in the results table |
| `prompt` | What a user would type |
| `expected_tool` | The tool the model should pick |
| `expected_arguments` | Key arguments that must be present (subset match) |
| `expected_widget` | `OrdersTable`, `SalesChart`, `OrderForm`, `TaskStatus` or `null` |

## Automated run

`npm run evals` sends each prompt to the Claude API with the staging MCP server attached
through the MCP connector and writes `results-<timestamp>.json` / `.md`.

It needs these values (never committed; put them in the gitignored `.dev.vars`):

- `ANTHROPIC_API_KEY`
- `EVAL_MCP_URL` (the deployed `/mcp` URL)
- `EVAL_MCP_TOKEN` (an OAuth access token for a test account)

Optional: `EVAL_MODEL`, `EVAL_LIMIT`.

The run **costs a little** per call, so it is not run in this $0 workspace. The script
refuses to start without the key.

## Manual pass

Record one row per client for the same 30 prompts:

| Client | Date | Passed | Failed | Notes |
| --- | --- | --- | --- | --- |
| claude.ai / Claude Desktop | | | | |
| ChatGPT | | | | |

A prompt passes when the client calls the expected tool (and shows the expected widget).
For failures, record the tool the model chose instead and suggest a description change.
