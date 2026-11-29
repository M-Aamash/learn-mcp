# Step 02: Designing Good Tools — My Notes

**Live MCP URL:** `https://learn-mcp-step-02.aamashkhan118.workers.dev/mcp`

Deployed Worker: `learn-mcp-step-02` on my own Cloudflare account. Version ID: `1b70f2ec-e3fc-44e9-bdd5-4f4be4110883`. KV namespace `NOTES` id: `68a9de5353194f848356f1a78f9d0783`.

**Done when:** four well-designed notes tools work against KV locally and at the live `/mcp` URL, structured output and annotations are present, errors are recoverable, and the bad-vs-good comparison is written.

## What I built

I copied Step 01's source and config files into this folder, skipped `README.md`, `NOTES.md`, `node_modules/`, `.wrangler/`, `dist/` and `.dev.vars`, renamed the Worker to `learn-mcp-step-02`, and replaced the demo tools with a notes toolset stored in Workers KV:

- `list_notes` — lists saved notes newest first with IDs; `readOnlyHint: true`
- `get_note` — fetches one note by ID; `readOnlyHint: true`
- `create_note` — saves a note with a tight schema (text 1–500 chars, optional customer 1–80, optional `kind` enum); `destructiveHint: false`
- `delete_note` — removes a note by ID; `destructiveHint: true`

Every tool returns `structuredContent` matching an `outputSchema` plus a short text summary. Missing notes and invalid input return clear, recoverable messages instead of opaque exceptions. The server stays stateless: notes live in KV, which every Worker copy can read; memory would fail once Cloudflare starts a different isolate for the next call. KV is eventually consistent, which is acceptable for notes.

`src/bad-tool.ts` and `TOOL_DESIGN_COMPARISON.md` contain the deliberately bad version and the explanation of why the good version is called correctly more often. `README.md` in this folder belongs to the bootcamp and was left unchanged.

## How to run, test and deploy

From `step-02-tool-design/`:

```powershell
npm install
npm run typecheck      # wrangler types && tsc
npm test               # notes tools in the Workers runtime
npm run dev            # local server at http://127.0.0.1:8787
npm run deploy         # deploy to my Cloudflare account
```

The KV namespace was created with:

```powershell
npx wrangler kv namespace create NOTES
```

and bound in `wrangler.toml` as `NOTES`.

MCP Inspector: run `npm run dev`, open `https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector`, choose **Streamable HTTP**, and point it at `http://127.0.0.1:8787/mcp` (or the live URL above).

## Verification actually performed

| Check | Result |
| --- | --- |
| `npm run typecheck` | PASS — no TypeScript errors |
| `npm test` | PASS — 3 tests: tool list/annotations, full create→get→list→delete flow, invalid-input error |
| Deploy | PASS — `https://learn-mcp-step-02.aamashkhan118.workers.dev` with `NOTES` KV binding |
| Live `tools/list` | PASS — four tools; `list_notes`/`get_note` read-only, `delete_note` destructive |
| Live notes flow | PASS — created a note, read it, listed it, deleted it; `get_note` afterwards returned a recoverable "call list_notes" error |
| `npm audit` | 0 vulnerabilities |

## Five realistic prompts for tool selection

These are the prompts Step 02 asks for, to try in a client that supports custom MCP servers:

1. "Save a note: called Ali at Karachi Foods, wants a price list on Friday."
2. "What notes do I have?"
3. "Show me the note about the price list." (should call `list_notes` first to find the ID, then `get_note`)
4. "Delete the note where I wrote about Ali." (should confirm the ID and call `delete_note`)
5. "Remember to follow up with Lahore Traders next week; mark it as a follow-up." (should call `create_note` with `kind: "follow_up"`)

## Client testing and adaptation

I use OpenCode + Gemini CLI and have no Claude plan or Claude Desktop. I verified tool selection and behaviour directly over Streamable HTTP with JSON-RPC requests, matching what the MCP Inspector sends. I have **not** run these five prompts in claude.ai / Claude Desktop or ChatGPT, and I have **not** produced `claude.png` or `chatgpt.png`. The deviation from the submission checklist is recorded here, not fabricated.

## Still pending

- My manual review, commit, tag `step-02-done` and push to `M-Aamash/learn-mcp`.
- Client screenshots, if a supported client is available later.

## What I learned

Tool descriptions are prompts and schemas are guardrails: a required `text` with a length limit and an enum for `kind` prevents most bad calls before they reach KV. Annotations tell the host which calls change or delete data, and structured content gives both the model and a future UI the same reliable result.
