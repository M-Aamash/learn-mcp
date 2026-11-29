# Step 01: Hello World — My Notes

**Live MCP URL:** `https://learn-mcp-step-01.aamashkhan118.workers.dev/mcp`

Deployed Worker: `learn-mcp-step-01` on my own Cloudflare account (subdomain `aamashkhan118`). Version ID: `e4b53e25-cf0a-4069-94e3-cb52583daafa`.

**Done when:** the two tools work locally and at the live `/mcp` URL, the stateless design is proven by a 20-request concurrency test, and the code is committed and tagged in my fork.

## What I built

A minimal remote MCP server in TypeScript on Cloudflare Workers. `/mcp` is served by Cloudflare's stateless `createMcpHandler` from `agents/mcp/server` with MCP SDK v2. The handler is created once at module level; a factory builds a fresh `McpServer` and registers the tools on **every request**, so nothing about a request is kept in module scope. The deprecated `McpAgent` class is not used.

Two tools:

- `greet` — required `name` string; returns `Hello, <name>!`
- `get_time` — optional IANA `timezone`; returns the current date/time in that zone (default UTC)

## Files

- `src/index.ts` — the stateless handler, server factory and both tools
- `test/greet.test.ts` — 20 concurrent `tools/call` requests with different names
- `test/tsconfig.json` — types for `cloudflare:test`
- `package.json` — pinned dependencies and `dev`, `test`, `deploy`, `typecheck` scripts
- `tsconfig.json` — strict TypeScript 7, `noEmit`, `moduleResolution: "bundler"`, `isolatedModules`, types `./worker-configuration.d.ts` and `node`
- `wrangler.toml` — Worker name `learn-mcp-step-01`, `compatibility_date = 2026-11-29`, `workers_dev = true`, no `nodejs_compat` flag
- `vitest.config.ts` — `@cloudflare/vitest-plugin` running tests inside the Workers runtime
- `.dev.vars.example` — placeholder only; no secrets are used in this step

`README.md` in this folder belongs to the bootcamp and was left unchanged.

## How to run, test and deploy

From `step-01-hello-world/`:

```powershell
npm install
npm run typecheck      # wrangler types && tsc
npm test               # 20 concurrent greet calls in the Workers runtime
npm run dev            # local server at http://127.0.0.1:8787
npm run deploy         # deploy to my Cloudflare account
```

MCP Inspector: run `npm run dev`, open `https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector`, choose **Streamable HTTP**, and point it at `http://127.0.0.1:8787/mcp` (or the live URL above). Then list the tools and call `greet` and `get_time`.

## Verification actually performed

| Check | Result |
| --- | --- |
| `npm run typecheck` | PASS — no TypeScript errors |
| `npm test` | PASS — 20 concurrent calls each returned its own name |
| Local `tools/list` | PASS — both tools with correct input schemas |
| Local `greet` call | PASS — `Hello, Stockroom!` |
| Local `get_time` call | PASS — `Current time in Asia/Karachi: …` |
| Deploy | PASS — `https://learn-mcp-step-01.aamashkhan118.workers.dev` |
| Live `/mcp` `tools/list` | PASS — HTTP 200, both tools listed |
| Live `/mcp` `greet` call | PASS — HTTP 200, `Hello, Stockroom!` |
| `npm audit` | 0 vulnerabilities |

Why the factory matters: if `McpServer` were created once at module level, all concurrent requests would share one server instance and its mutable state; a name from one request could leak into another. The concurrency test would fail. The spec removed protocol sessions, so any Worker copy must be able to answer any request.

## Deployment note

The first deploys failed because Wrangler tried to auto-register `learn-mcp-step-01` as an account subdomain. The account already had `aamashkhan118`; adding `workers_dev = true` to `wrangler.toml` made Wrangler use the existing subdomain. No new account subdomain was registered and the Worker name was kept as required.

## Client testing and adaptation

I use OpenCode + Gemini CLI and have no Claude plan or Claude Desktop. I verified the server with direct Streamable HTTP JSON-RPC calls and (locally) the same request shape the MCP Inspector uses. I have **not** produced `claude.png` or `chatgpt.png`, and I have not claimed the "Works in Claude" result. That deviation from the submission checklist is recorded here rather than fabricated.

## Still pending

- My manual review, commit, tag `step-01-done` and push to `M-Aamash/learn-mcp`.
- Client screenshots, if a supported client is available later.

## What I learned

The MCP 2026-07-28 stateless model means the handler is long-lived but the server is per request. Also, a Workers project needs `workers_dev = true` to reuse an existing account subdomain when Wrangler otherwise tries to register one.
