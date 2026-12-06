-- 009: company playbook fields for Skills over MCP (Step 10)
-- Plain data only; never executable instructions. Rendered as quoted data in skills.
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS sales_target text NOT NULL DEFAULT '';
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS product_terms text NOT NULL DEFAULT '';
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS signoff_steps jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS playbook_updated_at timestamptz NOT NULL DEFAULT now();

-- Ensure existing rows have deterministic defaults.
UPDATE company_settings
SET sales_target = COALESCE(sales_target, ''),
    product_terms = COALESCE(product_terms, ''),
    signoff_steps = COALESCE(signoff_steps, '[]'::jsonb),
    playbook_updated_at = COALESCE(playbook_updated_at, updated_at, now())
WHERE sales_target IS NULL OR product_terms IS NULL OR signoff_steps IS NULL OR playbook_updated_at IS NULL;
