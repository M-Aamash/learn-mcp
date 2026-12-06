-- 005: Row-level security and least-privilege roles (Step 06)
-- Owner role runs migrations. Connector role is used by the Worker.
-- RLS is ENABLED and FORCED on every business table. Policies fail closed
-- when app.tenant_id is not set.

-- Connector role: least privilege, no BYPASSRLS. Password is set out of band.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'step06_connector') THEN
    CREATE ROLE step06_connector LOGIN NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  ELSE
    ALTER ROLE step06_connector NOBYPASSRLS NOINHERIT NOCREATEROLE NOCREATEDB;
  END IF;
END $$;

GRANT CONNECT ON DATABASE neondb TO step06_connector;
GRANT USAGE ON SCHEMA public TO step06_connector;
GRANT USAGE ON SCHEMA staging TO step06_connector;

-- Connector can read/write business rows but cannot change schema.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO step06_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA staging TO step06_connector;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO step06_connector;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO step06_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO step06_connector;

-- Revoke TRUNCATE (RLS does not apply to TRUNCATE). Revoke from PUBLIC and connector.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM PUBLIC;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM step06_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM step06_connector;
-- Owner TRUNCATE: best-effort revoke; table owners may still retain implicit rights in some setups.
DO $$ BEGIN
  EXECUTE 'REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM neondb_owner';
EXCEPTION WHEN others THEN NULL;
END $$;
DO $$ BEGIN
  EXECUTE 'REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM neondb_owner';
EXCEPTION WHEN others THEN NULL;
END $$;

-- Helper: enable/force RLS and create tenant isolation policy.
-- current_setting('app.tenant_id', true) returns NULL when unset -> fail closed.

-- Public business tables
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_customers ON customers;
CREATE POLICY tenant_isolation_customers ON customers
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_categories ON categories;
CREATE POLICY tenant_isolation_categories ON categories
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_products ON products;
CREATE POLICY tenant_isolation_products ON products
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_orders ON orders;
CREATE POLICY tenant_isolation_orders ON orders
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_order_items ON order_items;
CREATE POLICY tenant_isolation_order_items ON order_items
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Staging business tables (read-only for connector, but still tenant-isolated)
ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_flat_sales ON staging.flat_sales;
CREATE POLICY tenant_isolation_flat_sales ON staging.flat_sales
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.sales_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.sales_1nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_sales_1nf ON staging.sales_1nf;
CREATE POLICY tenant_isolation_sales_1nf ON staging.sales_1nf
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.orders_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.orders_2nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_orders_2nf ON staging.orders_2nf;
CREATE POLICY tenant_isolation_orders_2nf ON staging.orders_2nf
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.order_items_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.order_items_2nf FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_order_items_2nf ON staging.order_items_2nf;
CREATE POLICY tenant_isolation_order_items_2nf ON staging.order_items_2nf
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
