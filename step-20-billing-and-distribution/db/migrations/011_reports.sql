-- 011: Year-end sales reports (Step 13)
-- Additive only: one table, an index, grants and a forced tenant RLS policy.
-- The Workflow and the tools always write with app.tenant_id set per transaction.

CREATE TABLE IF NOT EXISTS reports (
  org_id           text NOT NULL,
  report_id        text NOT NULL,
  user_id          text NOT NULL,
  year             integer NOT NULL,
  status           text NOT NULL DEFAULT 'running',
  current_step     text,
  error            text,
  reason           text,
  summary          jsonb,
  approver_user_id text,
  approved_at      timestamptz,
  published_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),
  CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  CHECK (year BETWEEN 2000 AND 2100)
);

CREATE INDEX IF NOT EXISTS reports_org_user_created_idx
  ON reports (org_id, user_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON reports TO step06_connector;

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_reports ON reports;
CREATE POLICY tenant_isolation_reports ON reports
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
