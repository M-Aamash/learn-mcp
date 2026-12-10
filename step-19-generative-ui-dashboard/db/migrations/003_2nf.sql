-- 003: Second Normal Form (2NF)
-- Rule: in a table with a composite key, every non-key column must depend on
-- the whole key, not just part of it.
-- In sales_1nf, a natural composite key is (org_id, order_id, product_name).
-- Partial dependencies: order_date, customer_name/email/city depend only on
-- (org_id, order_id); category_name depends only on product_name.
-- Fix: split into orders and order_items (still not fully 3NF).

DROP TABLE IF EXISTS staging.order_items_2nf;
DROP TABLE IF EXISTS staging.orders_2nf;

CREATE TABLE staging.orders_2nf (
  org_id          text NOT NULL,
  order_id        text NOT NULL,
  order_date      date NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.order_items_2nf (
  org_id        text NOT NULL,
  order_id      text NOT NULL,
  product_name  text NOT NULL,
  category_name text NOT NULL,
  unit_price    numeric(10,2) NOT NULL,
  quantity      integer NOT NULL,
  PRIMARY KEY (org_id, order_id, product_name)
);

-- Orders: one row per (org, order). Customer facts still repeat across orders
-- for the same customer (3NF violation to fix next).
INSERT INTO staging.orders_2nf (org_id, order_id, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT ON (org_id, order_id)
  org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_id, row_id;

-- Order items: one row per (org, order, product). category_name still depends
-- on product_name, not on the whole key alone in a clean product model (3NF
-- violation to fix next).
INSERT INTO staging.order_items_2nf (org_id, order_id, product_name, category_name, unit_price, quantity)
SELECT org_id, order_id, product_name, category_name, unit_price, quantity
FROM staging.sales_1nf;
