# DISTRIBUTION.md — Directory submission package (Step 20)

Nothing has been submitted. This is the completed preparation checklist.

## Claude Connectors Directory
| Item | Status |
| --- | --- |
| Public `/mcp` URL (HTTPS, OAuth 2.1 + PKCE) | Prepared from the deployed Step 20 staging URL |
| OAuth discovery + protected-resource metadata | Implemented (tested in earlier steps) |
| Dynamic client registration / CIMD | Implemented |
| Tool descriptions written for the model | Yes (annotations on every tool) |
| Privacy policy | Draft below |
| Terms of service | Draft below |
| Test account for reviewers | Plan below |
| Screenshots (`claude.png`, more if needed) | NOT CAPTURED yet (manual client pass) |
| Demo/defence video | NOT RECORDED yet |
| Support contact | Owner's email (fill in before submitting) |
| Directory badge requirements (MCP Apps, auth) | Server ready; client rendering unverified |

## ChatGPT plugin directory (built on the MCP server)
| Item | Status |
| --- | --- |
| MCP endpoint + auth | Ready |
| Tool list with clear names/descriptions | Yes |
| Privacy policy URL | Needs a hosted page (draft below) |
| Terms URL | Needs a hosted page (draft below) |
| Test account | Plan below |
| Screenshots (`chatgpt.png`) | NOT CAPTURED yet |
| Submission via OpenAI plugin submission | NOT DONE |

## Privacy policy (draft)
> Stockroom Sales MCP stores the data you send it (orders, customers, products, reports, imports and events) in a PostgreSQL database hosted by Neon, and authentication data in the same database. Each company's data is isolated by row-level security. We never sell your data. Tool calls are logged with your user ID, company ID, tool name, duration and result - never your arguments, tokens, passwords or connection strings. Data is deleted when you ask us to delete your company. Contact: [owner email].

## Terms of service (draft)
> The service is provided as-is for evaluation. Plans and usage limits are shown by the `get_my_plan` tool. Payment is handled by Stripe on Stripe's pages; cancellation stops access at the end of the paid period. Do not use the service for unlawful activity. Contact: [owner email].

## Test account plan for reviewers
- A dedicated synthetic company with a seeded customer, product and a few orders.
- Credentials shared privately with the reviewer (never committed): email + one-time password.
- Plan starts at Free so the usage limit and the upgrade link can be demonstrated.
- No real customer data.

## What is still missing before an actual submission
1. Deployed public URL with a stable domain (custom domain is BLOCKED - none available in this workspace).
2. `claude.png` / `chatgpt.png` screenshots from a real client session.
3. Hosted privacy policy and terms pages, and a support email.
4. Stripe live/test-mode products with real price IDs for the paid plans.
5. Reviewer test-account credentials.
6. A recorded project defence.
