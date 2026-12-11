-- 016: Stockroom Inventory (Step 21 capstone)
-- Additive inventory domain with forced tenant RLS on every table.

CREATE TABLE IF NOT EXISTS suppliers (
  org_id      text NOT NULL,
  supplier_id text NOT NULL,
  name        text NOT NULL,
  email       text,
  terms_days  integer NOT NULL DEFAULT 30,
  PRIMARY KEY (org_id, supplier_id),
  CHECK (terms_days >= 0)
);

CREATE TABLE IF NOT EXISTS stock_items (
  org_id      text NOT NULL,
  product_id  text NOT NULL,
  supplier_id text,
  on_hand     integer NOT NULL DEFAULT 0,
  reorder_at  integer NOT NULL DEFAULT 5,
  unit_cost   numeric(10,2) NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id),
  CHECK (on_hand >= 0 AND reorder_at >= 0 AND unit_cost >= 0)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  org_id     text NOT NULL,
  movement_id text NOT NULL,
  product_id text NOT NULL,
  delta      integer NOT NULL,
  reason     text NOT NULL,
  user_id    text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  CHECK (reason IN ('receive', 'adjust', 'sale', 'return'))
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  org_id     text NOT NULL,
  po_id      text NOT NULL,
  supplier_id text NOT NULL,
  status     text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'sent', 'received', 'cancelled')),
  total      numeric(12,2) NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  org_id    text NOT NULL,
  po_id     text NOT NULL,
  product_id text NOT NULL,
  quantity  integer NOT NULL CHECK (quantity > 0),
  unit_cost numeric(10,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, po_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON suppliers, stock_items, stock_movements, purchase_orders, purchase_order_lines TO step06_connector;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers','stock_items','stock_movements','purchase_orders','purchase_order_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%s ON %I', t, t);
    EXECUTE format('CREATE POLICY tenant_isolation_%s ON %I FOR ALL TO step06_connector USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', t, t);
  END LOOP;
END $$;
