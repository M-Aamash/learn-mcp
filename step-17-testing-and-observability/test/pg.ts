// Test helpers for the Neon-backed auth database (Step 14 replaced D1).
import { authQuery, ownerQuery } from "../src/auth-db";

export { authQuery, ownerQuery };

export async function firstRow<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  const rows = await authQuery<T>(sql, params);
  return rows[0];
}
