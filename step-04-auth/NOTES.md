# Step 04 Notes

## Live server

- MCP URL: `https://learn-mcp-step-04.aamashkhan118.workers.dev/mcp`
- Protected resource metadata: `https://learn-mcp-step-04.aamashkhan118.workers.dev/.well-known/oauth-protected-resource`
- Migration endpoint (Bearer `MIGRATE_SECRET`): `POST /migrate`

## What was implemented

- Step 03 notes server copied into `step-04-auth` and extended with Better Auth + D1.
- Better Auth configured with `jwt`, `organization`, `mcp`, and `cimd` plugins; D1 adapter; personal organization created on first sign-up via database hook.
- `/mcp` protected with `requireMcpAuth` (resource `.../mcp`, required scope `mcp:read`).
- Notes are tenant-scoped in KV by `org:<orgId>:user:<userId>:note:<id>`.
- Tools/resources/prompts resolve tenant from verified token claims and check current org membership/role in D1 per request.
- `list_company_members` is admin-only; members get a clear refusal.

## Verification

- `npm run typecheck` (step-04-auth): PASS.
- `npm test` (step-04-auth): PASS (4/4) - migrations, unauthenticated 401, protected resource metadata, per-user tenant isolation, admin-only member listing refusal.
- `npm run deploy`: PASS - deployed to `https://learn-mcp-step-04.aamashkhan118.workers.dev` (latest version `48cb32da-d091-4a0a-a1dd-77c00f85ab17`).
- Remote `POST /migrate` with `MIGRATE_SECRET`: PASS (`ok:true`).
- Remote unauthenticated `POST /mcp tools/list`: 401 with `missing authorization header`.

## Not verified / pending user action

- Signed in from Claude with a real account - NOT VERIFIED by agent (requires user/browser OAuth flow).
- Connected from a second client (ChatGPT) - NOT VERIFIED by agent.
- `claude.png` / `chatgpt.png` screenshots - NOT ADDED.
- Demo video / project defence - NOT ADDED.

## Known issues / workarounds

- Local bundling workaround applied via `scripts/patch-deps.mjs` (postinstall): patches zod lazy initialization and MCP schema lazy property access to avoid a Workers/esbuild eager-init TDZ/constructor error; patches oauth-provider local JWKS fetch to return parsed JWKS. These are dependency compatibility workarounds; review before relying on them long-term.
- CIMD fix: replaced Node-only `@better-auth/cimd/node` transport (which uses `node:dns`, `node:https`, `node:net` - unavailable in Cloudflare Workers) with a Workers-native `fetch()` wrapper. This fixes the `invalid_client` / "Failed to fetch metadata document" error when Claude opens the sign-in tab.
- Sign-in page now includes both "Sign in" and "Create account" tabs (toggle), so new users can register directly from the OAuth sign-in page.
- Added public `/` (200) and `/favicon.ico` (204) routes so the better-auth client's post-sign-in redirect and browser favicon request no longer hit the protected `/mcp` handler and return 401.
- Enabled Dynamic Client Registration (`allowDynamicClientRegistration` + `allowUnauthenticatedClientRegistration`) as a fallback for clients that don't support CIMD. This should resolve "Couldn't register with my server's sign-in service" errors.
- Fixed post-sign-in OAuth callback: `callbackURL` now points to the real OAuth authorize endpoint `/api/auth/oauth2/authorize` + original query params; manual redirect via `window.location.href = callbackURL` after sign-in/sign-up. Previously pointed to `/api/auth/authorize` (wrong path).
- Fixed post-Approve redirect: the consent page's client now reads the `url` field from the `/oauth2/consent` response (`{ redirect: true, url }`) instead of a non-existent `redirectTo` field, and navigates there (the Claude redirect_uri with the code) instead of falling back to the site root. Deployed version `48cb32da-d091-4a0a-a1dd-77c00f85ab17`.
