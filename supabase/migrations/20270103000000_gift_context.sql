-- Collectible + XP gifting in chat and on posts/community channels.
--
-- Phase 2 keeps the single `live_gift_xp` RPC as the one atomic path for
-- sending XP/gifts, and adds `p_context` so rows in `gift_sends` record where a
-- collectible was sent ('live' | 'chat' | 'post'). Host share applies only to
-- live rooms; chat and post gifts credit the recipient with the full amount.
--
-- Depends on 20270102000000_gift_collectibles.sql. Apply that migration first,
-- then this one. The function keeps the Phase 1 call shape because every new
-- argument has a default: an older client that does not send `p_context` still
-- works and is treated as a live-room gift.
--
-- Rollback: drop the 8-argument function and recreate the Phase 1 7-argument
-- `live_gift_xp` from 20270102000000_gift_collectibles.sql.

DROP FUNCTION IF EXISTS public.live_gift_xp(text, integer, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.live_gift_xp(
  p_receiver_id text,
  p_amount integer,
  p_host_id text DEFAULT NULL,
  p_gift_slug text DEFAULT NULL,
  p_sender_name text DEFAULT NULL,
  p_recipient_name text DEFAULT NULL,
  p_event_id text DEFAULT NULL,
  p_context text DEFAULT 'live'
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
  v_context TEXT := COALESCE(NULLIF(btrim(LOWER(COALESCE(p_context, ''))), ''), 'live');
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

  IF v_context NOT IN ('live', 'chat', 'post') THEN
    RAISE EXCEPTION 'Invalid gift context';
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

  -- The host cut applies only in live rooms when someone else is being gifted.
  -- A gift to the host already pays the host in full, and a host gifting a
  -- guest should not pay themselves a bonus. Host share is 10% (minimum 1 XP
  -- for 5+ XP gifts). Chat and post gifts have no host cut.
  IF v_context = 'live'
     AND p_host_id IS NOT NULL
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
      v_context,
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
    'context', v_context,
    'senderName', v_sender_name,
    'recipientName', v_recipient_name
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.live_gift_xp(text, integer, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.live_gift_xp(text, integer, text, text, text, text, text, text) TO authenticated;
