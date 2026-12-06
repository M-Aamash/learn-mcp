import * as zodV4 from "zod/v4";
void zodV4;
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { auth, mcpResource, runMigrations } from "./auth";
import { requireMcpAuth } from "@better-auth/mcp";

type AppEnv = {
  DB: D1Database;
  DATABASE_URL: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL?: string;
  MIGRATE_SECRET?: string;
};

function appEnv(): AppEnv {
  return env as unknown as AppEnv;
}

function getSql() {
  const url = appEnv().DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  return neon(url);
}

type Tenant = { userId: string; orgId: string; role: string };
const tenantAls = new AsyncLocalStorage<{ token?: string }>();

function tokenClaims(token?: string): { sub?: string; orgId?: string } {
  if (!token) return {};
  const parts = token.split(".");
  if (parts.length !== 3) return {};
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    return JSON.parse(atob(padded)) as { sub?: string; orgId?: string };
  } catch {
    return {};
  }
}

async function tenantFrom(extra: unknown): Promise<
  | { ok: true; tenant: Tenant }
  | { ok: false; message: string; forbidden?: boolean }
> {
  const authInfo = (extra as { authInfo?: { token?: string } })?.authInfo;
  const token = authInfo?.token ?? tenantAls.getStore()?.token;
  const claims = tokenClaims(token);
  const userId = claims.sub;
  let orgId = claims.orgId;
  if (!userId) {
    return {
      ok: false,
      message:
        "Sign in is required before using this tool. Connect the server again and complete sign-in.",
    };
  }
  if (!orgId) {
    const user = await appEnv()
      .DB.prepare("SELECT activeOrganizationId FROM user WHERE id = ?")
      .bind(userId)
      .first<{ activeOrganizationId: string | null }>();
    orgId = user?.activeOrganizationId ?? undefined;
    if (!orgId) {
      const member = await appEnv()
        .DB.prepare(
          "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
        )
        .bind(userId)
        .first<{ organizationId: string }>();
      orgId = member?.organizationId;
    }
  }
  if (!orgId) {
    return {
      ok: false,
      message:
        "Sign in is required before using this tool. Connect the server again and complete sign-in.",
    };
  }
  const member = await appEnv()
    .DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) {
    return {
      ok: false,
      forbidden: true,
      message: "You are not a member of this company, so this call is refused.",
    };
  }
  return { ok: true, tenant: { userId, orgId, role: member.role } };
}

function authErrorResult(message: string, forbidden = false) {
  return {
    content: [{ type: "text" as const, text: message }],
    structuredContent: { error: message },
    isError: true,
    ...(forbidden ? {} : {}),
  };
}

const NAMED_QUERIES = {
  monthly_revenue: {
    description: "Total revenue (quantity * unit_price) by month.",
    sql: `
      SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
             SUM(oi.quantity * oi.unit_price)::numeric(12,2) AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1
    `,
  },
  top_products: {
    description: "Products ranked by total revenue.",
    sql: `
      SELECT p.name AS product_name,
             SUM(oi.quantity * oi.unit_price)::numeric(12,2) AS revenue,
             SUM(oi.quantity)::bigint AS units_sold
      FROM order_items oi
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1
      GROUP BY p.name
      ORDER BY revenue DESC
    `,
  },
  best_customers: {
    description: "Customers ranked by total spend.",
    sql: `
      SELECT c.name AS customer_name,
             SUM(oi.quantity * oi.unit_price)::numeric(12,2) AS total_spend,
             COUNT(DISTINCT o.order_id)::bigint AS order_count
      FROM orders o
      JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY c.name
      ORDER BY total_spend DESC
    `,
  },
  orders_by_city: {
    description: "Order count and revenue by customer city.",
    sql: `
      SELECT c.city,
             COUNT(DISTINCT o.order_id)::bigint AS order_count,
             SUM(oi.quantity * oi.unit_price)::numeric(12,2) AS revenue
      FROM orders o
      JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY c.city
      ORDER BY revenue DESC
    `,
  },
  category_revenue: {
    description: "Revenue by product category.",
    sql: `
      SELECT cat.name AS category_name,
             SUM(oi.quantity * oi.unit_price)::numeric(12,2) AS revenue
      FROM order_items oi
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE oi.org_id = $1
      GROUP BY cat.name
      ORDER BY revenue DESC
    `,
  },
  recent_orders: {
    description: "Most recent 10 orders with customer and total.",
    sql: `
      SELECT o.order_id,
             o.order_date::text AS order_date,
             c.name AS customer_name,
             SUM(oi.quantity * oi.unit_price)::numeric(12,2) AS order_total
      FROM orders o
      JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_date, c.name
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT 10
    `,
  },
  average_order_value: {
    description: "Average order value across all orders.",
    sql: `
      SELECT AVG(order_total)::numeric(12,2) AS average_order_value
      FROM (
        SELECT o.order_id, SUM(oi.quantity * oi.unit_price) AS order_total
        FROM orders o
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1
        GROUP BY o.order_id
      ) t
    `,
  },
  product_catalog: {
    description: "Product catalog with category and current catalog price.",
    sql: `
      SELECT p.product_id, p.name AS product_name, cat.name AS category_name,
             p.catalog_price::numeric(10,2) AS catalog_price
      FROM products p
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE p.org_id = $1
      ORDER BY cat.name, p.name
    `,
  },
  customer_order_counts: {
    description: "How many orders each customer placed.",
    sql: `
      SELECT c.name AS customer_name, COUNT(o.order_id)::bigint AS order_count
      FROM customers c
      LEFT JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
      WHERE c.org_id = $1
      GROUP BY c.name
      ORDER BY order_count DESC, c.name
    `,
  },
  units_sold_by_product: {
    description: "Total units sold per product.",
    sql: `
      SELECT p.name AS product_name, SUM(oi.quantity)::bigint AS units_sold
      FROM order_items oi
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1
      GROUP BY p.name
      ORDER BY units_sold DESC
    `,
  },
} as const;

type QueryName = keyof typeof NAMED_QUERIES;
const queryNames = Object.keys(NAMED_QUERIES) as [QueryName, ...QueryName[]];

const COMPARE_QUERIES = {
  customer_city: {
    description:
      "Show a customer's city. The flat table can repeat a customer with conflicting cities; the normalized table stores the city once per customer.",
    flatSql: `
      SELECT customer_name, customer_email, customer_city, COUNT(*)::bigint AS row_count
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY customer_name, customer_email, customer_city
      ORDER BY customer_name, customer_city
    `,
    normalizedSql: `
      SELECT name AS customer_name, email AS customer_email, city AS customer_city
      FROM customers
      WHERE org_id = $1
      ORDER BY name
    `,
  },
  product_category: {
    description:
      "Show a product's category. The flat table repeats category on every line; the normalized table stores it once per product.",
    flatSql: `
      SELECT product_name, category_name, COUNT(*)::bigint AS row_count
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY product_name, category_name
      ORDER BY product_name, category_name
    `,
    normalizedSql: `
      SELECT p.name AS product_name, cat.name AS category_name
      FROM products p
      JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
      WHERE p.org_id = $1
      ORDER BY p.name
    `,
  },
  monthly_revenue: {
    description:
      "Monthly revenue. Both designs can compute it, but the flat table risks double-counting or inconsistency if facts diverge.",
    flatSql: `
      SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
             SUM(quantity * unit_price)::numeric(12,2) AS revenue
      FROM staging.flat_sales
      WHERE org_id = $1
      GROUP BY 1
      ORDER BY 1
    `,
    normalizedSql: `
      SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
             SUM(oi.quantity * oi.unit_price)::numeric(12,2) AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1
    `,
  },
} as const;

type CompareName = keyof typeof COMPARE_QUERIES;
const compareNames = Object.keys(COMPARE_QUERIES) as [CompareName, ...CompareName[]];

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly greeting for the named person.",
      inputSchema: z.object({
        name: z.string().min(1).describe("The name of the person to greet"),
      }),
    },
    async ({ name }) => ({
      content: [{ type: "text" as const, text: `Hello, ${name}!` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time, optionally in an IANA timezone.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .optional()
          .describe("IANA timezone, for example Asia/Karachi"),
      }),
    },
    async ({ timezone }) => {
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone ?? "UTC",
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
        const where = timezone ? ` in ${timezone}` : " in UTC";
        return {
          content: [
            { type: "text" as const, text: `Current time${where}: ${time}` },
          ],
        };
      } catch {
        return {
          content: [
            {
              type: "text" as const,
              text: `Invalid timezone "${timezone}". Use an IANA timezone like "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.registerTool(
    "describe_schema",
    {
      description:
        "Read-only: describe the normalized sales database schema for the signed-in user's company, including tables, columns, primary keys, and foreign keys. Use when the user asks how the database is designed or what tables/columns exist.",
      inputSchema: z.object({}),
      annotations: {
        title: "Describe schema",
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (_args, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      const sql = getSql();
      const tables = await sql`
        SELECT table_name
        FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'
        ORDER BY table_name
      `;
      const columns = await sql`
        SELECT table_name, column_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY table_name, ordinal_position
      `;
      const constraints = await sql`
        SELECT tc.table_name, tc.constraint_type, tc.constraint_name,
               kcu.column_name,
               ccu.table_name AS foreign_table_name,
               ccu.column_name AS foreign_column_name
        FROM information_schema.table_constraints tc
        LEFT JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
         AND tc.table_schema = kcu.table_schema
        LEFT JOIN information_schema.constraint_column_usage ccu
          ON ccu.constraint_name = tc.constraint_name
         AND ccu.table_schema = tc.table_schema
        WHERE tc.table_schema = 'public'
        ORDER BY tc.table_name, tc.constraint_type, tc.constraint_name
      `;
      const summary = (tables as Array<{ table_name: string }>)
        .map((t) => t.table_name)
        .join(", ");
      return {
        content: [
          {
            type: "text" as const,
            text: `Public tables: ${summary || "(none)"}. See structured content for columns and keys.`,
          },
        ],
        structuredContent: {
          orgId: tenant.tenant.orgId,
          tables,
          columns,
          constraints,
        },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Read-only: answer one of a fixed set of business questions using safe, parameterized SQL scoped to the signed-in user's company. Never accepts SQL from the model. Use for revenue, top products, best customers, and similar sales questions.",
      inputSchema: z.object({
        question: z.enum(queryNames).describe("Which named business question to answer"),
      }),
      annotations: {
        title: "Answer a business question",
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      const entry = NAMED_QUERIES[question];
      const sql = getSql();
      const rows = await sql.query(entry.sql, [tenant.tenant.orgId]);
      return {
        content: [
          {
            type: "text" as const,
            text: `${entry.description}\nRows: ${rows.length}`,
          },
        ],
        structuredContent: {
          orgId: tenant.tenant.orgId,
          question,
          description: entry.description,
          rows,
        },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Read-only: run the same named question against the flat staging.flat_sales table and the normalized 3NF tables, scoped to the signed-in user's company. Use to show anomalies and why normalization matters. Never accepts SQL from the model.",
      inputSchema: z.object({
        question: z.enum(compareNames).describe("Which comparison to run"),
      }),
      annotations: {
        title: "Compare flat vs normalized design",
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }, extra) => {
      const tenant = await tenantFrom(extra);
      if (!tenant.ok) return authErrorResult(tenant.message, tenant.forbidden);
      const entry = COMPARE_QUERIES[question];
      const sql = getSql();
      const [flatRows, normalizedRows] = await Promise.all([
        sql.query(entry.flatSql, [tenant.tenant.orgId]),
        sql.query(entry.normalizedSql, [tenant.tenant.orgId]),
      ]);
      return {
        content: [
          {
            type: "text" as const,
            text: `${entry.description}\nFlat rows: ${flatRows.length}, normalized rows: ${normalizedRows.length}.`,
          },
        ],
        structuredContent: {
          orgId: tenant.tenant.orgId,
          question,
          description: entry.description,
          flat: flatRows,
          normalized: normalizedRows,
        },
      };
    },
  );

  return server;
}

const handler = createMcpHandler(createServer);

const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const token =
      request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    return tenantAls.run({ token }, () =>
      handler.fetch(request, {
        authInfo: {
          token,
          clientId: String(claims?.azp ?? claims?.client_id ?? "unknown"),
          scopes: String(claims?.scope ?? "")
            .split(/\s+/)
            .filter(Boolean),
          expiresAt: typeof claims?.exp === "number" ? claims.exp : undefined,
        },
      }),
    );
  },
  { resource: mcpResource, requiredScopes: ["mcp:read"] },
);

function htmlPage(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

function signInPage(): Response {
  return htmlPage(
    "Sign in",
    `<h1>Stockroom Sales</h1>
   <div id="tabs">
     <button id="tab-signin" class="active">Sign in</button>
     <button id="tab-signup">Create account</button>
   </div>
   <form id="signin">
     <label>Email <input name="email" type="email" required></label><br>
     <label>Password <input name="password" type="password" required></label><br>
     <button type="submit">Sign in</button>
   </form>
   <form id="signup" style="display:none">
     <label>Name <input name="name" type="text" required></label><br>
     <label>Email <input name="email" type="email" required></label><br>
     <label>Password <input name="password" type="password" required minlength="8"></label><br>
     <button type="submit">Create account</button>
   </form>
   <p id="status"></p>
   <script type="module">
     import { createAuthClient } from "https://esm.sh/better-auth@1.7.29/client";
     const client = createAuthClient();
     const params = new URLSearchParams(location.search);
     const callbackURL = params.has("response_type")
       ? "/api/auth/oauth2/authorize" + location.search
       : (params.get("callbackURL") || "/");
     const signinForm = document.getElementById("signin");
     const signupForm = document.getElementById("signup");
     const status = document.getElementById("status");
     document.getElementById("tab-signin").addEventListener("click", () => {
       signinForm.style.display = "block";
       signupForm.style.display = "none";
       status.textContent = "";
     });
     document.getElementById("tab-signup").addEventListener("click", () => {
       signinForm.style.display = "none";
       signupForm.style.display = "block";
       status.textContent = "";
     });
     signinForm.addEventListener("submit", async (event) => {
       event.preventDefault();
       const form = event.currentTarget;
       const result = await client.signIn.email({
         email: form.email.value,
         password: form.password.value,
         callbackURL,
       });
       if (result.error) {
         status.textContent = result.error.message;
       } else {
         window.location.href = callbackURL;
       }
     });
     signupForm.addEventListener("submit", async (event) => {
       event.preventDefault();
       const form = event.currentTarget;
       const result = await client.signUp.email({
         name: form.name.value,
         email: form.email.value,
         password: form.password.value,
         callbackURL,
       });
       if (result.error) {
         status.textContent = result.error.message;
       } else {
         window.location.href = callbackURL;
       }
     });
   </script>`,
  );
}

function consentPage(): Response {
  return htmlPage(
    "Consent",
    `<h1>Authorize this MCP client</h1>
   <p>This client is asking to access your Stockroom sales data.</p>
   <button id="approve">Approve</button>
   <button id="deny">Deny</button>
   <p id="status"></p>
   <script type="module">
     import { createAuthClient } from "https://esm.sh/better-auth@1.7.29/client";
     import { oauthProviderClient } from "https://esm.sh/@better-auth/oauth-provider@1.7.29/client";
     const client = createAuthClient({ plugins: [oauthProviderClient()] });
     async function finish(accept) {
       const result = await client.oauth2.consent({ accept });
       if (result.error) {
         document.getElementById("status").textContent = result.error.message;
         return;
       }
       const target = result.data?.url ?? result.data?.redirectTo;
       if (target) {
         location.href = target;
       } else {
         document.getElementById("status").textContent = "Consent could not be completed. Please try again.";
       }
     }
     document.getElementById("approve").addEventListener("click", () => finish(true));
     document.getElementById("deny").addEventListener("click", () => finish(false));
   </script>`,
  );
}

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);

    if (url.pathname === "/migrate") {
      const secret = appEnv().MIGRATE_SECRET || appEnv().BETTER_AUTH_SECRET;
      if (request.headers.get("Authorization") !== `Bearer ${secret}`) {
        return new Response("Unauthorized", { status: 401 });
      }
      const result = await runMigrations();
      return Response.json({ ok: true, ...result });
    }

    if (url.pathname === "/sign-in") return signInPage();
    if (url.pathname === "/consent") return consentPage();
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
    if (url.pathname === "/") {
      return new Response("Stockroom Sales MCP server. Connect via /mcp", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    if (url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/")) {
      return auth.handler(request);
    }
    if (url.pathname === "/.well-known" || url.pathname.startsWith("/.well-known/")) {
      const res = await auth.handler(request);
      if (res.status !== 404) return res;
      // Some MCP clients look for OAuth metadata at root; Better Auth serves it under /api/auth.
      if (
        url.pathname === "/.well-known/oauth-authorization-server" ||
        url.pathname === "/.well-known/openid-configuration"
      ) {
        const rewritten = new URL(request.url);
        rewritten.pathname = `/api/auth${url.pathname}`;
        return auth.handler(new Request(rewritten.toString(), request));
      }
      return res;
    }

    return protectedMcp(request);
  },
} satisfies ExportedHandler<Env>;
