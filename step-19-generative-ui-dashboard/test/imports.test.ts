import { env, SELF } from "cloudflare:test";
import { SignJWT, importJWK } from "jose";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index";
import { IMPORT_BATCH_SIZE, parseImportCsv, type ImportMessage } from "../src/imports";
import { authQuery, firstRow } from "./pg";

neonConfig.poolQueryViaFetch = true;

type JsonRpc = { result?: any; error?: any };
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "step12-imports-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const MCP_URL = "http://localhost/mcp";
const RESOURCE = "http://localhost:8787/mcp";
const ISSUER = "http://localhost:8787/api/auth";

let privateKey: CryptoKey | Uint8Array;
let keyAlg = "EdDSA";
let keyId: string | undefined;

async function rpc(method: string, params: Record<string, unknown>, id: number, name?: string, token?: string) {
  const headers: Record<string, string> = {
    "content-type": "application/json", accept: "application/json, text/event-stream",
    host: "localhost", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method,
  };
  const mcpName = name ?? (method === "tools/call" && typeof params.name === "string" ? (params.name as string) : undefined);
  if (mcpName) headers["Mcp-Name"] = mcpName;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await SELF.fetch(MCP_URL, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } }) });
  return { status: res.status, body: ((await res.json().catch(() => null)) as JsonRpc | null) ?? {} };
}
function callTool(name: string, args: Record<string, unknown>, id: number, token?: string) {
  return rpc("tools/call", { name, arguments: args }, id, name, token);
}
async function loadSigningKey() {
  await SELF.fetch("http://localhost/api/auth/jwks", { method: "GET" });
  const row = await firstRow<{ id: string; privateKey: string; alg: string | null }>('SELECT id, "privateKey", alg FROM jwks LIMIT 1');
  if (!row) throw new Error("no jwks");
  const jwk = JSON.parse(row.privateKey) as Record<string, unknown>;
  keyAlg = (row.alg ?? (jwk.alg as string) ?? "EdDSA"); keyId = row.id; privateKey = await importJWK(jwk, keyAlg);
}
async function mintToken(userId: string, orgId: string) {
  return new SignJWT({ sub: userId, orgId, scope: "openid profile offline_access mcp:read mcp:write", aud: RESOURCE, azp: "https://mcp-client.example", iss: ISSUER })
    .setProtectedHeader({ alg: keyAlg, kid: keyId }).setIssuedAt().setExpirationTime("1h").sign(privateKey);
}
async function signUp(email: string) {
  const res = await SELF.fetch("http://localhost/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "T", email, password: "password123" }) });
  const body = (await res.json().catch(() => null)) as { user?: { id: string } } | null;
  const userId = body?.user?.id; if (!userId) throw new Error("signup failed");
  const member = await firstRow<{ organizationId: string; role: string }>('SELECT "organizationId", role FROM member WHERE "userId"=$1 LIMIT 1', [userId]);
  if (!member) throw new Error("no member");
  return { userId, orgId: member.organizationId, role: member.role };
}
function ownerPool() { const url = (env as any).DATABASE_URL; if (!url) throw new Error("DATABASE_URL missing"); return new Pool({ connectionString: url, max: 2 }); }

// Minimal MessageBatch for calling the Worker's queue handler directly.
function makeBatch(bodies: unknown[]) {
  const acked: number[] = [];
  const retried: number[] = [];
  const messages = bodies.map((body, i) => ({
    id: `msg-${i}`, timestamp: new Date(), body, attempts: 1,
    ack: () => acked.push(i),
    retry: () => retried.push(i),
  }));
  return { batch: { queue: "order-imports", messages } as unknown as MessageBatch<any>, acked, retried };
}
async function runQueue(bodies: unknown[]) {
  const { batch, acked, retried } = makeBatch(bodies);
  await worker.queue(batch, env, {} as ExecutionContext);
  return { acked, retried };
}

function csvRows(csv: string, importId: string, orgId: string, userId: string, requestId: string, batchIndex = 0): ImportMessage[] {
  const parsed = parseImportCsv(csv);
  if (!parsed.ok) throw new Error(parsed.error);
  const messages: ImportMessage[] = [];
  for (let i = 0; i < parsed.parsed.rows.length; i += IMPORT_BATCH_SIZE) {
    const slice = parsed.parsed.rows.slice(i, i + IMPORT_BATCH_SIZE);
    messages.push({
      importId, batchIndex: batchIndex + messages.length, orgId, userId, requestId,
      rows: slice.map((r) => ({ rowNumber: r.rowNumber, raw: r.raw })),
    });
  }
  return messages;
}

const IMPORTS_DDL = [
  `CREATE TABLE IF NOT EXISTS imports (
    org_id text NOT NULL, import_id text NOT NULL, user_id text NOT NULL,
    status text NOT NULL DEFAULT 'queued', rows_total integer NOT NULL DEFAULT 0,
    rows_done integer NOT NULL DEFAULT 0, rows_failed integer NOT NULL DEFAULT 0,
    reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, import_id))`,
  `CREATE TABLE IF NOT EXISTS import_rows (
    org_id text NOT NULL, import_id text NOT NULL, row_number integer NOT NULL,
    status text NOT NULL DEFAULT 'pending', order_id text, reason text,
    PRIMARY KEY (org_id, import_id, row_number),
    FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id))`,
  `ALTER TABLE imports ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE imports FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_imports ON imports`,
  `CREATE POLICY tenant_isolation_imports ON imports FOR ALL TO step06_connector
     USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true))`,
  `ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY`,
  `ALTER TABLE import_rows FORCE ROW LEVEL SECURITY`,
  `DROP POLICY IF EXISTS tenant_isolation_import_rows ON import_rows`,
  `CREATE POLICY tenant_isolation_import_rows ON import_rows FOR ALL TO step06_connector
     USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true))`,
];

describe("Step 12 Queues: bulk order imports", () => {
  const sfx = Date.now().toString().slice(-7);
  let orgA = "", orgB = "", orgC = "", userA = "", userB = "", userC = "", tokenA = "", tokenB = "", tokenC = "";
  const custA = `CUA-${sfx}`;
  const custB = `CUB-${sfx}`;
  const prodA = `PA-${sfx}`;
  const prodB = `PB-${sfx}`;
  const catA = `cat-${sfx}`;

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    await loadSigningKey();
    const a = await signUp(`qa-${sfx}@example.com`);
    const b = await signUp(`qb-${sfx}@example.com`);
    const c = await signUp(`qc-${sfx}@example.com`);
    orgA = a.orgId; orgB = b.orgId; orgC = c.orgId;
    userA = a.userId; userB = b.userId; userC = c.userId;
    tokenA = await mintToken(userA, orgA);
    tokenB = await mintToken(userB, orgB);
    tokenC = await mintToken(userC, orgC);

    const pool = ownerPool();
    const client = await pool.connect();
    try {
      for (const statement of IMPORTS_DDL) await client.query(statement);
      await client.query("BEGIN");
      await client.query(`INSERT INTO categories (org_id,category_id,name) VALUES ($1,$2,'Gadgets') ON CONFLICT DO NOTHING`, [orgA, catA]);
      await client.query(`INSERT INTO categories (org_id,category_id,name) VALUES ($1,$2,'Gadgets') ON CONFLICT DO NOTHING`, [orgB, catA]);
      await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ($1,$2,'A Customer',$3,'Test City') ON CONFLICT DO NOTHING`, [orgA, custA, `ca-${sfx}@example.com`]);
      await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ($1,$2,'B Customer',$3,'Test City') ON CONFLICT DO NOTHING`, [orgB, custB, `cb-${sfx}@example.com`]);
      await client.query(`INSERT INTO products (org_id,product_id,name,category_id,catalog_price) VALUES ($1,$2,'A Widget',$3,10.00) ON CONFLICT DO NOTHING`, [orgA, prodA, catA]);
      await client.query(`INSERT INTO products (org_id,product_id,name,category_id,catalog_price) VALUES ($1,$2,'B Widget',$3,20.00) ON CONFLICT DO NOTHING`, [orgB, prodB, catA]);
      await client.query("COMMIT");
    } finally { client.release(); await pool.end(); }
  }, 120000);

  it("producer binding exists and the tool rejects a bad CSV header", async () => {
    expect(env.ORDER_IMPORTS).toBeTruthy();
    const res = await callTool("bulk_import_orders", { csv: "a,b,c\n1,2,3" }, 1, tokenA);
    expect(res.body.result?.isError).toBe(true);
    expect(JSON.stringify(res.body.result)).toContain("Invalid CSV header");
  });

  it("tool records the import, queues batches and returns an import ID", async () => {
    const csv = `order_id,customer_id,order_date,product_id,quantity\nQ-${sfx}-01,${custA},2026-12-01,${prodA},2\nQ-${sfx}-02,${custA},2026-12-02,${prodA},1`;
    const res = await callTool("bulk_import_orders", { csv }, 2, tokenA);
    expect(res.body.result?.isError).toBeFalsy();
    const sc = res.body.result?.structuredContent;
    expect(sc.import_id).toMatch(/^imp-/);
    expect(sc.rows_total).toBe(2);
    expect(sc.batches).toBe(1);

    const pool = ownerPool();
    const client = await pool.connect();
    try {
      const imp = await client.query(`SELECT status, rows_total FROM imports WHERE org_id=$1 AND import_id=$2`, [orgA, sc.import_id]);
      expect(imp.rows[0].status).toBe("queued");
      expect(imp.rows[0].rows_total).toBe(2);
    } finally { client.release(); await pool.end(); }
  });

  it("consumer imports rows idempotently (a retried message creates no duplicates)", async () => {
    const importId = `imp-test-idem-${sfx}`;
    const csv = `order_id,customer_id,order_date,product_id,quantity\nIDEM-${sfx}-01,${custA},2026-12-03,${prodA},3\nIDEM-${sfx}-02,${custA},2026-12-03,${prodA},1`;
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO imports (org_id, import_id, user_id, status, rows_total) VALUES ($1,$2,$3,'queued',2)`, [orgA, importId, userA]);
    } finally { client.release(); await pool.end(); }
    const messages = csvRows(csv, importId, orgA, userA, `req-${sfx}`);

    const first = await runQueue([messages[0]]);
    expect(first.acked).toEqual([0]);
    expect(first.retried).toEqual([]);
    // Same message again: at-least-once delivery must not duplicate anything.
    const second = await runQueue([messages[0]]);
    expect(second.acked).toEqual([0]);

    const pool2 = ownerPool();
    const client2 = await pool2.connect();
    try {
      const orders = await client2.query(`SELECT count(*)::int AS n FROM orders WHERE org_id=$1 AND order_id LIKE $2`, [orgA, `IDEM-${sfx}-%`]);
      expect(orders.rows[0].n).toBe(2);
      const imp = await client2.query(`SELECT status, rows_done, rows_failed FROM imports WHERE org_id=$1 AND import_id=$2`, [orgA, importId]);
      expect(imp.rows[0]).toEqual({ status: "completed", rows_done: 2, rows_failed: 0 });
      const rows = await client2.query(`SELECT status FROM import_rows WHERE org_id=$1 AND import_id=$2 ORDER BY row_number`, [orgA, importId]);
      expect(rows.rows.map((r: { status: string }) => r.status)).toEqual(["done", "done"]);
    } finally { client2.release(); await pool2.end(); }
    const status = await callTool("get_import_status", { import_id: importId }, 9, tokenA);
    const imp = status.body.result?.structuredContent?.imports?.[0];
    expect(imp.status).toBe("completed");
    expect(imp.finished).toBe(true);
    expect(imp.rows_done).toBe(2);
    expect(imp.rows_failed).toBe(0);
    expect(imp.failures).toEqual([]);
  });

  it("concurrent duplicate messages do not bypass idempotency", async () => {
    const importId = `imp-test-conc-${sfx}`;
    const csv = `order_id,customer_id,order_date,product_id,quantity\nCONC-${sfx}-01,${custA},2026-12-04,${prodA},2`;
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO imports (org_id, import_id, user_id, status, rows_total) VALUES ($1,$2,$3,'queued',1)`, [orgA, importId, userA]);
    } finally { client.release(); await pool.end(); }
    const msg = csvRows(csv, importId, orgA, userA, `req-conc-${sfx}`)[0];
    const results = await Promise.all([runQueue([msg]), runQueue([msg])]);
    expect(results.every((r) => r.acked.length === 1 && r.retried.length === 0)).toBe(true);

    const pool2 = ownerPool();
    const client2 = await pool2.connect();
    try {
      const items = await client2.query(`SELECT count(*)::int AS n FROM order_items WHERE org_id=$1 AND order_id=$2`, [orgA, `CONC-${sfx}-01`]);
      expect(items.rows[0].n).toBe(1);
      const imp = await client2.query(`SELECT rows_done FROM imports WHERE org_id=$1 AND import_id=$2`, [orgA, importId]);
      expect(imp.rows[0].rows_done).toBe(1);
    } finally { client2.release(); await pool2.end(); }
  });

  it("failed rows are recorded with reasons and the import completes with errors", async () => {
    const importId = `imp-test-fail-${sfx}`;
    const csv = [
      `order_id,customer_id,order_date,product_id,quantity`,
      `FAIL-${sfx}-01,NO-SUCH-CUSTOMER,2026-12-05,${prodA},1`,
      `FAIL-${sfx}-02,${custA},2026-12-05,NO-SUCH-PRODUCT,1`,
      `FAIL-${sfx}-03,${custA},2026-12-05,${prodA},2`,
      `FAIL-${sfx}-03,${custA},2026-12-05,${prodA},1`,
    ].join("\n");
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO imports (org_id, import_id, user_id, status, rows_total) VALUES ($1,$2,$3,'queued',4)`, [orgA, importId, userA]);
    } finally { client.release(); await pool.end(); }
    const msg = csvRows(csv, importId, orgA, userA, `req-fail-${sfx}`)[0];
    const res = await runQueue([msg]);
    expect(res.acked).toEqual([0]);

    const pool2 = ownerPool();
    const client2 = await pool2.connect();
    try {
      const imp = await client2.query(`SELECT status, rows_done, rows_failed FROM imports WHERE org_id=$1 AND import_id=$2`, [orgA, importId]);
      expect(imp.rows[0]).toEqual({ status: "completed_with_errors", rows_done: 1, rows_failed: 3 });
      const failed = await client2.query(`SELECT row_number, reason FROM import_rows WHERE org_id=$1 AND import_id=$2 AND status='failed' ORDER BY row_number`, [orgA, importId]);
      expect(failed.rows.length).toBe(3);
      expect(failed.rows[0].reason).toContain("Unknown customer_id");
      expect(failed.rows[1].reason).toContain("Unknown product_id");
      expect(failed.rows[2].reason).toContain("already appears");
    } finally { client2.release(); await pool2.end(); }

    // Background failures must be reported per row through the status tool too.
    const status = await callTool("get_import_status", { import_id: importId }, 12, tokenA);
    const imp = status.body.result?.structuredContent?.imports?.[0];
    expect(imp.status).toBe("completed_with_errors");
    expect(imp.finished).toBe(true);
    expect(imp.rows_total).toBe(4);
    expect(imp.rows_done).toBe(1);
    expect(imp.rows_failed).toBe(3);
    expect(imp.failures.map((f: { row_number: number }) => f.row_number)).toEqual([1, 2, 4]);
    expect(imp.failures[0].reason).toContain("Unknown customer_id");
    expect(imp.failures[1].reason).toContain("Unknown product_id");
    expect(imp.failures[2].reason).toContain("already appears");
    expect(imp.failures_truncated).toBe(false);
  });

  it("tool returns immediate per-row validation failures with reasons", async () => {
    const csv = [
      `order_id,customer_id,order_date,product_id,quantity`,
      `BAD-${sfx}-01,${custA},not-a-date,${prodA},1`,
      `BAD-${sfx}-02,${custA},2026-12-06,${prodA},0`,
      `OK-${sfx}-01,${custA},2026-12-06,${prodA},1`,
    ].join("\n");
    const res = await callTool("bulk_import_orders", { csv }, 13, tokenA);
    expect(res.body.result?.isError).toBeFalsy();
    const sc = res.body.result?.structuredContent;
    expect(sc.rows_total).toBe(3);
    expect(sc.rows_failed_validation).toBe(2);
    expect(sc.failures).toEqual([
      { row_number: 1, reason: "order_date must be a real date in YYYY-MM-DD form." },
      { row_number: 2, reason: "quantity must be a whole number from 1 to 10000." },
    ]);

    // The same failures are persisted for later status checks.
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      const rows = await client.query(`SELECT row_number, reason FROM import_rows WHERE org_id=$1 AND import_id=$2 ORDER BY row_number`, [orgA, sc.import_id]);
      expect(rows.rows.map((r: { row_number: number }) => r.row_number)).toEqual([1, 2]);
    } finally { client.release(); await pool.end(); }
    const status = await callTool("get_import_status", { import_id: sc.import_id }, 14, tokenA);
    const imp = status.body.result?.structuredContent?.imports?.[0];
    expect(imp.failures.length).toBe(2);
    expect(imp.failures[0].reason).toBe("order_date must be a real date in YYYY-MM-DD form.");
  });

  it("retries do not duplicate or lose failure details", async () => {
    const importId = `imp-test-retry-${sfx}`;
    const csv = [
      `order_id,customer_id,order_date,product_id,quantity`,
      `RETRY-${sfx}-01,NO-SUCH-CUSTOMER,2026-12-07,${prodA},1`,
      `RETRY-${sfx}-02,${custA},2026-12-07,${prodA},1`,
    ].join("\n");
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO imports (org_id, import_id, user_id, status, rows_total) VALUES ($1,$2,$3,'queued',2)`, [orgA, importId, userA]);
    } finally { client.release(); await pool.end(); }
    const msg = csvRows(csv, importId, orgA, userA, `req-retry-${sfx}`)[0];
    // At-least-once delivery: the same message arrives twice.
    expect((await runQueue([msg])).acked).toEqual([0]);
    expect((await runQueue([msg])).acked).toEqual([0]);

    const pool2 = ownerPool();
    const client2 = await pool2.connect();
    try {
      const imp = await client2.query(`SELECT rows_done, rows_failed FROM imports WHERE org_id=$1 AND import_id=$2`, [orgA, importId]);
      expect(imp.rows[0]).toEqual({ rows_done: 1, rows_failed: 1 });
      const rows = await client2.query(`SELECT row_number, status, reason FROM import_rows WHERE org_id=$1 AND import_id=$2 ORDER BY row_number`, [orgA, importId]);
      expect(rows.rows.length).toBe(2);
      expect(rows.rows[0].status).toBe("failed");
      expect(rows.rows[0].reason).toContain("Unknown customer_id");
      expect(rows.rows[1].status).toBe("done");
    } finally { client2.release(); await pool2.end(); }
    const status = await callTool("get_import_status", { import_id: importId }, 15, tokenA);
    const imp = status.body.result?.structuredContent?.imports?.[0];
    expect(imp.failures.length).toBe(1);
    expect(imp.failures[0].row_number).toBe(1);
    expect(imp.rows_failed).toBe(1);
  });

  it("another company cannot read a real import ID", async () => {
    const csv = `order_id,customer_id,order_date,product_id,quantity\nISO2-${sfx}-01,${custA},2026-12-08,${prodA},1`;
    const created = await callTool("bulk_import_orders", { csv }, 16, tokenA);
    const importId = created.body.result?.structuredContent?.import_id;
    expect(importId).toMatch(/^imp-/);
    const mine = await callTool("get_import_status", { import_id: importId }, 17, tokenA);
    expect(mine.body.result?.structuredContent?.imports?.[0]?.import_id).toBe(importId);
    const other = await callTool("get_import_status", { import_id: importId }, 18, tokenB);
    expect(other.body.result?.structuredContent?.imports).toEqual([]);
  });

  it("get_import_status shows only the caller's imports", async () => {
    const importId = `imp-test-status-${sfx}`;
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO imports (org_id, import_id, user_id, status, rows_total, rows_done) VALUES ($1,$2,$3,'completed',1,1)`, [orgA, importId, userA]);
    } finally { client.release(); await pool.end(); }
    const mine = await callTool("get_import_status", { import_id: importId }, 10, tokenA);
    expect(mine.body.result?.structuredContent?.imports?.[0]?.import_id).toBe(importId);
    const other = await callTool("get_import_status", { import_id: importId }, 11, tokenB);
    expect(other.body.result?.structuredContent?.imports).toEqual([]);
  });

  it("tenant isolation: a message with a foreign org envelope writes nothing", async () => {
    const importId = `imp-test-iso-${sfx}`;
    const csv = `order_id,customer_id,order_date,product_id,quantity\nISO-${sfx}-01,${custA},2026-12-06,${prodA},1`;
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO imports (org_id, import_id, user_id, status, rows_total) VALUES ($1,$2,$3,'queued',1)`, [orgA, importId, userA]);
    } finally { client.release(); await pool.end(); }
    // Envelope claims org B (where the import does not exist) and user B.
    const msg = csvRows(csv, importId, orgB, userB, `req-iso-${sfx}`)[0];
    const res = await runQueue([msg]);
    expect(res.acked).toEqual([0]);

    const pool2 = ownerPool();
    const client2 = await pool2.connect();
    try {
      const orders = await client2.query(`SELECT count(*)::int AS n FROM orders WHERE order_id=$1`, [`ISO-${sfx}-01`]);
      expect(orders.rows[0].n).toBe(0);
      const imp = await client2.query(`SELECT status, rows_done FROM imports WHERE org_id=$1 AND import_id=$2`, [orgA, importId]);
      expect(imp.rows[0]).toEqual({ status: "queued", rows_done: 0 });
    } finally { client2.release(); await pool2.end(); }
  });

  it("authority at run time: a removed user's remaining batches are refused", async () => {
    const importId = `imp-test-rem-${sfx}`;
    const pool = ownerPool();
    const client = await pool.connect();
    try {
      await client.query(`INSERT INTO imports (org_id, import_id, user_id, status, rows_total) VALUES ($1,$2,$3,'queued',2)`, [orgC, importId, userC]);
      await client.query(`INSERT INTO categories (org_id,category_id,name) VALUES ($1,$2,'Gadgets') ON CONFLICT DO NOTHING`, [orgC, catA]);
      await client.query(`INSERT INTO customers (org_id,customer_id,name,email,city) VALUES ($1,$2,'C Customer',$3,'Test City') ON CONFLICT DO NOTHING`, [orgC, `CUC-${sfx}`, `cc-${sfx}@example.com`]);
      await client.query(`INSERT INTO products (org_id,product_id,name,category_id,catalog_price) VALUES ($1,$2,'C Widget',$3,30.00) ON CONFLICT DO NOTHING`, [orgC, `PC-${sfx}`, catA]);
    } finally { client.release(); await pool.end(); }
    const csv = `order_id,customer_id,order_date,product_id,quantity\nREM-${sfx}-01,CUC-${sfx},2026-12-07,PC-${sfx},1\nREM-${sfx}-02,CUC-${sfx},2026-12-07,PC-${sfx},1`;
    const base = csvRows(csv, importId, orgC, userC, `req-rem-${sfx}`)[0];
    // Split into two messages so the second arrives after the membership change.
    const messages = [
      { ...base, batchIndex: 0, rows: [base.rows[0]] },
      { ...base, batchIndex: 1, rows: [base.rows[1]] },
    ];
    // Process the first batch while the user is still a member.
    const first = await runQueue([messages[0]]);
    expect(first.acked).toEqual([0]);
    // Remove membership, then the remaining batch must be refused, not written.
    await authQuery(`DELETE FROM member WHERE "userId" = $1 AND "organizationId" = $2`, [userC, orgC]);
    const second = await runQueue([messages[1]]);
    expect(second.acked).toEqual([0]);
    const pool2 = ownerPool();
    const client2 = await pool2.connect();
    try {
      const imp = await client2.query(`SELECT status, reason FROM imports WHERE org_id=$1 AND import_id=$2`, [orgC, importId]);
      expect(imp.rows[0].status).toBe("refused");
      expect(imp.rows[0].reason).toContain("no longer a member");
      const orders = await client2.query(`SELECT order_id FROM orders WHERE org_id=$1 AND order_id LIKE $2 ORDER BY order_id`, [orgC, `REM-${sfx}-%`]);
      // Only the batch processed before the removal was written; the later batch was refused.
      expect(orders.rows.map((r: { order_id: string }) => r.order_id)).toEqual([`REM-${sfx}-01`]);
    } finally { client2.release(); await pool2.end(); }
  });

  it("malformed messages are acknowledged, not retried", async () => {
    const res = await runQueue([{ not: "an import message" }]);
    expect(res.acked).toEqual([0]);
    expect(res.retried).toEqual([]);
  });
});



