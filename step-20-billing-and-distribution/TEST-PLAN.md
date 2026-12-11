# Cross-client test plan (Step 18)

Run against the **staging** `/mcp` URL, once per client. Sign in with a test account.
Mark each row: ✅ pass · ❌ fail · ➖ not supported by this client (record why).

| # | Area | What to do | Expected | claude.ai | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|---|
| 1 | Connect | Add the `/mcp` URL as a connector and complete OAuth | Connected, company chosen | | | |
| 2 | Discovery | Ask "what can you do?" | 29 tools described | | | |
| 3 | Read | `list_orders` limit 5 | Rows or an empty-state table | | | |
| 4 | Widget | Open `OrdersTable` | Table renders, theme matches the host | | | |
| 5 | Read | `get_sales_summary` group_by month | SalesChart renders | | | |
| 6 | Read | `list_recent_events` limit 10 | Events or "No events yet" | | | |
| 7 | Write scope | `create_order` with an invalid customer | Clear validation error (or a scope error if the client is read-only) | | | |
| 8 | Write | `create_order` with a real customer/product | Order created, `order.created` event appears in `list_recent_events` | | | |
| 9 | Confirmation | `clear_draft` | Confirmation prompt (elicitation) or the sealed two-call fallback | | | |
| 10 | Confirmation reject | Decline the confirmation | Nothing is cleared, a refusal is reported | | | |
| 11 | Draft flow | `add_to_draft` → `view_draft` → `submit_draft` | Draft built across calls, then an order | | | |
| 12 | Import | `bulk_import_orders` with a small CSV → `get_import_status` | Import ID returned, status progresses | | | |
| 13 | Task | `start_sales_report` year 2026 | Task handle returned | | | |
| 14 | Task input | `start_sales_report` 2026–2027 | `input_required` range confirmation shown | | | |
| 15 | Task update | Accept the confirmation | Workflow resumes | | | |
| 16 | Approval | `approve_report` after the report finishes | Published | | | |
| 17 | Task status | `tasks/get` (Tasks-capable client) or `get_report_status` | Completed with the summary | | | |
| 18 | Events subscribe | `subscribe_events` `order.created` | Subscription stored | | | |
| 19 | Isolation | With a second account, query the first account's report ID | Refused / not found | | | |
| 20 | Error | Unknown tool argument (e.g. limit 999) | Clear validation error | | | |

Notes to fill in:
- Client versions/date:
- Tasks extension support (yes/no per client):
- Events extension support (yes/no per client):
- Widgets that did not render:
