-- Creator Studio (Phase 1)
--
-- Adds the data the studio needs on top of the Phase 0 marketplace:
--   * creator_storefronts — the public shop identity (handle, banner, policies)
--   * creator read access to their orders and buyers' purchases
--   * order_refunds — auditable, per-item refunds that debit the creator ledger
--
-- Money stays in integer minor units. Refunds are creator-initiated: the creator's share is debited
-- from their Kith balance, and the buyer receives the requested amount back from the platform.

BEGIN;

-- ============================================================
-- Storefronts
-- ============================================================
CREATE TABLE IF NOT EXISTS public.creator_storefronts (
  user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  handle TEXT NOT NULL,
  headline TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  banner_url TEXT,
  support_email TEXT,
  response_time TEXT NOT NULL DEFAULT '',
  refund_policy TEXT NOT NULL DEFAULT '',
  license_terms TEXT NOT NULL DEFAULT '',
  service_terms TEXT NOT NULL DEFAULT '',
  accent_color TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT creator_storefronts_handle_format
    CHECK (handle ~ '^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$')
);

-- Handles are case-insensitive: `Kith` and `kith` must never resolve to different shops.
CREATE UNIQUE INDEX IF NOT EXISTS creator_storefronts_handle_lower_key
  ON public.creator_storefronts (lower(handle));

-- Seed from the existing profile username when it is a valid, unique handle. Everything else gets
-- a stable uid-derived handle so no creator is left without a shop.
INSERT INTO public.creator_storefronts (user_id, handle, headline, bio)
SELECT
  u.id,
  CASE
    WHEN lower(regexp_replace(u.username, '[^A-Za-z0-9_-]', '', 'g')) ~ '^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$'
      AND NOT EXISTS (
        SELECT 1
          FROM public.users other
         WHERE other.id <> u.id
           AND lower(regexp_replace(other.username, '[^A-Za-z0-9_-]', '', 'g')) =
               lower(regexp_replace(u.username, '[^A-Za-z0-9_-]', '', 'g'))
      )
      THEN lower(regexp_replace(u.username, '[^A-Za-z0-9_-]', '', 'g'))
    ELSE 'creator-' || lower(substr(regexp_replace(u.id, '[^A-Za-z0-9]', '', 'g'), 1, 10))
  END,
  COALESCE(NULLIF(u.display_name, ''), u.username, ''),
  COALESCE(u.bio, '')
FROM public.users u
ON CONFLICT DO NOTHING;

-- Fallback for the extremely unlikely case where two uid prefixes collided.
INSERT INTO public.creator_storefronts (user_id, handle)
SELECT u.id, 'shop-' || lower(substr(md5(u.id), 1, 12))
FROM public.users u
LEFT JOIN public.creator_storefronts s ON s.user_id = u.id
WHERE s.user_id IS NULL
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.touch_creator_storefront()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS creator_storefronts_touch ON public.creator_storefronts;
CREATE TRIGGER creator_storefronts_touch
  BEFORE UPDATE ON public.creator_storefronts
  FOR EACH ROW EXECUTE FUNCTION public.touch_creator_storefront();

ALTER TABLE public.creator_storefronts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS creator_storefronts_select ON public.creator_storefronts;
CREATE POLICY creator_storefronts_select ON public.creator_storefronts FOR SELECT
  USING (true);

DROP POLICY IF EXISTS creator_storefronts_owner_insert ON public.creator_storefronts;
CREATE POLICY creator_storefronts_owner_insert ON public.creator_storefronts FOR INSERT
  WITH CHECK (user_id = public.current_uid()::text OR public.is_admin());

DROP POLICY IF EXISTS creator_storefronts_owner_update ON public.creator_storefronts;
CREATE POLICY creator_storefronts_owner_update ON public.creator_storefronts FOR UPDATE
  USING (user_id = public.current_uid()::text OR public.is_admin())
  WITH CHECK (user_id = public.current_uid()::text OR public.is_admin());

REVOKE DELETE ON public.creator_storefronts FROM anon, authenticated;
GRANT SELECT ON public.creator_storefronts TO anon, authenticated;
GRANT INSERT, UPDATE ON public.creator_storefronts TO authenticated;

-- ============================================================
-- Creator order access
-- ============================================================
-- `orders` was buyer/admin-only, so a creator could not see the order behind their own line items.
-- A SECURITY DEFINER helper avoids evaluating the order_items policy from inside the orders policy.
CREATE OR REPLACE FUNCTION public.is_order_creator(p_order UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM order_items
     WHERE order_id = p_order
       AND creator_id = public.current_uid()::text
  );
$$;

GRANT EXECUTE ON FUNCTION public.is_order_creator(UUID) TO anon, authenticated, service_role;

DROP POLICY IF EXISTS orders_creator_select ON public.orders;
CREATE POLICY orders_creator_select ON public.orders FOR SELECT
  USING (public.is_order_creator(id) OR public.is_admin());

-- Creators need the entitlement rows for their own products to show refund state in the studio.
DROP POLICY IF EXISTS purchases_creator_select ON public.purchases;
CREATE POLICY purchases_creator_select ON public.purchases FOR SELECT
  USING (public.owns_product(product_id) OR public.is_admin());

-- ============================================================
-- Refunds
-- ============================================================
CREATE TABLE IF NOT EXISTS public.order_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  -- What the buyer gets back.
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  -- What the creator's balance is debited. The platform keeps its fee.
  creator_amount_cents INT NOT NULL CHECK (creator_amount_cents >= 0),
  currency TEXT NOT NULL CHECK (currency IN ('NGN', 'USD')),
  reason TEXT NOT NULL DEFAULT 'other',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'succeeded', 'failed')),
  provider TEXT NOT NULL DEFAULT 'paystack',
  provider_refund_id TEXT UNIQUE,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_refunds_creator
  ON public.order_refunds (creator_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_refunds_order
  ON public.order_refunds (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_refunds_item
  ON public.order_refunds (order_item_id, status);

ALTER TABLE public.order_refunds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_refunds_select ON public.order_refunds;
CREATE POLICY order_refunds_select ON public.order_refunds FOR SELECT
  USING (creator_id = public.current_uid()::text OR public.is_admin());

REVOKE INSERT, UPDATE, DELETE ON public.order_refunds FROM anon, authenticated;
GRANT SELECT ON public.order_refunds TO authenticated;

-- Paystack transfers need a recipient code. It is created together with the payout account so the
-- full account number never has to be stored.
ALTER TABLE public.creator_accounts
  ADD COLUMN IF NOT EXISTS transfer_recipient_code TEXT;

-- ============================================================
-- Refund RPCs (server-only)
-- ============================================================
-- Step 1: reserve the creator's share and write the audit row. Runs before the provider call so two
-- clicks cannot spend the same balance.
CREATE OR REPLACE FUNCTION public.request_creator_refund(
  p_creator TEXT,
  p_order UUID,
  p_item UUID,
  p_amount_cents INT,
  p_creator_amount_cents INT,
  p_reason TEXT DEFAULT 'other',
  p_note TEXT DEFAULT ''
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
    v_item.currency, COALESCE(NULLIF(p_reason, ''), 'other'), COALESCE(p_note, ''), 'pending', 'paystack'
  )
  RETURNING id INTO v_refund_id;

  INSERT INTO public.creator_ledger (creator_id, currency, amount_cents, kind, order_id)
  VALUES (p_creator, v_item.currency, -p_creator_amount_cents, 'refund', p_order);

  RETURN v_refund_id;
END;
$$;

-- Step 2a: the provider accepted the refund. Revoke the entitlement once the item is fully refunded
-- and recompute the order status from the successful refund total.
CREATE OR REPLACE FUNCTION public.settle_creator_refund(
  p_refund_id UUID,
  p_provider_refund_id TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund public.order_refunds%ROWTYPE;
  v_item public.order_items%ROWTYPE;
  v_item_refunded BIGINT;
  v_order_refunded BIGINT;
  v_order_total INT;
BEGIN
  SELECT * INTO v_refund FROM public.order_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refund not found' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_refund.status = 'failed' THEN
    RETURN;
  END IF;
  IF v_refund.status = 'succeeded' THEN
    IF p_provider_refund_id IS NOT NULL AND v_refund.provider_refund_id IS NULL THEN
      UPDATE public.order_refunds
         SET provider_refund_id = p_provider_refund_id
       WHERE id = p_refund_id;
    END IF;
    RETURN;
  END IF;

  UPDATE public.order_refunds
     SET status = 'succeeded',
         provider_refund_id = COALESCE(p_provider_refund_id, provider_refund_id),
         updated_at = NOW()
   WHERE id = p_refund_id;

  SELECT * INTO v_item FROM public.order_items WHERE id = v_refund.order_item_id;

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_item_refunded
    FROM public.order_refunds
   WHERE order_item_id = v_refund.order_item_id
     AND status = 'succeeded';

  IF v_item_refunded >= v_item.unit_price_cents THEN
    UPDATE public.purchases
       SET status = 'refunded', refunded_at = NOW()
     WHERE order_id = v_refund.order_id
       AND product_id = v_item.product_id
       AND status = 'completed';
  END IF;

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_order_refunded
    FROM public.order_refunds
   WHERE order_id = v_refund.order_id
     AND status = 'succeeded';

  SELECT total_cents INTO v_order_total FROM public.orders WHERE id = v_refund.order_id;

  UPDATE public.orders
     SET status = CASE
       WHEN v_order_refunded <= 0 THEN 'paid'
       WHEN v_order_refunded >= v_order_total THEN 'refunded'
       ELSE 'partially_refunded'
     END
   WHERE id = v_refund.order_id
     AND status IN ('paid', 'partially_refunded', 'refunded');
END;
$$;

-- Step 2b: the provider rejected the refund. Release the reserved creator share and, if the item had
-- been fully refunded, restore the buyer's access.
CREATE OR REPLACE FUNCTION public.fail_creator_refund(
  p_refund_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_refund public.order_refunds%ROWTYPE;
  v_item public.order_items%ROWTYPE;
  v_item_refunded BIGINT;
  v_order_refunded BIGINT;
  v_order_total INT;
BEGIN
  SELECT * INTO v_refund FROM public.order_refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refund not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_refund.status = 'failed' THEN
    RETURN;
  END IF;

  UPDATE public.order_refunds
     SET status = 'failed',
         failure_reason = p_reason,
         updated_at = NOW()
   WHERE id = p_refund_id;

  IF v_refund.creator_amount_cents > 0 THEN
    INSERT INTO public.creator_ledger (creator_id, currency, amount_cents, kind, order_id)
    VALUES (v_refund.creator_id, v_refund.currency, v_refund.creator_amount_cents, 'adjustment', v_refund.order_id);
  END IF;

  SELECT * INTO v_item FROM public.order_items WHERE id = v_refund.order_item_id;

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_item_refunded
    FROM public.order_refunds
   WHERE order_item_id = v_refund.order_item_id
     AND status = 'succeeded';

  IF v_item_refunded < v_item.unit_price_cents THEN
    UPDATE public.purchases p
       SET status = 'completed', refunded_at = NULL
     WHERE p.order_id = v_refund.order_id
       AND p.product_id = v_item.product_id
       AND p.status = 'refunded'
       AND NOT EXISTS (
         SELECT 1
           FROM public.purchases q
          WHERE q.buyer_id = p.buyer_id
            AND q.product_id = p.product_id
            AND q.status = 'completed'
            AND q.id <> p.id
       );
  END IF;

  SELECT COALESCE(SUM(amount_cents), 0) INTO v_order_refunded
    FROM public.order_refunds
   WHERE order_id = v_refund.order_id
     AND status = 'succeeded';

  SELECT total_cents INTO v_order_total FROM public.orders WHERE id = v_refund.order_id;

  UPDATE public.orders
     SET status = CASE
       WHEN v_order_refunded <= 0 THEN 'paid'
       WHEN v_order_refunded >= v_order_total THEN 'refunded'
       ELSE 'partially_refunded'
     END
   WHERE id = v_refund.order_id
     AND status IN ('paid', 'partially_refunded', 'refunded');
END;
$$;

REVOKE ALL ON FUNCTION public.request_creator_refund(TEXT, UUID, UUID, INT, INT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.settle_creator_refund(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fail_creator_refund(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_creator_refund(TEXT, UUID, UUID, INT, INT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.settle_creator_refund(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_creator_refund(UUID, TEXT) TO service_role;

COMMIT;
