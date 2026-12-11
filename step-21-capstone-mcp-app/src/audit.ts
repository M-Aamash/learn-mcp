// Step 16: audit log of consequential tool calls.
// Records who called which tool, when and the result. Never records arguments,
// secrets or personal data.
export type AuditClient = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export type AuditResult = "ok" | "error" | "forbidden" | "refused";

export type AuditEntry = {
  orgId: string;
  userId?: string | null;
  tool: string;
  result: AuditResult;
  // Short, non-sensitive context (for example an order ID or an error code).
  detail?: string | null;
};

export async function writeAudit(client: AuditClient, entry: AuditEntry): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (org_id, user_id, tool, result, detail) VALUES ($1, $2, $3, $4, $5)`,
    [entry.orgId, entry.userId ?? null, entry.tool.slice(0, 100), entry.result, entry.detail?.slice(0, 200) ?? null],
  );
}
