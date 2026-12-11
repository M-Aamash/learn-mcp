# CLIENT.md — Stockroom Inventory (capstone client document)

## Discovery notes (30-minute interview template)
Use with a real small business or a classmate playing one. Questions asked:
1. How do you track stock today (spreadsheet, notebook, software)?
2. How often do you count stock, and who does it?
3. How do you decide what to reorder, and from which supplier?
4. What happens when something runs out?
5. Who can approve a purchase order, and what is the limit?
6. Which of these would you ask an AI assistant: "what's low?", "make the order", "did it arrive?"
7. What would make you trust it (approvals, records, who did what)?
8. What do you pay today for the tools you use?

Record the real answers here when the interview happens:
- Interviewee / business:
- Current tools:
- Biggest pain:

## One-page proposal
- **Problem:** stock and purchasing are tracked in spreadsheets; reorders are ad hoc and approvals unclear.
- **Solution:** an AI assistant (Claude/ChatGPT) over a remote MCP server with tools for products (create, update, delete), stock, suppliers and purchase orders, screens chosen from intent, manager approvals and an audit trail.
- **In scope:** product create, update and delete, stock levels, low-stock suggestions, purchase orders (create → approve → receive), KPI dashboard, sales reporting, per-company isolation, plans and usage limits.
- **Out of scope:** accounting/ERP integration, barcode hardware, shipping, taxes, multi-currency.
- **Price:** $49 per company per month (Pro plan), $0 Free tier with 100 calls, Team $99. Costs behind it: Workers $0–$5, Neon $0–~$10, KV/Queues negligible.

## Demo feedback (fill in after the live demo)
- What the client liked:
- What confused them:
- Changes requested:

## Acceptance tests in the client's words (mark after they try it)
| # | The client says… | Expected | Passed |
| --- | --- | --- | --- |
| 1 | "I can see what stock I have." | Inventory table shows products, on-hand and status | ☐ |
| 2 | "It tells me what to reorder." | Low-stock list with suggested quantities | ☐ |
| 3 | "I can raise a purchase order and a manager approves it." | PO created, non-manager refused, manager approved | ☐ |
| 4 | "When the delivery arrives, stock goes up." | Receiving the PO increases on-hand | ☐ |
| 5 | "Another company can never see my stock." | Cross-tenant requests return nothing | ☐ |
| 6 | "I can add, edit and delete a product." | create_product / update_product / delete_product work, with validation errors for duplicates and unknown categories | ☐ |

## Notes
The acceptance rows are marked only after a real client (or classmate) tries the deployed app. No client session has happened yet.
