-- Collectible live gifts (Kith Heirlooms + Kith Legends).
--
-- * `gift_catalog` is the server-side price list. `live_gift_xp` reads the XP
--   cost from this table so a client cannot tamper with the amount.
-- * `gift_sends` records each collectible send for the future Collection shelf
--   and Legends Hall of Fame. Writes happen only through the SECURITY DEFINER
--   RPC; clients can read rows they sent or received.
-- * `users.is_premium` / `users.premium_until_ms` mirror the Firestore Premium
--   entitlement so the RPC can gate Kith Legends (1,500+ XP) server-side.
-- * Daily allowance is enforced server-side on the UTC calendar day:
--   1,000 XP/day for free members, 10,000 XP/day for active Premium members.
-- * The host's cut is 10% of the gift (minimum 1 XP for gifts of 5+ XP).
--
-- Apply this migration before deploying the client that sends `p_gift_slug`.
-- Rollback: drop gift_sends, gift_catalog, restore the previous 3-argument
-- live_gift_xp, and drop the new users / xp_transactions columns.

-- ============================================================
-- 1. Premium mirror on users
-- ============================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_premium BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_until_ms BIGINT;

-- Backfill from existing platform subscriptions. Active and non-renewing
-- subscriptions are Premium through current_period_end; `attention` rows keep
-- the same 3-day grace window the server uses by default.
UPDATE users u
SET
  is_premium = TRUE,
  premium_until_ms = FLOOR(EXTRACT(EPOCH FROM s.current_period_end) * 1000)::BIGINT
FROM platform_subscriptions s
WHERE s.buyer_id = u.id
  AND s.current_period_end IS NOT NULL
  AND (
    (s.status IN ('active', 'non-renewing') AND s.current_period_end > NOW())
    OR (s.status = 'attention' AND s.current_period_end + INTERVAL '3 days' > NOW())
  );

-- Premium columns are server-owned. RLS lets members update their own users
-- row, so block client JWTs (anon/authenticated) from granting themselves
-- Premium while leaving service-role/backoffice writes untouched.
CREATE OR REPLACE FUNCTION public.guard_user_premium_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_role TEXT := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
BEGIN
  IF v_role IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.is_premium IS TRUE OR NEW.premium_until_ms IS NOT NULL THEN
        RAISE EXCEPTION 'Premium entitlement can only be changed by the server';
      END IF;
    ELSIF NEW.is_premium IS DISTINCT FROM OLD.is_premium
       OR NEW.premium_until_ms IS DISTINCT FROM OLD.premium_until_ms THEN
      RAISE EXCEPTION 'Premium entitlement can only be changed by the server';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_user_premium_columns ON users;
CREATE TRIGGER trg_guard_user_premium_columns
  BEFORE INSERT OR UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_premium_columns();

-- New members start on the free 1,000 XP daily allowance, not the legacy 100.
ALTER TABLE users ALTER COLUMN daily_gifting_remaining SET DEFAULT 1000;

-- ============================================================
-- 2. Gift catalog
-- ============================================================
CREATE TABLE IF NOT EXISTS gift_catalog (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  xp INT NOT NULL CHECK (xp > 0),
  collection TEXT NOT NULL CHECK (collection IN ('heirlooms', 'legends')),
  tier TEXT NOT NULL CHECK (tier IN ('heirloom', 'legend')),
  premium_only BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE gift_catalog ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS gift_catalog_select ON gift_catalog;
CREATE POLICY gift_catalog_select ON gift_catalog FOR SELECT USING (TRUE);

REVOKE ALL ON gift_catalog FROM anon, authenticated;
GRANT SELECT ON gift_catalog TO anon, authenticated;

INSERT INTO gift_catalog (slug, name, xp, collection, tier, premium_only, sort_order) VALUES
  ('kith-crown',      'Kith Crown',      200,   'heirlooms', 'heirloom', FALSE, 10),
  ('prism-heart',     'Prism Heart',     260,   'heirlooms', 'heirloom', FALSE, 20),
  ('guardian-lion',   'Guardian Lion',   350,   'heirlooms', 'heirloom', FALSE, 30),
  ('astral-globe',    'Astral Globe',    450,   'heirlooms', 'heirloom', FALSE, 40),
  ('ember-phoenix',   'Ember Phoenix',   600,   'heirlooms', 'heirloom', FALSE, 50),
  ('fortune-dragon',  'Fortune Dragon',  800,   'heirlooms', 'heirloom', FALSE, 60),
  ('tree-of-kin',     'Tree of Kin',     1000,  'heirlooms', 'heirloom', FALSE, 70),
  ('sky-citadel',     'Sky Citadel',     1500,  'legends',   'legend',   TRUE,  110),
  ('coral-heirloom',  'Coral Heirloom',  2000,  'legends',   'legend',   TRUE,  120),
  ('aurora-whale',    'Aurora Whale',    3000,  'legends',   'legend',   TRUE,  130),
  ('kith-sun',        'Kith Sun',        4000,  'legends',   'legend',   TRUE,  140),
  ('hall-of-kin',     'Hall of Kin',     5000,  'legends',   'legend',   TRUE,  150),
  ('celestial-crown', 'Celestial Crown', 7500,  'legends',   'legend',   TRUE,  160),
  ('kith-world',      'Kith World',      10000, 'legends',   'legend',   TRUE,  170)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  xp = EXCLUDED.xp,
  collection = EXCLUDED.collection,
  tier = EXCLUDED.tier,
  premium_only = EXCLUDED.premium_only,
  sort_order = EXCLUDED.sort_order,
  active = TRUE,
  updated_at = NOW();

-- Reset everyone to today's full allowance so existing members get the new
-- 1,000 / 10,000 limits immediately.
UPDATE users
SET
  daily_gifting_remaining = CASE WHEN is_premium THEN 10000 ELSE 1000 END,
  last_gifting_reset = NOW();

-- ============================================================
-- 3. Gift sends ledger
-- ============================================================
CREATE TABLE IF NOT EXISTS gift_sends (
  id TEXT PRIMARY KEY,
  gift_slug TEXT REFERENCES gift_catalog(slug),
  gift_name TEXT NOT NULL,
  xp INT NOT NULL CHECK (xp > 0),
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  host_share INT NOT NULL DEFAULT 0 CHECK (host_share >= 0),
  recipient_net INT NOT NULL CHECK (recipient_net >= 0),
  context TEXT NOT NULL DEFAULT 'live' CHECK (context IN ('live', 'chat', 'post')),
  event_id TEXT,
  sender_name TEXT,
  recipient_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gift_sends_receiver
  ON gift_sends (receiver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_sends_sender
  ON gift_sends (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gift_sends_slug
  ON gift_sends (gift_slug, created_at DESC);

ALTER TABLE gift_sends ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS gift_sends_select ON gift_sends;
CREATE POLICY gift_sends_select ON gift_sends FOR SELECT
  USING (
    sender_id = public.current_uid()::text
    OR receiver_id = public.current_uid()::text
    OR public.is_admin()
  );

-- Inserts happen only inside live_gift_xp (SECURITY DEFINER).
REVOKE ALL ON gift_sends FROM anon, authenticated;
GRANT SELECT ON gift_sends TO authenticated;

-- ============================================================
-- 4. XP ledger annotations
-- ============================================================
ALTER TABLE xp_transactions ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE xp_transactions ADD COLUMN IF NOT EXISTS gift_slug TEXT;

-- ============================================================
-- 5. Live gift RPC
-- ============================================================
DROP FUNCTION IF EXISTS public.live_gift_xp(text, integer, text);

CREATE OR REPLACE FUNCTION public.live_gift_xp(
  p_receiver_id text,
  p_amount integer,
  p_host_id text DEFAULT NULL,
  p_gift_slug text DEFAULT NULL,
  p_sender_name text DEFAULT NULL,
  p_recipient_name text DEFAULT NULL,
  p_event_id text DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sender_id TEXT := public.current_uid()::text;
  v_now_ms BIGINT := FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT;
  v_sender RECORD;
  v_receiver RECORD;
  v_gift RECORD;
  v_has_gift BOOLEAN := p_gift_slug IS NOT NULL AND length(btrim(p_gift_slug)) > 0;
  v_gift_premium_only BOOLEAN := FALSE;
  v_amount INT;
  v_gift_name TEXT;
  v_premium BOOLEAN;
  v_allowance INT;
  v_remaining INT;
  v_host_share INT := 0;
  v_recipient_net INT;
  v_tx_id TEXT;
  v_host_tx_id TEXT;
  v_gift_send_id TEXT;
  v_sender_name TEXT;
  v_recipient_name TEXT;
BEGIN
  IF v_sender_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_receiver_id IS NULL OR p_receiver_id = '' THEN
    RAISE EXCEPTION 'Recipient not found';
  END IF;

  IF v_sender_id = p_receiver_id THEN
    RAISE EXCEPTION 'Cannot gift XP to yourself';
  END IF;

  SELECT * INTO v_sender
  FROM users
  WHERE id = v_sender_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sender not found';
  END IF;

  -- Collectibles derive their cost from the catalog; any client-supplied
  -- p_amount is ignored for them. Legacy slug-less charms stay capped at 100.
  IF v_has_gift THEN
    SELECT * INTO v_gift
    FROM gift_catalog
    WHERE slug = p_gift_slug AND active = TRUE
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Gift not found';
    END IF;

    v_amount := v_gift.xp;
    v_gift_name := v_gift.name;
    v_gift_premium_only := COALESCE(v_gift.premium_only, FALSE);
  ELSE
    IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 100 THEN
      RAISE EXCEPTION 'Invalid gift amount';
    END IF;
    v_amount := p_amount;
    v_gift_name := NULL;
  END IF;

  v_premium := COALESCE(v_sender.is_premium, FALSE)
    AND (v_sender.premium_until_ms IS NULL OR v_sender.premium_until_ms > v_now_ms);

  IF v_has_gift AND (v_gift_premium_only OR v_amount >= 1500) AND NOT v_premium THEN
    RAISE EXCEPTION 'Kith Legends are available to Premium members only';
  END IF;

  IF NOT v_premium AND v_amount > 1000 THEN
    RAISE EXCEPTION 'Gifts above 1,000 XP require Kith Premium';
  END IF;

  IF v_amount > 10000 THEN
    RAISE EXCEPTION 'Gift amount is too high';
  END IF;

  -- Daily allowance resets on the UTC calendar day.
  v_allowance := CASE WHEN v_premium THEN 10000 ELSE 1000 END;
  IF v_sender.last_gifting_reset IS NULL
     OR (v_sender.last_gifting_reset AT TIME ZONE 'UTC')::date <> (NOW() AT TIME ZONE 'UTC')::date THEN
    v_remaining := v_allowance;
  ELSE
    v_remaining := LEAST(GREATEST(COALESCE(v_sender.daily_gifting_remaining, v_allowance), 0), v_allowance);
  END IF;

  IF v_remaining < v_amount THEN
    RAISE EXCEPTION 'Daily gifting limit reached (% XP remaining)', v_remaining;
  END IF;

  IF COALESCE(v_sender.xp, 0) < v_amount THEN
    RAISE EXCEPTION 'Insufficient XP balance';
  END IF;

  SELECT id, display_name, username INTO v_receiver
  FROM users
  WHERE id = p_receiver_id;

  IF v_receiver.id IS NULL THEN
    RAISE EXCEPTION 'Recipient not found';
  END IF;

  -- The host cut applies only when someone else is being gifted. A gift to the
  -- host already pays the host in full, and a host gifting a guest should not
  -- pay themselves a bonus. Host share is 10% (minimum 1 XP for 5+ XP gifts).
  IF p_host_id IS NOT NULL
     AND p_host_id <> v_sender_id
     AND p_host_id <> p_receiver_id
     AND v_amount >= 5 THEN
    v_host_share := GREATEST(1, FLOOR(v_amount * 0.10)::INT);
  END IF;

  -- A host without a users row cannot receive the cut; give it all to the
  -- recipient rather than letting the UPDATE hit zero rows and burn XP.
  IF v_host_share > 0 AND NOT EXISTS (SELECT 1 FROM users WHERE id = p_host_id) THEN
    v_host_share := 0;
  END IF;

  v_recipient_net := v_amount - v_host_share;

  UPDATE users SET
    xp = COALESCE(xp, 0) - v_amount,
    daily_gifting_remaining = v_remaining - v_amount,
    last_gifting_reset = NOW(),
    updated_at = NOW()
  WHERE id = v_sender_id;

  UPDATE users SET
    xp = COALESCE(xp, 0) + v_recipient_net,
    updated_at = NOW()
  WHERE id = p_receiver_id;

  v_sender_name := COALESCE(
    NULLIF(btrim(COALESCE(p_sender_name, '')), ''),
    NULLIF(btrim(COALESCE(v_sender.display_name, '')), ''),
    NULLIF(btrim(COALESCE(v_sender.username, '')), ''),
    'Someone'
  );
  v_recipient_name := COALESCE(
    NULLIF(btrim(COALESCE(p_recipient_name, '')), ''),
    NULLIF(btrim(COALESCE(v_receiver.display_name, '')), ''),
    NULLIF(btrim(COALESCE(v_receiver.username, '')), ''),
    'Someone'
  );

  IF v_host_share > 0 THEN
    UPDATE users SET
      xp = COALESCE(xp, 0) + v_host_share,
      updated_at = NOW()
    WHERE id = p_host_id;

    v_host_tx_id := gen_random_uuid()::text;
    INSERT INTO xp_transactions (id, sender_id, receiver_id, amount, timestamp, kind, gift_slug)
    VALUES (
      v_host_tx_id,
      v_sender_id,
      p_host_id,
      v_host_share,
      NOW(),
      'live_gift_host_bonus',
      CASE WHEN v_has_gift THEN p_gift_slug ELSE NULL END
    );
  END IF;

  v_tx_id := gen_random_uuid()::text;

  INSERT INTO xp_transactions (id, sender_id, receiver_id, amount, timestamp, kind, gift_slug)
  VALUES (
    v_tx_id,
    v_sender_id,
    p_receiver_id,
    v_recipient_net,
    NOW(),
    'live_gift',
    CASE WHEN v_has_gift THEN p_gift_slug ELSE NULL END
  );

  IF v_has_gift THEN
    v_gift_send_id := gen_random_uuid()::text;
    INSERT INTO gift_sends (
      id, gift_slug, gift_name, xp, sender_id, receiver_id, host_id, host_share,
      recipient_net, context, event_id, sender_name, recipient_name, created_at
    ) VALUES (
      v_gift_send_id,
      p_gift_slug,
      v_gift_name,
      v_amount,
      v_sender_id,
      p_receiver_id,
      CASE WHEN v_host_share > 0 THEN p_host_id ELSE NULL END,
      v_host_share,
      v_recipient_net,
      'live',
      NULLIF(btrim(COALESCE(p_event_id, '')), ''),
      v_sender_name,
      v_recipient_name,
      NOW()
    );
  END IF;

  RETURN jsonb_build_object(
    'transactionId', v_tx_id,
    'giftSendId', v_gift_send_id,
    'giftSlug', CASE WHEN v_has_gift THEN p_gift_slug ELSE NULL END,
    'giftName', CASE WHEN v_has_gift THEN v_gift_name ELSE NULL END,
    'senderId', v_sender_id,
    'receiverId', p_receiver_id,
    'hostId', p_host_id,
    'amount', v_amount,
    'recipientNet', v_recipient_net,
    'hostShare', v_host_share,
    'dailyRemaining', v_remaining - v_amount,
    'senderName', v_sender_name,
    'recipientName', v_recipient_name
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.live_gift_xp(text, integer, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.live_gift_xp(text, integer, text, text, text, text, text) TO authenticated;
