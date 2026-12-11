-- 013: Business events (Step 15)
-- Additive only: one table, one index, grants and a forced tenant RLS policy.
-- The queue consumer writes with app.tenant_id set per transaction, and the
-- primary key makes a redelivered event idempotent.

CREATE TABLE IF NOT EXISTS events (
  org_id     text NOT NULL,
  event_id   text NOT NULL,
  type       text NOT NULL,
  payload    jsonb NOT NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id),
  CHECK (type IN ('order.created', 'sales.threshold_reached'))
);

CREATE INDEX IF NOT EXISTS events_org_created_idx
  ON events (org_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON events TO step06_connector;

ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_events ON events;
CREATE POLICY tenant_isolation_events ON events
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
