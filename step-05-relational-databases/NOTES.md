# Step 05 Notes

## Live server

- MCP URL: `https://learn-mcp-step-05.aamashkhan118.workers.dev/mcp`
- OAuth protected resource metadata: `https://learn-mcp-step-05.aamashkhan118.workers.dev/.well-known/oauth-protected-resource`
- Deployed Worker version: `b82eb17f-553d-4ac6-9810-f90b9808f2b6`

## What was implemented

- Copied `step-04-auth` into `step-05-relational-databases/`, renamed Worker to `learn-mcp-step-05`.
- Kept D1 as auth-only database; added Neon Postgres (`@neondatabase/serverless`) as the business database via `DATABASE_URL`.
- Replaced KV notes with Neon-backed sales data and read-only MCP tools per the Step 05 README:
  - `describe_schema` - describes staging + 3NF tables, columns, constraints, and ER relationships.
  - `answer_business_question` - fixed named queries only (no SQL from model): `top_customers_by_revenue`, `revenue_by_month`, `best_selling_products`, `orders_per_customer`, `average_order_value`, `revenue_by_category`, `repeat_customers`, `top_cities_by_revenue`, `never_ordered`, `recent_orders`.
  - `compare_designs` - runs equivalent revenue-by-customer question against flat staging and normalized 3NF schema.
- Preserved `greet` and `get_time` tools and existing auth/sign-in/consent/OAuth/tenant isolation behavior.
- Migrations in `db/migrations/`: `001_staging_flat_sales.sql`, `002_1nf.sql`, `003_2nf.sql`, `004_3nf.sql`.
- Migration runner: `npm run db:migrate` (records applied migrations in `_migrations`).
- Seed script: `node scripts/seed-my-org.mjs <org-id>` copies `demo-org` data into another org.

## 1NF / 2NF / 3NF walkthrough

### Staging (flat, intentionally bad)

`001_staging_flat_sales.sql` creates `sales_flat` with one row per order line and repeats customer/product/category fields. It also inserts 1NF-violating rows where `product_names` contains comma-separated values and quantities/prices are packed into text (`O-1099`, `O-1100`).

### 1NF - one value per cell

**Rule:** every column holds one atomic value; no repeating groups/lists in a cell.

**Violations in staging:** `product_names`, `quantities`, `unit_prices` contain comma-separated lists in `O-1099` and `O-1100`.

**Fix (002_1nf.sql):** create `sales_1nf` with one row per order line item. Split the packed rows into atomic rows and copy clean rows as-is. The table still has redundancy (customer name/email/city and category repeated on many rows).

### 2NF - no partial dependency on part of a key

**Rule:** for a composite key, every non-key column must depend on the whole key.

**Violations in 1NF:** with key `(org_id, order_id, product_name)`, `order_date`/`customer_id`/customer fields depend only on order/customer, not the product; `category_name` depends on product. Repeated data causes update anomalies.

**Fix (003_2nf.sql):** split into `orders`, `order_items`, and `product_catalog`. `order_items` keeps `quantity` and `unit_price` because they depend on the full line-item key. `unit_price` is intentionally kept as a sale-price copy so historical sales do not change when catalog prices change.

### 3NF - no transitive dependency

**Rule:** non-key columns must not depend on other non-key columns.

**Violations in 2NF:** `customer_name/email/city` depend on `customer_id` (transitive through order/customer identity); `category_name` depends on product identity.

**Fix (004_3nf.sql):** extract `customers`, `categories`, `products`, keep `orders` and `order_items`. Every table is tenant-owned: `org_id` is part of every primary key and every foreign key, so rows cannot point at another company's rows. Constraints include NOT NULL, CHECK, UNIQUE, and FK constraints. `unit_price` remains on `order_items` on purpose as the sold price snapshot.

## ER diagram (3NF)

```mermaid
erDiagram
  CUSTOMERS ||--o{ ORDERS : places
  CATEGORIES ||--o{ PRODUCTS : contains
  ORDERS ||--o{ ORDER_ITEMS : has
  PRODUCTS ||--o{ ORDER_ITEMS : sold_as

  CUSTOMERS {
    text org_id PK
    text customer_id PK
    text name
    text email
    text city
  }
  CATEGORIES {
    text org_id PK
    text category_id PK
    text name
  }
  PRODUCTS {
    text org_id PK
    text product_id PK
    text category_id FK
    text name
    numeric catalog_price
  }
  ORDERS {
    text org_id PK
    text order_id PK
    text customer_id FK
    date order_date
  }
  ORDER_ITEMS {
    text org_id PK
    text order_id PK, FK
    text product_id PK, FK
    integer quantity
    numeric unit_price
  }
```

## Verification evidence (actual)

- `npx tsc --noEmit`: PASS
- `npm run build`: PASS
- `npm test`: PASS (4/4)
  - D1 migrations apply
  - unauthenticated `/mcp` returns 401
  - protected resource metadata returns expected authorization server
  - tools registered include `greet`, `get_time`, `describe_schema`, `answer_business_question`, `compare_designs`
  - `greet` and `get_time` return expected results
- Neon CLI: `neon --version` 9.11.2, signed in (`neon profile list` shows DEFAULT oauth account).
- `neon init -y --org-id org-square-salad-30903327 --project-id rapid-mud-89302158 --branch production --services postgres,ai-gateway`: completed; linked `.neon` to project `rapid-mud-89302158`, branch `production` (`br-gentle-morning-bd16k5n8`), org `org-square-salad-30903327`.
- `npx neon@latest deploy`: completed (no schema changes needed by Neon policy; pulled Neon env vars into `.env.local`).
- `npm run db:migrate`: PASS, applied 4 migrations on Neon (`001`-`004`).
- Neon DB check: tables present `_migrations,categories,customers,order_items,orders,products`; demo data seeded for `demo-org` (6 customers, 5 products, 25 orders, 28 order items).
- Wrangler secrets set: `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL`, `MIGRATE_SECRET`.
- Remote D1 auth migration endpoint: `POST /migrate` with `MIGRATE_SECRET` returned ok and created auth tables.
- `npm run deploy`: PASS, deployed `learn-mcp-step-05` version `b82eb17f-553d-4ac6-9810-f90b9808f2b6` to `https://learn-mcp-step-05.aamashkhan118.workers.dev`.
- Live checks:
  - `POST /mcp` initialize without auth -> `401` with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-05.aamashkhan118.workers.dev/.well-known/oauth-protected-resource/mcp"...`
  - `GET /.well-known/oauth-protected-resource` -> `200` JSON with expected resource/authorization server.

## Important notes / deviations

- **Neon branch discipline:** README says "One Neon branch per step... from step 5, each step uses its own Neon branch (`step-NN`)". This setup used the user-requested command targeting `--branch production` on the existing project. For strict step isolation, create/use a `step-05` Neon branch and re-run migrations there before relying on it long-term.
- **Neon AI Gateway credits:** `neon deploy` warned AI Gateway is enabled but no models available until AI Gateway credits are added. Step 05 does not use AI Gateway features; Postgres is the required service for this step.

## Not verified by agent / pending

- **Claude/ChatGPT end-to-end MCP connection and tool calls not verified by agent.** The user must connect Claude/ChatGPT to `https://learn-mcp-step-05.aamashkhan118.workers.dev/mcp`, complete sign-in/consent, and verify `greet`, `get_time`, `describe_schema`, `answer_business_question`, and `compare_designs`.
- Screenshots `claude.png` and `chatgpt.png` not added.
- `NOTES.md` should be updated with real Claude/ChatGPT verification results after user confirms.
- Do not commit/tag/push Step 05 without explicit user approval.
