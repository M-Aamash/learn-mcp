# Step 03: Resources and Prompts — My Notes

**Live MCP URL:** `https://learn-mcp-step-03.aamashkhan118.workers.dev/mcp`

Deployed Worker: `learn-mcp-step-03` on my own Cloudflare account. Version ID: `ed61cbe4-26a0-45c7-b701-d8b5b72315fc`. It reuses the Step 02 `NOTES` KV namespace (`68a9de5353194f848356f1a78f9d0783`), so the same notes are reachable as tools, resources and a prompt.

**Done when:** each note is listed and read as `note://{id}`, `summarize_notes` is available as a prompt, create/delete send a resource list-changed notification, and all of it works at the live `/mcp` URL.

## What I built

I copied Step 02's source and config files (skipping `README.md`, `NOTES.md`, `node_modules/`, `.wrangler/`, `dist/` and `.dev.vars`), renamed the Worker to `learn-mcp-step-03`, and kept the four notes tools. I added:

- a **resource template** `note://{id}` via `ResourceTemplate` with a `list` callback, so `resources/list` shows every note and `resources/read` returns the note's text;
- a **prompt** `summarize_notes` with an optional string `tag` argument, whose messages tell the model to use `list_notes` and read `note://{id}` resources before summarizing;
- calls to `handler.notify.resourcesChanged()` after `create_note` and `delete_note`.

The bootcamp `README.md` in this folder was left unchanged. `bad-tool.ts` was carried over from Step 02 as a design reference only and is not registered.

## The three primitives and who controls them

- **Tool** — the **model** decides to call it. `list_notes`, `get_note`, `create_note`, `delete_note`.
- **Resource** — the **host app or user** decides to attach it. `note://{id}` for each note.
- **Prompt** — the **user** picks it, usually from a slash menu. `summarize_notes`.

| Feature | Primitive | Why |
| --- | --- | --- |
| Listing/reading notes on demand | Tool + resource | The model needs IDs and summaries; the user may want a specific note attached. Keeping both is deliberate — same data, three ways. |
| Full text of one note | Resource (`note://{id}`) | It is read-only data with a fixed address, and later widgets (`ui://`) and skills (`skill://`) use the same resource mechanism. |
| "Summarize my notes" | Prompt | It is a repeated task a person chooses to start, with an optional argument. |
| Saving/deleting a note | Tool | It has side effects; resources and prompts must not. |

Nothing needs to move yet. If clients rarely attach resources, `get_note` remains the universal fallback.

## Why the prompt stays small, and how a skill differs

MCP prompts are still in the spec and not deprecated, but they are rarely used now. They are picked by the user before the work starts, depend on client UI to surface them, and only build a fixed message template. A skill served over MCP (step 10) is a `skill://` resource: the **model** discovers and loads it when it is needed, it can carry richer instructions and data scoped to a company, and it behaves more consistently across clients. That is why bootcamp step 10 teaches skills as the modern way to ship reusable procedures while this step keeps one small prompt.

## Why the notification is enough

`create_note` and `delete_note` call `handler.notify.resourcesChanged()`. The handler is created once at module level, so its notification routing is stable. The notification only reaches clients that already have an open `subscriptions/listen` stream on that same handler, and notifications are isolate-local in Workers. That is fine here: KV is the source of truth, and any client can call `resources/list` again on its next interaction. No request state is kept in the Worker.

## How to run, test and deploy

From `step-03-resources-and-prompts/`:

```powershell
npm install
npm run typecheck      # wrangler types && tsc
npm test               # 4 tests
npm run dev            # local server at http://127.0.0.1:8787
npm run deploy         # deploy to my Cloudflare account
```

MCP Inspector: run `npm run dev`, open `https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector`, choose **Streamable HTTP**, and connect to `http://127.0.0.1:8787/mcp` (or the live URL above). Use **Resources → List** to see `note://{id}`, **Resources → Read** with a specific URI, and **Prompts → List/Get** for `summarize_notes`. This is the fallback when a chat client does not show resources or prompts yet.

In a client that supports custom MCP servers: add the live URL as a custom connector/server in claude.ai, Claude Desktop or ChatGPT Plugins. Open the resource browser and attach a `note://…` item to the chat; run `/summarize_notes` (optionally with a tag such as `call`) from the prompt/menu list. ChatGPT's resource and prompt UI varies by plan — check its current docs; if it does not show them, use the Inspector.

## Verification actually performed

| Check | Result |
| --- | --- |
| `npm run typecheck` | PASS — no TypeScript errors |
| `npm test` | PASS — 4 tests: annotations, full tool CRUD, resources/template/prompt, invalid-input error |
| Deploy | PASS — `https://learn-mcp-step-03.aamashkhan118.workers.dev` with `NOTES` KV binding |
| Live `resources/list` | PASS — listed `note://{id}` for a freshly created note |
| Live `resources/templates/list` | PASS — `note://{id}` |
| Live `resources/read` | PASS — returned the note text |
| Live `prompts/list` | PASS — `summarize_notes` |
| Live `prompts/get` | PASS — messages name `list_notes` and `note://{id}`, and honour the `tag` argument |
| Live cleanup | PASS — test note deleted afterwards |
| `npm audit` | 0 vulnerabilities |

## Client testing and adaptation

I use OpenCode + Gemini CLI and have no Claude plan or Claude Desktop. I verified all three primitives directly over Streamable HTTP with JSON-RPC requests and with the Workers-runtime tests. I have **not** run the attach-a-resource or run-the-prompt flow in claude.ai, Claude Desktop or ChatGPT, and I have **not** produced `claude.png` or `chatgpt.png`. This deviation from the submission checklist is recorded here, not fabricated.

## Still pending

- My manual review, commit, tag `step-03-done` and push to `M-Aamash/learn-mcp`.
- Client screenshots, if a supported client is available later.

## What I learned

Resources are for data the user chooses to attach, prompts are for tasks the user chooses to start, and tools are for actions the model chooses. The same note can be all three without duplicating storage because KV is the single source of truth.
