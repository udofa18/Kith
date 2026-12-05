-- Kith Premium: a platform-owned recurring subscription.
--
-- Premium is sold as a normal `orders` row with kind = 'platform_subscription'. The server owns
-- every price and grants the Firestore `users.isPremium` entitlement only after a verified paid
-- invoice. These two tables map a fixed plan to a Paystack plan code and a buyer to their
-- subscription, exactly like community memberships but without a seller.
--
-- Rollback: drop platform_subscriptions, platform_subscription_plans and restore the previous
-- orders_kind_check. Existing orders are not modified.

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_kind_check;
ALTER TABLE orders ADD CONSTRAINT orders_kind_check
  CHECK (kind IN (
    'product',
    'event_ticket',
    'event_boost',
    'product_boost',
    'community_membership',
    'love_contribution',
    'platform_subscription'
  ));

CREATE TABLE IF NOT EXISTS platform_subscription_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Logical plan: monthly_ngn, yearly_ngn, monthly_usd, yearly_usd.
  plan_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL DEFAULT 'paystack' CHECK (provider IN ('paystack')),
  provider_plan_code TEXT NOT NULL UNIQUE,
  currency TEXT NOT NULL CHECK (currency IN ('NGN', 'USD')),
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  interval TEXT NOT NULL CHECK (interval IN ('month', 'year')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, currency, amount_cents, interval)
);

COMMENT ON TABLE platform_subscription_plans IS
  'Paystack plan cache for the fixed Kith Premium plans. Prices are server constants.';

CREATE TABLE IF NOT EXISTS platform_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'paystack' CHECK (provider IN ('paystack')),
  provider_plan_code TEXT,
  provider_subscription_id TEXT UNIQUE,
  provider_customer_code TEXT,
  provider_email_token TEXT,
  currency TEXT NOT NULL CHECK (currency IN ('NGN', 'USD')),
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  interval TEXT NOT NULL CHECK (interval IN ('month', 'year')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'attention', 'non-renewing', 'cancelled', 'completed')),
  current_period_end TIMESTAMPTZ,
  last_order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  last_invoice_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- One Premium plan per buyer. A new checkout replaces the pending/old row.
  UNIQUE (buyer_id)
);

CREATE INDEX IF NOT EXISTS idx_platform_subscriptions_buyer
  ON platform_subscriptions (buyer_id, status);
CREATE INDEX IF NOT EXISTS idx_platform_subscriptions_plan
  ON platform_subscriptions (provider_plan_code);
CREATE INDEX IF NOT EXISTS idx_platform_subscriptions_status
  ON platform_subscriptions (status, current_period_end);

ALTER TABLE platform_subscription_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_subscriptions ENABLE ROW LEVEL SECURITY;
-- No client policies: only the server (service role) reads or writes these tables. Buyers read
-- their entitlement from the Firestore user document and their plan through /api/payments/premium.

REVOKE ALL ON platform_subscription_plans FROM anon, authenticated;
REVOKE ALL ON platform_subscriptions FROM anon, authenticated;
