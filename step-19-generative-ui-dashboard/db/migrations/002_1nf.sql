-- 002: First Normal Form (1NF)
-- Rule: each cell holds one value; no repeating groups.
-- Violation in staging.flat_sales: rows 25 and 26 pack multiple products and
-- categories into one cell. Fix: split them into atomic rows.

DROP TABLE IF EXISTS staging.sales_1nf;
CREATE TABLE staging.sales_1nf (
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

-- Copy all rows that are already atomic.
INSERT INTO staging.sales_1nf
SELECT row_id, order_id, order_date, customer_name, customer_email, customer_city,
       product_name, category_name, unit_price, quantity, org_id
FROM staging.flat_sales
WHERE row_id NOT IN (25, 26);

-- Split row 25: "Basmati Rice 5kg, Tea 1kg" / "Grocery, Beverages"
INSERT INTO staging.sales_1nf VALUES
  (25, 'O-1024', '2025-06-15', 'Multan Wholesale', 'contact@multanwholesale.pk', 'Multan', 'Basmati Rice 5kg', 'Grocery',   2200.00, 10, 'demo-org'),
  (27, 'O-1024', '2025-06-15', 'Multan Wholesale', 'contact@multanwholesale.pk', 'Multan', 'Tea 1kg',          'Beverages', 1500.00, 10, 'demo-org');

-- Split row 26: "Sugar 2kg, Dish Soap 500ml" / "Grocery, Household"
INSERT INTO staging.sales_1nf VALUES
  (26, 'O-1025', '2025-09-10', 'Multan Wholesale', 'contact@multanwholesale.pk', 'Multan', 'Sugar 2kg',        'Grocery',   450.00, 20, 'demo-org'),
  (28, 'O-1025', '2025-09-10', 'Multan Wholesale', 'contact@multanwholesale.pk', 'Multan', 'Dish Soap 500ml',  'Household', 350.00, 20, 'demo-org');
