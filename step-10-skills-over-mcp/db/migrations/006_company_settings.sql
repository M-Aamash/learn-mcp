-- 006: per-company settings (Step 07)
CREATE TABLE IF NOT EXISTS company_settings (
  org_id text NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  fiscal_year_start integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold numeric(12,2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id)
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_company_settings ON company_settings;
CREATE POLICY tenant_isolation_company_settings ON company_settings
  FOR ALL
  TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON company_settings TO step06_connector;
