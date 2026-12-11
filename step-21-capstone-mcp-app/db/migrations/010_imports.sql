-- 010: Background order imports (Step 12)
-- Additive only: new tables, indexes, grants and tenant RLS policies.
-- The queue consumer writes through the tenant router with app.tenant_id set per
-- transaction, so these policies keep each company's imports isolated.

CREATE TABLE IF NOT EXISTS imports (
  org_id     text NOT NULL,
  import_id  text NOT NULL,
  user_id    text NOT NULL,
  status     text NOT NULL DEFAULT 'queued',
  rows_total integer NOT NULL DEFAULT 0,
  rows_done  integer NOT NULL DEFAULT 0,
  rows_failed integer NOT NULL DEFAULT 0,
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id),
  CHECK (status IN ('queued', 'processing', 'completed', 'completed_with_errors', 'refused', 'failed')),
  CHECK (rows_total >= 0 AND rows_done >= 0 AND rows_failed >= 0)
);

CREATE INDEX IF NOT EXISTS imports_org_user_created_idx
  ON imports (org_id, user_id, created_at DESC);

-- One row per CSV line: the unique key is what makes a retried queue message safe.
CREATE TABLE IF NOT EXISTS import_rows (
  org_id      text NOT NULL,
  import_id   text NOT NULL,
  row_number  integer NOT NULL,
  status      text NOT NULL DEFAULT 'pending',
  order_id    text,
  reason      text,
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  CHECK (status IN ('pending', 'done', 'failed')),
  CHECK (row_number > 0)
);

CREATE INDEX IF NOT EXISTS import_rows_status_idx
  ON import_rows (org_id, import_id, status);

GRANT SELECT, INSERT, UPDATE, DELETE ON imports TO step06_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON import_rows TO step06_connector;

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_imports ON imports;
CREATE POLICY tenant_isolation_imports ON imports
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_import_rows ON import_rows;
CREATE POLICY tenant_isolation_import_rows ON import_rows
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
