-- 014: Audit log (Step 16)
-- Additive only: one table, one index, grants and a forced tenant RLS policy.
-- Rows carry who called which tool and the result, never arguments or secrets.

CREATE TABLE IF NOT EXISTS audit_log (
  id         bigserial PRIMARY KEY,
  org_id     text NOT NULL,
  user_id    text,
  tool       text NOT NULL,
  result     text NOT NULL,
  detail     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (result IN ('ok', 'error', 'forbidden', 'refused'))
);

CREATE INDEX IF NOT EXISTS audit_log_org_created_idx
  ON audit_log (org_id, created_at DESC);

GRANT SELECT, INSERT ON audit_log TO step06_connector;
GRANT USAGE, SELECT ON SEQUENCE audit_log_id_seq TO step06_connector;

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_audit_log ON audit_log;
CREATE POLICY tenant_isolation_audit_log ON audit_log
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
