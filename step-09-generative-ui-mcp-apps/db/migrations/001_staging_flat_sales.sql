-- 001: Load the flat sales spreadsheet into a staging schema.
-- This intentionally denormalized table repeats customer and product facts on
-- every row and even puts multiple products in one cell in a few rows (1NF
-- violation) so we can demonstrate anomalies and normalize step by step.

CREATE SCHEMA IF NOT EXISTS staging;

DROP TABLE IF EXISTS staging.flat_sales;
CREATE TABLE staging.flat_sales (
  row_id          integer PRIMARY KEY,
  order_id        text NOT NULL,
  order_date      date NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL,
  product_name    text NOT NULL,
  category_name   text NOT NULL,
  unit_price      numeric(10,2) NOT NULL,
  quantity        integer NOT NULL,
  org_id          text NOT NULL
);

-- Demo company data (a year of realistic sales). Some rows intentionally
-- violate 1NF by packing multiple products/categories/prices/quantities into
-- one cell.
INSERT INTO staging.flat_sales
  (row_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category_name, unit_price, quantity, org_id)
VALUES
  (1,  'O-1001', '2025-01-05', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Basmati Rice 5kg',      'Grocery',      2200.00, 10, 'demo-org'),
  (2,  'O-1001', '2025-01-05', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Cooking Oil 5L',        'Grocery',      2800.00,  5, 'demo-org'),
  (3,  'O-1002', '2025-01-18', 'Lahore Mart',     'orders@lahoremart.pk',    'Lahore',   'Basmati Rice 5kg',      'Grocery',      2200.00, 20, 'demo-org'),
  (4,  'O-1003', '2025-02-02', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Tea 1kg',               'Beverages',    1500.00,  8, 'demo-org'),
  (5,  'O-1004', '2025-02-14', 'Islamabad Store', 'hello@islamabadstore.pk', 'Islamabad','Cooking Oil 5L',        'Grocery',      2800.00,  6, 'demo-org'),
  (6,  'O-1005', '2025-03-01', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Sugar 2kg',             'Grocery',       450.00, 30, 'demo-org'),
  (7,  'O-1006', '2025-03-20', 'Peshawar Traders','sales@peshawartraders.pk','Peshawar', 'Tea 1kg',               'Beverages',    1500.00, 12, 'demo-org'),
  (8,  'O-1007', '2025-04-03', 'Lahore Mart',     'orders@lahoremart.pk',    'Lahore',   'Sugar 2kg',             'Grocery',       450.00, 25, 'demo-org'),
  (9,  'O-1008', '2025-04-22', 'Karachi Foods',   'purchasing@karachifoods.pk', 'Karachi', 'Dish Soap 500ml',      'Household',     350.00, 40, 'demo-org'),
  (10, 'O-1009', '2025-05-10', 'Quetta Supplies', 'info@quettasupplies.pk',  'Quetta',   'Basmati Rice 5kg',      'Grocery',      2200.00, 15, 'demo-org'),
  (11, 'O-1010', '2025-05-28', 'Islamabad Store', 'hello@islamabadstore.pk', 'Islamabad','Tea 1kg',               'Beverages',    1500.00, 10, 'demo-org'),
  (12, 'O-1011', '2025-06-07', 'Lahore Mart',     'orders@lahoremart.pk',    'Lahore',   'Dish Soap 500ml',       'Household',     350.00, 50, 'demo-org'),
  (13, 'O-1012', '2025-06-25', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Cooking Oil 5L',        'Grocery',      2900.00,  8, 'demo-org'),
  (14, 'O-1013', '2025-07-04', 'Peshawar Traders','sales@peshawartraders.pk','Peshawar', 'Basmati Rice 5kg',      'Grocery',      2200.00, 18, 'demo-org'),
  (15, 'O-1014', '2025-07-19', 'Quetta Supplies', 'info@quettasupplies.pk',  'Quetta',   'Sugar 2kg',             'Grocery',       450.00, 20, 'demo-org'),
  (16, 'O-1015', '2025-08-02', 'Islamabad Store', 'hello@islamabadstore.pk', 'Islamabad','Basmati Rice 5kg',      'Grocery',      2200.00, 12, 'demo-org'),
  (17, 'O-1016', '2025-08-21', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Tea 1kg',               'Beverages',    1600.00, 10, 'demo-org'),
  (18, 'O-1017', '2025-09-06', 'Lahore Mart',     'orders@lahoremart.pk',    'Lahore',   'Cooking Oil 5L',        'Grocery',      2900.00,  7, 'demo-org'),
  (19, 'O-1018', '2025-09-24', 'Peshawar Traders','sales@peshawartraders.pk','Peshawar', 'Dish Soap 500ml',       'Household',     350.00, 35, 'demo-org'),
  (20, 'O-1019', '2025-10-11', 'Quetta Supplies', 'info@quettasupplies.pk',  'Quetta',   'Tea 1kg',               'Beverages',    1600.00,  9, 'demo-org'),
  (21, 'O-1020', '2025-10-29', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Basmati Rice 5kg',      'Grocery',      2300.00, 14, 'demo-org'),
  (22, 'O-1021', '2025-11-15', 'Islamabad Store', 'hello@islamabadstore.pk', 'Islamabad','Sugar 2kg',             'Grocery',       480.00, 22, 'demo-org'),
  (23, 'O-1022', '2025-12-03', 'Lahore Mart',     'orders@lahoremart.pk',    'Lahore',   'Tea 1kg',               'Beverages',    1600.00, 11, 'demo-org'),
  (24, 'O-1023', '2025-12-20', 'Karachi Foods',   'buyer@karachifoods.pk',   'Karachi',  'Dish Soap 500ml',       'Household',     360.00, 45, 'demo-org'),
  -- 1NF violations: multiple products packed into one cell
  (25, 'O-1024', '2025-06-15', 'Multan Wholesale','contact@multanwholesale.pk','Multan', 'Basmati Rice 5kg, Tea 1kg', 'Grocery, Beverages', 2200.00, 10, 'demo-org'),
  (26, 'O-1025', '2025-09-10', 'Multan Wholesale','contact@multanwholesale.pk','Multan', 'Sugar 2kg, Dish Soap 500ml', 'Grocery, Household', 450.00, 20, 'demo-org');
