-- 004: Third Normal Form (3NF)
-- Rule: no non-key column depends on another non-key column.
-- Violations in 2NF: customer_city/name/email depend on customer identity
-- (transitive through customer), and category_name depends on product_name.
-- Fix: extract customers, categories, and products. Keep unit_price on
-- order_items as a deliberate copy (the sale price must not change when the
-- catalog price changes).
--
-- Every table is tenant-owned: org_id is part of every primary key and every
-- foreign key, so no row can point at another company's row.

DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS customers;

CREATE TABLE customers (
  org_id        text NOT NULL,
  customer_id   text NOT NULL,
  name          text NOT NULL,
  email         text NOT NULL,
  city          text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email),
  CHECK (length(trim(name)) > 0),
  CHECK (length(trim(email)) > 0),
  CHECK (length(trim(city)) > 0)
);

CREATE TABLE categories (
  org_id        text NOT NULL,
  category_id   text NOT NULL,
  name          text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name),
  CHECK (length(trim(name)) > 0)
);

CREATE TABLE products (
  org_id        text NOT NULL,
  product_id    text NOT NULL,
  category_id   text NOT NULL,
  name          text NOT NULL,
  catalog_price numeric(10,2) NOT NULL,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id)
    REFERENCES categories (org_id, category_id),
  CHECK (catalog_price >= 0),
  CHECK (length(trim(name)) > 0)
);

CREATE TABLE orders (
  org_id        text NOT NULL,
  order_id      text NOT NULL,
  customer_id   text NOT NULL,
  order_date    date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id        text NOT NULL,
  order_id      text NOT NULL,
  product_id    text NOT NULL,
  quantity      integer NOT NULL,
  unit_price    numeric(10,2) NOT NULL, -- copy on purpose: sale price
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)
    REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES products (org_id, product_id),
  CHECK (quantity > 0),
  CHECK (unit_price >= 0)
);

-- Seed demo company data (org_id = 'demo-org').
INSERT INTO customers (org_id, customer_id, name, email, city) VALUES
  ('demo-org', 'C001', 'Karachi Foods',    'buyer@karachifoods.pk',      'Karachi'),
  ('demo-org', 'C002', 'Lahore Mart',      'orders@lahoremart.pk',       'Lahore'),
  ('demo-org', 'C003', 'Islamabad Store',  'hello@islamabadstore.pk',    'Islamabad'),
  ('demo-org', 'C004', 'Peshawar Traders', 'sales@peshawartraders.pk',   'Peshawar'),
  ('demo-org', 'C005', 'Quetta Supplies',  'info@quettasupplies.pk',     'Quetta'),
  ('demo-org', 'C006', 'Multan Wholesale', 'contact@multanwholesale.pk', 'Multan');

INSERT INTO categories (org_id, category_id, name) VALUES
  ('demo-org', 'CAT1', 'Grocery'),
  ('demo-org', 'CAT2', 'Beverages'),
  ('demo-org', 'CAT3', 'Household');

INSERT INTO products (org_id, product_id, category_id, name, catalog_price) VALUES
  ('demo-org', 'P001', 'CAT1', 'Basmati Rice 5kg', 2300.00),
  ('demo-org', 'P002', 'CAT1', 'Cooking Oil 5L',   2900.00),
  ('demo-org', 'P003', 'CAT2', 'Tea 1kg',          1600.00),
  ('demo-org', 'P004', 'CAT1', 'Sugar 2kg',         480.00),
  ('demo-org', 'P005', 'CAT3', 'Dish Soap 500ml',   360.00);

INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES
  ('demo-org', 'O-1001', 'C001', '2025-01-05'),
  ('demo-org', 'O-1002', 'C002', '2025-01-18'),
  ('demo-org', 'O-1003', 'C001', '2025-02-02'),
  ('demo-org', 'O-1004', 'C003', '2025-02-14'),
  ('demo-org', 'O-1005', 'C001', '2025-03-01'),
  ('demo-org', 'O-1006', 'C004', '2025-03-20'),
  ('demo-org', 'O-1007', 'C002', '2025-04-03'),
  ('demo-org', 'O-1008', 'C001', '2025-04-22'),
  ('demo-org', 'O-1009', 'C005', '2025-05-10'),
  ('demo-org', 'O-1010', 'C003', '2025-05-28'),
  ('demo-org', 'O-1011', 'C002', '2025-06-07'),
  ('demo-org', 'O-1012', 'C001', '2025-06-25'),
  ('demo-org', 'O-1013', 'C004', '2025-07-04'),
  ('demo-org', 'O-1014', 'C005', '2025-07-19'),
  ('demo-org', 'O-1015', 'C003', '2025-08-02'),
  ('demo-org', 'O-1016', 'C001', '2025-08-21'),
  ('demo-org', 'O-1017', 'C002', '2025-09-06'),
  ('demo-org', 'O-1018', 'C004', '2025-09-24'),
  ('demo-org', 'O-1019', 'C005', '2025-10-11'),
  ('demo-org', 'O-1020', 'C001', '2025-10-29'),
  ('demo-org', 'O-1021', 'C003', '2025-11-15'),
  ('demo-org', 'O-1022', 'C002', '2025-12-03'),
  ('demo-org', 'O-1023', 'C001', '2025-12-20'),
  ('demo-org', 'O-1024', 'C006', '2025-06-15'),
  ('demo-org', 'O-1025', 'C006', '2025-09-10');

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES
  ('demo-org', 'O-1001', 'P001', 10, 2200.00),
  ('demo-org', 'O-1001', 'P002',  5, 2800.00),
  ('demo-org', 'O-1002', 'P001', 20, 2200.00),
  ('demo-org', 'O-1003', 'P003',  8, 1500.00),
  ('demo-org', 'O-1004', 'P002',  6, 2800.00),
  ('demo-org', 'O-1005', 'P004', 30,  450.00),
  ('demo-org', 'O-1006', 'P003', 12, 1500.00),
  ('demo-org', 'O-1007', 'P004', 25,  450.00),
  ('demo-org', 'O-1008', 'P005', 40,  350.00),
  ('demo-org', 'O-1009', 'P001', 15, 2200.00),
  ('demo-org', 'O-1010', 'P003', 10, 1500.00),
  ('demo-org', 'O-1011', 'P005', 50,  350.00),
  ('demo-org', 'O-1012', 'P002',  8, 2900.00),
  ('demo-org', 'O-1013', 'P001', 18, 2200.00),
  ('demo-org', 'O-1014', 'P004', 20,  450.00),
  ('demo-org', 'O-1015', 'P001', 12, 2200.00),
  ('demo-org', 'O-1016', 'P003', 10, 1600.00),
  ('demo-org', 'O-1017', 'P002',  7, 2900.00),
  ('demo-org', 'O-1018', 'P005', 35,  350.00),
  ('demo-org', 'O-1019', 'P003',  9, 1600.00),
  ('demo-org', 'O-1020', 'P001', 14, 2300.00),
  ('demo-org', 'O-1021', 'P004', 22,  480.00),
  ('demo-org', 'O-1022', 'P003', 11, 1600.00),
  ('demo-org', 'O-1023', 'P005', 45,  360.00),
  ('demo-org', 'O-1024', 'P001', 10, 2200.00),
  ('demo-org', 'O-1024', 'P003', 10, 1500.00),
  ('demo-org', 'O-1025', 'P004', 20,  450.00),
  ('demo-org', 'O-1025', 'P005', 20,  350.00);
