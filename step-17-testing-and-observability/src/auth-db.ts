// Step 14 (Neon migration): authentication and membership storage on the
// dedicated Neon PostgreSQL database instead of Cloudflare D1.
//
// Workers cannot reuse a database connection across requests, so this uses
// Neon's stateless HTTP driver instead of a pooled WebSocket connection:
//   - authPool(): least-privilege connector role for runtime queries.
//   - ownerPool(): the database owner, used only by /migrate to create Better
//     Auth tables and grant runtime privileges.
// Connection strings come from secrets, never from source.
import { env } from "cloudflare:workers";
import { neon } from "@neondatabase/serverless";

type DbEnv = {
  DATABASE_URL?: string;
  CONNECTOR_DATABASE_URL?: string;
  [key: string]: unknown;
};

function dbEnv(): DbEnv {
  return env as unknown as DbEnv;
}

type QueryResult = { command: string; rowCount: number; rows: Array<Record<string, unknown>> };

type HttpClient = {
  // Non-zero so Kysely does not run `select pg_backend_pid()`.
  processID: number;
  query: (text: string, values?: unknown[]) => Promise<QueryResult>;
  release: () => void;
};

// The pg-compatible surface Kysely's PostgresDialect actually uses.
export type NeonHttpPool = {
  connect: () => Promise<HttpClient>;
  query: (text: string, values?: unknown[]) => Promise<QueryResult>;
};

function httpPoolFor(connectionString: string): NeonHttpPool {
  const sql = neon(connectionString);
  const run = async (text: string, values: unknown[] = []): Promise<QueryResult> => {
    const rows = (await sql.query(text, values)) as Array<Record<string, unknown>>;
    const command = text.trim().split(/\s+/)[0]?.toUpperCase() ?? "";
    return { command, rowCount: rows.length, rows };
  };
  return {
    query: run,
    connect: async () => ({ processID: 1, query: run, release: () => {} }),
  };
}

let runtimePool: NeonHttpPool | null = null;
let ownerPoolInstance: NeonHttpPool | null = null;

export function authPool(): NeonHttpPool {
  if (!runtimePool) {
    const url = dbEnv().CONNECTOR_DATABASE_URL || dbEnv().DATABASE_URL;
    if (!url) throw new Error("Auth database connection is not configured");
    runtimePool = httpPoolFor(url);
  }
  return runtimePool;
}

export function ownerPool(): NeonHttpPool {
  if (!ownerPoolInstance) {
    const url = dbEnv().DATABASE_URL || dbEnv().CONNECTOR_DATABASE_URL;
    if (!url) throw new Error("Migration database connection is not configured");
    ownerPoolInstance = httpPoolFor(url);
  }
  return ownerPoolInstance;
}

// Better Auth's Postgres tables keep its camelCase field names as quoted
// identifiers ("organizationId", "userId", ...), so raw SQL must quote them.
export async function authQuery<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await authPool().query(sql, params);
  return res.rows as T[];
}

export async function ownerQuery<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await ownerPool().query(sql, params);
  return res.rows as T[];
}

export async function findMemberRole(orgId: string, userId: string): Promise<{ role: string } | null> {
  const rows = await authQuery<{ role: string }>(
    `SELECT role FROM member WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1`,
    [orgId, userId],
  );
  return rows[0] ?? null;
}

export async function findOrganizationName(orgId: string): Promise<{ name: string } | null> {
  const rows = await authQuery<{ name: string }>(`SELECT name FROM organization WHERE id = $1`, [orgId]);
  return rows[0] ?? null;
}

export async function findActiveOrganizationId(userId: string): Promise<string | null> {
  const rows = await authQuery<{ activeOrganizationId: string | null }>(
    `SELECT "activeOrganizationId" FROM "user" WHERE id = $1`,
    [userId],
  );
  return rows[0]?.activeOrganizationId ?? null;
}

export async function findFirstOrganizationId(userId: string): Promise<string | null> {
  const rows = await authQuery<{ organizationId: string }>(
    `SELECT "organizationId" FROM member WHERE "userId" = $1 ORDER BY "createdAt" ASC LIMIT 1`,
    [userId],
  );
  return rows[0]?.organizationId ?? null;
}

export async function listUserCompanies(userId: string): Promise<Array<{ orgId: string; role: string; name: string; slug: string }>> {
  return authQuery(
    `SELECT m."organizationId" AS "orgId", m.role, o.name, o.slug
     FROM member m JOIN organization o ON o.id = m."organizationId"
     WHERE m."userId" = $1 ORDER BY o."createdAt" ASC`,
    [userId],
  );
}
