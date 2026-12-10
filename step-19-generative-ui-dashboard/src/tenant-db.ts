// Shared tenant-to-database routing used by the MCP tools and the report Workflow.
// Keeping it in one module means a Workflow step and a tool open Neon the same way:
// one transaction, app.tenant_id set locally, row-level security enforced.
import { env } from "cloudflare:workers";
import { Pool, neonConfig } from "@neondatabase/serverless";
import type { PoolClient } from "@neondatabase/serverless";
import type { TenantContext, TenantTier } from "./tenant";
import { authPool, ownerPool } from "./auth-db";
import { withSpan } from "./observability";

// Workers runtime: use fetch/WebSocket transport for Neon (no Hyperdrive required).
neonConfig.poolQueryViaFetch = true;

type HyperdriveBinding = { connectionString: string };

export type TenantDbEnv = {
  HYPERDRIVE?: HyperdriveBinding;
  DATABASE_URL?: string;
  CONNECTOR_DATABASE_URL?: string;
  ENTERPRISE_DATABASE_URL?: string;
  ENTERPRISE_CONNECTOR_DATABASE_URL?: string;
  [key: string]: unknown;
};

export type TenantRecord = { org_id: string; tier: TenantTier; database_binding: string | null };

function dbEnv(): TenantDbEnv {
  return env as unknown as TenantDbEnv;
}

// Tenants metadata now lives in the same Neon database as authentication.
// Only the owner (during /migrate) may create it; runtime reads with the connector.
export async function ensureTenantsTable(): Promise<void> {
  await ownerPool().query(
    `CREATE TABLE IF NOT EXISTS tenants (
      org_id text PRIMARY KEY,
      tier text NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared','enterprise')),
      database_binding text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`,
  );
  await ownerPool().query(`GRANT SELECT, INSERT, UPDATE, DELETE ON tenants TO step06_connector`);
}

export async function getTenantRecord(orgId: string): Promise<TenantRecord> {
  const res = await authPool().query(
    `SELECT org_id, tier, database_binding FROM tenants WHERE org_id = $1`,
    [orgId],
  );
  const row = res.rows[0] as TenantRecord | undefined;
  if (row) return row;
  // Default: shared tier
  return { org_id: orgId, tier: "shared", database_binding: null };
}

export function resolveConnectionString(record: TenantRecord): string {
  const e = dbEnv();
  if (record.tier === "enterprise") {
    const bindingName = record.database_binding;
    if (bindingName) {
      const bound = e[bindingName] as HyperdriveBinding | string | undefined;
      if (typeof bound === "string" && bound) return bound;
      if (bound && typeof bound === "object" && "connectionString" in bound && bound.connectionString) {
        return bound.connectionString;
      }
    }
    const enterprise = e.ENTERPRISE_CONNECTOR_DATABASE_URL || e.ENTERPRISE_DATABASE_URL;
    if (enterprise) return enterprise;
    throw new Error(`Enterprise tenant ${record.org_id} has no dedicated database configured; refusing shared fallback.`);
  }
  const shared = e.CONNECTOR_DATABASE_URL || e.HYPERDRIVE?.connectionString || e.DATABASE_URL;
  if (!shared) throw new Error("Shared database connection is not configured");
  return shared;
}

export function getPoolForTenant(record: TenantRecord): Pool {
  const connectionString = resolveConnectionString(record);
  return new Pool({ connectionString, max: 5 });
}

// All DB access goes through forTenant: resolve tier/router, open transaction, set tenant, run, commit.
// set_config(..., true) is local to the transaction, so pooled connections never leak tenant.
export async function forTenant<T>(
  tenant: Pick<TenantContext, "orgId">,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return withSpan("db.tenant", async () => {
  const record = await getTenantRecord(tenant.orgId);
  const pool = getPoolForTenant(record);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
    try {
      await pool.end();
    } catch {
      // ignore pool end failure
    }
  }
  });
}

