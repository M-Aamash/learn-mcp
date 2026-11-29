# Step 00: Readiness Check — My Notes

**Done when:** my fork is `M-Aamash/learn-mcp`, the tool versions below are recorded, all seven checks are either passed or studied and retested, and this file is committed, tagged `step-00-done` and pushed by me (not by an AI).

This step is not graded and has no live `/mcp` URL. I use OpenCode + Gemini CLI with an approved adaptation: OpenCode primary coding agent, Gemini CLI secondary reviewer. No Claude Pro, no Claude Desktop install.

## GitHub identity (verified)

| Item | Verified value |
| --- | --- |
| Active GitHub CLI account | `M-Aamash` (`gh auth status` active; `gh api user` → `M-Aamash`) |
| Fork | `https://github.com/M-Aamash/learn-mcp`, public fork of `panaversity/learn-mcp` |
| `origin` | `https://github.com/M-Aamash/learn-mcp.git` (fetch + push) |
| `upstream` | `https://github.com/panaversity/learn-mcp.git` (fetch + push) |
| Local author name | `Muhammad Aamash` |
| Local author email | Set locally to my verified GitHub address (not reprinted in this public fork; `git config --get user.email`) |
| Current branch | `main` at `8b901d7` |
| History preserved | 24 commits, one branch, no tags/stashes; nothing deleted, reset, rebased or amended |
| Working tree | This `NOTES.md` is untracked; nothing staged or committed by an AI |

## Tool versions (read-only checks)

| Tool | Result |
| --- | --- |
| Node.js | `v24.13.1` (meets 24+) |
| npm | `11.13.0` |
| Git | `2.53.0.windows.1` |
| Wrangler | `4.169.1` (`npx --yes wrangler --version`) |
| `curl.exe` | Present; used successfully in Check 4 |
| GitHub CLI | Active as `M-Aamash` |

## The seven checks

Statuses are literal: PASS only after my own answer or direct evidence; NOT YET for unperformed actions; NOT APPLICABLE for the Claude-only check on this approved alternative setup. A failed or unperformed check is never marked PASS.

| Check | Status | Evidence |
| --- | --- | --- |
| 1. Git and GitHub | **NOT YET** — commit/tag/push pending | Fork, clone, `origin`, `upstream` and author identity verified. GitHub Desktop is not installed, so the command-line fallback documented in `SUBMITTING.md` is used. I still must read the diff, commit `step-00: readiness check`, tag `step-00-done` and push to my fork myself. |
| 2. The terminal | **PASS** | Four version commands printed versions above. `$env:STOCKROOM_ENV = "dev"` then `echo $env:STOCKROOM_ENV` printed `dev`; a new shell printed nothing because an environment variable belongs to its shell process. |
| 3. Reading TypeScript | **PASS** | Question 1 answered by me: returns `{ ok: false, message: "sku and a positive whole quantity are required" }` because `int()` rejects `2.5`; no fetch. Questions 2 and 3 confirmed by me from the official answer key: `fetch` returns a Promise and `await` waits for the real Response; a 404 makes `res.ok` false and returns `{ ok: false, message: "Stock service answered 404" }` without crashing. |
| 4. HTTP, JSON and APIs | **PASS** | `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp` → `HTTP/1.1 200 OK`, `Content-Type: application/json; charset=utf-8`, `"default_branch": "main"`; a missing repo gives 404. I confirmed `Authorization: Bearer <token>` carries an access token that identifies the caller and their permissions; it must be kept secret. |
| 5. SQL basics | **PASS** | I confirmed the result: one row `Karachi Foods | 500`. `WHERE o.total > 100` removes order 12 (50) before grouping, so Lahore Traders drops out; 300 + 200 = 500. `orders.customer_id` is a foreign key to `customers.id` (primary key). |
| 6. Keeping secrets safe | **PASS** | `.gitignore` excludes `.dev.vars`, `.dev.vars.*`, `.env`, `.env.*` and keeps `.example` files; no `.dev.vars` exists locally. Locally `NEON_URL` comes from `.dev.vars`; in production from `wrangler secret put NEON_URL`. After pushing a real key, rotate it first — deleting the commit is not enough. |
| 7. Working with Claude in a Claude project | **NOT APPLICABLE** to this setup — not passed | Official check requires a Claude project with the local folder and fork, a thread, plan approval, permission checks, starting `build-mcp-server` with `/`, and no AI commits. Verified: no Claude Desktop installed and `claude auth status` shows `subscriptionType: null`. I use OpenCode + Gemini CLI, approved as Option B. No Claude evidence is fabricated. |

## OpenCode + Gemini CLI adaptation (approved)

- OpenCode is the primary coding agent; Gemini CLI is the independent secondary reviewer.
- The repository is the source of truth: `AGENTS.md`, `CLAUDE.md`, READMEs, `SUBMITTING.md` and `.claude/skills/` are unchanged.
- A fresh OpenCode session per step replaces a Claude project thread; "never commit or push" is paired with permissions; step prompts remain the brief; plan-before-writing is kept.
- `build-mcp-server`, `build-mcp-app` and `build-mcpb` are available in this OpenCode harness. `build-mcp-server` asks for Claude-specific docs and its Cloudflare reference still shows deprecated `McpAgent`; `AGENTS.md` and step prompts require `createMcpHandler`.
- At milestone steps (4, 8, 10, 15, 18, 21), Gemini CLI reviews in review-only mode without my grades.
- Check 7 is NOT APPLICABLE under this choice, so it is not passed. `claude.png` evidence from Step 01 onward is also unavailable; this deviation is recorded honestly.

## Git submission (to be done by me)

Exact PowerShell commands after I approve saving this file:

```powershell
git add step-00-readiness-check/NOTES.md
git commit -m "step-00: readiness check"
git tag step-00-done
git push origin main
git push origin step-00-done
```

Verify on GitHub with `gh api repos/M-Aamash/learn-mcp/commits/main --jq .sha` and `gh api repos/M-Aamash/learn-mcp/tags --jq '.[].name'`. No force-push, reset, rebase, amend or deletion of history.

## Still pending

1. My manual commit, `step-00-done` tag and push.
2. Check 7 remains NOT APPLICABLE; no fabricated Claude evidence.
3. Client screenshots come from Step 01 onward.

## What I learned

I will fill this in after the commit and push, using the end-of-step prompt in `docs/panaversity-ai-method.md`.
