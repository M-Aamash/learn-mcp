-- 015: Billing (Step 20)
-- Additive only: plan catalog, per-company plan, checkout sessions and Stripe
-- event deduplication, with tenant RLS on the company-scoped tables.

CREATE TABLE IF NOT EXISTS plans (
  plan_id        text PRIMARY KEY,
  name           text NOT NULL,
  monthly_limit  integer NOT NULL CHECK (monthly_limit > 0),
  price_cents    integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  stripe_price_id text,
  features       jsonb NOT NULL DEFAULT '[]'::jsonb
);

INSERT INTO plans (plan_id, name, monthly_limit, price_cents, features) VALUES
  ('free', 'Free', 100, 0, '["100 tool calls / month", "1 company"]'::jsonb),
  ('pro', 'Pro', 2000, 2900, '["2,000 tool calls / month", "priority support"]'::jsonb),
  ('team', 'Team', 10000, 9900, '["10,000 tool calls / month", "SSO on request"]'::jsonb)
ON CONFLICT (plan_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS company_plans (
  org_id                 text PRIMARY KEY,
  plan_id                text NOT NULL DEFAULT 'free' REFERENCES plans(plan_id),
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  stripe_customer_id     text,
  stripe_subscription_id text,
  -- Stripe event time of the last applied change; older events are ignored.
  plan_updated_epoch     bigint NOT NULL DEFAULT 0,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- A Checkout Session is recorded against the company that created it, so a
-- webhook can never move a company's plan using client-sent metadata.
CREATE TABLE IF NOT EXISTS checkout_sessions (
  session_id   text PRIMARY KEY,
  org_id       text NOT NULL,
  plan_id      text NOT NULL REFERENCES plans(plan_id),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

-- Global Stripe event ledger: each event is processed once.
CREATE TABLE IF NOT EXISTS stripe_events (
  event_id      text PRIMARY KEY,
  event_created bigint NOT NULL,
  processed_at  timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON plans TO step06_connector;
GRANT SELECT, INSERT, UPDATE ON company_plans TO step06_connector;
GRANT SELECT, INSERT, UPDATE ON checkout_sessions TO step06_connector;
GRANT SELECT, INSERT ON stripe_events TO step06_connector;

ALTER TABLE company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_company_plans ON company_plans;
CREATE POLICY tenant_isolation_company_plans ON company_plans
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_checkout_sessions ON checkout_sessions;
CREATE POLICY tenant_isolation_checkout_sessions ON checkout_sessions
  FOR ALL TO step06_connector
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
