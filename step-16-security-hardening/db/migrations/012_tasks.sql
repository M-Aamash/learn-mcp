-- 012: Durable Tasks fields for reports (Step 14) - additive only.
--
-- ORIGINAL Step 13 constraint (exact definition, needed for rollback):
--   reports_status_check
--   CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed'))
--
-- ROLLBACK (only after no row uses a new status):
--   ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_status_check;
--   ALTER TABLE reports ADD CONSTRAINT reports_status_check
--     CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed'));
--   ALTER TABLE reports DROP COLUMN IF EXISTS task_created_at, DROP COLUMN IF EXISTS task_updated_at,
--     DROP COLUMN IF EXISTS task_ttl_ms, DROP COLUMN IF EXISTS task_poll_interval_ms,
--     DROP COLUMN IF EXISTS input_request, DROP COLUMN IF EXISTS input_response,
--     DROP COLUMN IF EXISTS cancelled_at, DROP COLUMN IF EXISTS cancel_reason,
--     DROP COLUMN IF EXISTS range_end_year;

ALTER TABLE reports ADD COLUMN IF NOT EXISTS task_created_at timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS task_updated_at timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS task_ttl_ms integer;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS task_poll_interval_ms integer;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS input_request jsonb;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS input_response jsonb;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS cancel_reason text;
-- Multi-year reports (Item 2): `year` keeps the start year, this is the last year.
-- Single-year reports store the same value, so the range is always [year, range_end_year].
ALTER TABLE reports ADD COLUMN IF NOT EXISTS range_end_year integer;

-- Drop the existing status CHECK by discovered name (the exact original definition
-- is recorded above), then add the extended one without a long table lock.
DO $$
DECLARE
  cname text;
BEGIN
  SELECT conname INTO cname
  FROM pg_constraint
  WHERE conrelid = 'reports'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%awaiting_approval%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE reports DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE reports ADD CONSTRAINT reports_status_check
  CHECK (status IN ('preparing', 'running', 'awaiting_approval', 'input_required', 'published', 'refused', 'expired', 'failed', 'cancelled'))
  NOT VALID;

ALTER TABLE reports VALIDATE CONSTRAINT reports_status_check;
