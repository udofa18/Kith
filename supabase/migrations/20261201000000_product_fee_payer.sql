-- Who pays the platform fee.
--
-- 'seller' (default) keeps the existing behaviour: the buyer pays the listed price and the platform
-- fee comes out of the seller's payout. 'buyer' treats the listed price as the seller's amount and
-- adds the platform fee at checkout as a separate line.
--
-- The fee itself is still computed server-side from PLATFORM_FEE_BPS; only the responsibility is
-- stored here. Existing listings keep the old behaviour.
ALTER TABLE products ADD COLUMN IF NOT EXISTS fee_payer TEXT NOT NULL DEFAULT 'seller'
  CHECK (fee_payer IN ('seller', 'buyer'));

COMMENT ON COLUMN products.fee_payer IS
  'Who absorbs the platform fee: seller (deducted from payout) or buyer (added at checkout).';
