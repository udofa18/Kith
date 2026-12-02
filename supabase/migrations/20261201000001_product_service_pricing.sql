-- Service pricing modes.
--
-- Services can charge a fixed total, collect a deposit now and invoice the rest later, or bill an
-- hourly rate with a minimum number of hours. Non-service listings keep the existing single price
-- and behave as 'fixed'.
--
-- The columns are reusable by any listing but only the editor's service flow sets them. Amounts are
-- integer minor units. A deposit uses either a percentage of the scope total or a fixed amount,
-- never both; the editor clears the unused value on save.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS pricing_mode TEXT NOT NULL DEFAULT 'fixed'
    CHECK (pricing_mode IN ('fixed', 'deposit', 'hourly')),
  ADD COLUMN IF NOT EXISTS deposit_percent INTEGER
    CHECK (deposit_percent IS NULL OR deposit_percent BETWEEN 1 AND 100),
  ADD COLUMN IF NOT EXISTS deposit_amount_cents INTEGER
    CHECK (deposit_amount_cents IS NULL OR deposit_amount_cents >= 0),
  ADD COLUMN IF NOT EXISTS min_hours INTEGER
    CHECK (min_hours IS NULL OR min_hours >= 1);

COMMENT ON COLUMN products.pricing_mode IS
  'Service pricing: fixed total, deposit now, or hourly rate. Ignored for non-service listings.';
COMMENT ON COLUMN products.deposit_percent IS
  'Deposit as a percentage of the scope total (1-100). Used when pricing_mode is deposit.';
COMMENT ON COLUMN products.deposit_amount_cents IS
  'Deposit as a fixed amount in minor units. Takes precedence over deposit_percent when set.';
COMMENT ON COLUMN products.min_hours IS
  'Minimum billable hours for an hourly service.';
