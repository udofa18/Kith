-- Bachs as a first-class payment provider.
--
-- Bachs Elements one-time checkouts create normal `orders` rows. Fulfilment, commission, the
-- creator ledger, refunds and the 7-day hold stay in the existing engine. This migration:
--   * widens provider checks to include `bachs`
--   * stores embedded checkout attempts (server-only, including client_secret) so page reloads and
--     return redirects can resume without ever putting the secret in a URL
--   * stores Bachs connected-account / payout destination state on creator_accounts
--   * lets refunds record their provider instead of hardcoding Paystack
--
-- Rollback: new columns/tables are additive; existing orders and ledger rows are untouched.

-- ============================================================
-- Orders
-- ============================================================
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_provider_check;
ALTER TABLE orders ADD CONSTRAINT orders_provider_check
  CHECK (provider IN ('stripe', 'paystack', 'bachs'));
ALTER TABLE orders ALTER COLUMN provider SET DEFAULT 'bachs';

ALTER TABLE orders ADD COLUMN IF NOT EXISTS provider_checkout_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS provider_charge_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS provider_reference TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS processing_fee_minor INT
  CHECK (processing_fee_minor IS NULL OR processing_fee_minor >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_orders_provider_checkout
  ON orders (provider_checkout_id)
  WHERE provider_checkout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_provider_charge
  ON orders (provider_charge_id)
  WHERE provider_charge_id IS NOT NULL;

COMMENT ON COLUMN orders.provider_checkout_id IS
  'Bachs checkout session id (chk_…). Internal only; never trusted from the browser.';
COMMENT ON COLUMN orders.provider_charge_id IS
  'Bachs charge/payment id (ch_… / pay_…) used for refunds and webhook matching.';
COMMENT ON COLUMN orders.provider_reference IS
  'Provider-level reference for the order (Bachs: <orderId>-<attempt>). Metadata.providerReference is kept for older rows.';

-- ============================================================
-- Bachs embedded checkout attempts
-- ============================================================
CREATE TABLE IF NOT EXISTS public.bachs_checkout_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  attempt INT NOT NULL DEFAULT 1 CHECK (attempt > 0),
  provider TEXT NOT NULL DEFAULT 'bachs' CHECK (provider = 'bachs'),
  checkout_id TEXT NOT NULL UNIQUE,
  -- Authorizes the browser to pay this one session until expires_at. Server-only: returned only
  -- to the order owner (or the Send Love guest token holder), never logged or put in a URL.
  client_secret TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'completed', 'expired', 'cancelled', 'failed')),
  currency TEXT NOT NULL CHECK (currency IN ('NGN', 'USD')),
  amount_minor INT NOT NULL CHECK (amount_minor > 0),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_id, attempt)
);

CREATE INDEX IF NOT EXISTS idx_bachs_checkout_sessions_order
  ON public.bachs_checkout_sessions (order_id, created_at DESC);

ALTER TABLE public.bachs_checkout_sessions ENABLE ROW LEVEL SECURITY;
-- Server-only table: the service role bypasses RLS; anon/authenticated have no access.
REVOKE ALL ON public.bachs_checkout_sessions FROM anon, authenticated;

-- ============================================================
-- Creator connected accounts
-- ============================================================
ALTER TABLE creator_accounts DROP CONSTRAINT IF EXISTS creator_accounts_provider_check;
ALTER TABLE creator_accounts ADD CONSTRAINT creator_accounts_provider_check
  CHECK (provider IN ('paystack', 'flutterwave', 'stripe', 'bachs'));

ALTER TABLE creator_accounts ADD COLUMN IF NOT EXISTS payout_destination_id TEXT;
ALTER TABLE creator_accounts ADD COLUMN IF NOT EXISTS bank_name TEXT;
ALTER TABLE creator_accounts ADD COLUMN IF NOT EXISTS payouts_status TEXT;
ALTER TABLE creator_accounts ADD COLUMN IF NOT EXISTS payouts_status_reason TEXT;
ALTER TABLE creator_accounts ADD COLUMN IF NOT EXISTS requirements_outstanding JSONB;

COMMENT ON COLUMN creator_accounts.payout_destination_id IS
  'Bachs payout destination id (pd_…) approved through the hosted payout_destination account link.';
COMMENT ON COLUMN creator_accounts.payouts_status IS
  'Bachs payouts capability status: unrequested | restricted | pending | active | rejected.';

-- ============================================================
-- Creator payouts
-- ============================================================
ALTER TABLE creator_payouts ALTER COLUMN provider SET DEFAULT 'bachs';
ALTER TABLE creator_payouts ADD COLUMN IF NOT EXISTS provider_payout_id TEXT;
ALTER TABLE creator_payouts ADD COLUMN IF NOT EXISTS payout_destination_id TEXT;
ALTER TABLE creator_payouts ADD COLUMN IF NOT EXISTS fee_cents INT
  CHECK (fee_cents IS NULL OR fee_cents >= 0);
ALTER TABLE creator_payouts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_creator_payouts_provider_payout
  ON creator_payouts (provider_payout_id)
  WHERE provider_payout_id IS NOT NULL;

-- The creator bears the payout fee by default, so the ledger reserves amount + fee while
-- `creator_payouts.amount_cents` stays the amount the creator receives. A failed payout restores
-- both. Paystack withdrawals keep calling with three arguments (fee defaults to 0).
DROP FUNCTION IF EXISTS public.request_creator_payout(TEXT, INT, TEXT);

CREATE OR REPLACE FUNCTION public.request_creator_payout(
  p_creator TEXT,
  p_amount_cents INT,
  p_currency TEXT,
  p_fee_cents INT DEFAULT 0
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_available BIGINT;
  v_payout_id UUID;
BEGIN
  IF p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'Invalid amount' USING ERRCODE = 'check_violation';
  END IF;
  IF p_fee_cents IS NULL OR p_fee_cents < 0 THEN
    RAISE EXCEPTION 'Invalid payout fee' USING ERRCODE = 'check_violation';
  END IF;
  IF p_currency NOT IN ('NGN', 'USD') THEN
    RAISE EXCEPTION 'Unsupported currency' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_creator));

  SELECT COALESCE(SUM(amount_cents) FILTER (WHERE kind <> 'sale' OR available_at <= NOW()), 0)
    INTO v_available
    FROM creator_ledger
   WHERE creator_id = p_creator AND currency = p_currency;

  IF v_available < p_amount_cents + p_fee_cents THEN
    RAISE EXCEPTION 'Insufficient balance' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO creator_payouts (creator_id, amount_cents, currency, status, fee_cents)
  VALUES (p_creator, p_amount_cents, p_currency, 'pending', p_fee_cents)
  RETURNING id INTO v_payout_id;

  INSERT INTO creator_ledger (creator_id, currency, amount_cents, kind, payout_id)
  VALUES (p_creator, p_currency, -(p_amount_cents + p_fee_cents), 'payout', v_payout_id);

  RETURN v_payout_id;
END;
$$;

REVOKE ALL ON FUNCTION public.request_creator_payout(TEXT, INT, TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_creator_payout(TEXT, INT, TEXT, INT) TO service_role;

CREATE OR REPLACE FUNCTION public.settle_creator_payout(
  p_payout_id UUID,
  p_status TEXT,
  p_transfer_id TEXT DEFAULT NULL,
  p_failure_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payout creator_payouts%ROWTYPE;
BEGIN
  IF p_status NOT IN ('paid', 'failed') THEN
    RAISE EXCEPTION 'Invalid payout status' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_payout FROM creator_payouts WHERE id = p_payout_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payout not found';
  END IF;
  IF v_payout.status = 'failed' THEN
    RETURN; -- already reversed
  END IF;

  IF p_status = 'paid' THEN
    IF v_payout.status = 'paid' THEN
      RETURN;
    END IF;
    UPDATE creator_payouts
       SET status = 'paid', provider_transfer_id = p_transfer_id, paid_at = NOW(), updated_at = NOW()
     WHERE id = p_payout_id;
  ELSE
    -- A transfer can fail after it was created, so a paid payout may still be reversed here.
    UPDATE creator_payouts
       SET status = 'failed', failure_reason = p_failure_reason, updated_at = NOW()
     WHERE id = p_payout_id;
    INSERT INTO creator_ledger (creator_id, currency, amount_cents, kind, payout_id)
    VALUES (
      v_payout.creator_id,
      v_payout.currency,
      v_payout.amount_cents + COALESCE(v_payout.fee_cents, 0),
      'payout_reversal',
      p_payout_id
    )
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.settle_creator_payout(UUID, TEXT, TEXT, TEXT) TO service_role;

-- ============================================================
-- Refunds: record the provider instead of hardcoding Paystack
-- ============================================================
ALTER TABLE public.order_refunds ALTER COLUMN provider SET DEFAULT 'bachs';

DROP FUNCTION IF EXISTS public.request_creator_refund(TEXT, UUID, UUID, INT, INT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.request_creator_refund(
  p_creator TEXT,
  p_order UUID,
  p_item UUID,
  p_amount_cents INT,
  p_creator_amount_cents INT,
  p_reason TEXT DEFAULT 'other',
  p_note TEXT DEFAULT '',
  p_provider TEXT DEFAULT 'bachs'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item public.order_items%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_refunded BIGINT;
  v_creator_refunded BIGINT;
  v_available BIGINT;
  v_pending BIGINT;
  v_refund_id UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_item::text));

  SELECT * INTO v_item
    FROM public.order_items
   WHERE id = p_item AND order_id = p_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order item not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_item.creator_id <> p_creator THEN
    RAISE EXCEPTION 'You can only refund your own sales' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_order.status NOT IN ('paid', 'partially_refunded') THEN
    RAISE EXCEPTION 'Only paid orders can be refunded' USING ERRCODE = 'check_violation';
  END IF;
  IF v_order.currency <> v_item.currency THEN
    RAISE EXCEPTION 'Order currency mismatch' USING ERRCODE = 'check_violation';
  END IF;

  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'Enter a refund amount' USING ERRCODE = 'check_violation';
  END IF;
  IF p_creator_amount_cents IS NULL OR p_creator_amount_cents < 0 THEN
    RAISE EXCEPTION 'Invalid creator refund amount' USING ERRCODE = 'check_violation';
  END IF;

  SELECT COALESCE(SUM(amount_cents), 0), COALESCE(SUM(creator_amount_cents), 0)
    INTO v_refunded, v_creator_refunded
    FROM public.order_refunds
   WHERE order_item_id = p_item
     AND status IN ('pending', 'succeeded');

  IF p_amount_cents > v_item.unit_price_cents - v_refunded THEN
    RAISE EXCEPTION 'This item has already been fully refunded' USING ERRCODE = 'check_violation';
  END IF;
  IF p_creator_amount_cents > v_item.creator_amount_cents - v_creator_refunded THEN
    RAISE EXCEPTION 'Refund exceeds the creator share for this item' USING ERRCODE = 'check_violation';
  END IF;

  -- A refund can also be covered by sale credits that are still inside the payout hold window. The
  -- creator cannot withdraw those yet, but the platform can refund the buyer and offset them.
  SELECT
    COALESCE(SUM(amount_cents) FILTER (WHERE kind <> 'sale' OR available_at <= NOW()), 0),
    COALESCE(SUM(amount_cents) FILTER (WHERE kind = 'sale' AND available_at > NOW()), 0)
    INTO v_available, v_pending
    FROM public.creator_ledger
   WHERE creator_id = p_creator
     AND currency = v_item.currency;

  IF v_available + v_pending < p_creator_amount_cents THEN
    RAISE EXCEPTION 'Insufficient available balance' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.order_refunds (
    order_id, order_item_id, creator_id, amount_cents, creator_amount_cents,
    currency, reason, note, status, provider
  ) VALUES (
    p_order, p_item, p_creator, p_amount_cents, p_creator_amount_cents,
    v_item.currency, COALESCE(NULLIF(p_reason, ''), 'other'), COALESCE(p_note, ''), 'pending',
    COALESCE(NULLIF(p_provider, ''), 'bachs')
  )
  RETURNING id INTO v_refund_id;

  INSERT INTO public.creator_ledger (creator_id, currency, amount_cents, kind, order_id)
  VALUES (p_creator, v_item.currency, -p_creator_amount_cents, 'refund', p_order);

  RETURN v_refund_id;
END;
$$;

REVOKE ALL ON FUNCTION public.request_creator_refund(TEXT, UUID, UUID, INT, INT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_creator_refund(TEXT, UUID, UUID, INT, INT, TEXT, TEXT, TEXT) TO service_role;

COMMENT ON COLUMN payment_events.provider_reference IS
  'Paystack transaction reference, Stripe Checkout Session id, or Bachs checkout/refund/payout id.';
