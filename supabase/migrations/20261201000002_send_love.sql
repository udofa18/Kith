-- Send Love: shareable gift pages and guest-friendly contributions.
--
-- A love page is deliberately separate from a product listing. It has one owner, an optional net
-- target, and accepts any contribution amount the giver chooses. Contributions are orders of kind
-- `love_contribution`; the platform fee and creator ledger work exactly as they do for sales.
--
-- Money is stored in integer minor units. A contribution records the chosen gift amount
-- (`amount_cents`), the platform fee and the net credited to the page owner (`net_cents`).
-- Progress on a page is the sum of net_cents, so it always matches the beneficiary's ledger.

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_kind_check;
ALTER TABLE orders ADD CONSTRAINT orders_kind_check
  CHECK (kind IN (
    'product',
    'event_ticket',
    'event_boost',
    'product_boost',
    'community_membership',
    'love_contribution'
  ));

CREATE TABLE IF NOT EXISTS love_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  story TEXT NOT NULL DEFAULT '',
  page_type TEXT NOT NULL DEFAULT 'goal'
    CHECK (page_type IN ('item', 'goal', 'celebration', 'occasion', 'open')),
  occasion TEXT,
  recipient_name TEXT,
  cover_url TEXT,
  -- Nullable for an open page: "just send love" has no target.
  target_cents INT CHECK (target_cents IS NULL OR target_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency IN ('NGN', 'USD')),
  deadline DATE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'archived')),
  visibility TEXT NOT NULL DEFAULT 'unlisted'
    CHECK (visibility IN ('unlisted', 'public')),
  -- Who absorbs the platform fee when a giver does not override it for a single contribution.
  fee_payer TEXT NOT NULL DEFAULT 'buyer'
    CHECK (fee_payer IN ('seller', 'buyer')),
  allow_anonymous BOOLEAN NOT NULL DEFAULT TRUE,
  show_contributor_names BOOLEAN NOT NULL DEFAULT TRUE,
  allow_messages BOOLEAN NOT NULL DEFAULT TRUE,
  allow_overfunding BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_love_pages_owner
  ON love_pages (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_love_pages_public
  ON love_pages (visibility, status, created_at DESC);

CREATE TABLE IF NOT EXISTS love_contributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id UUID NOT NULL REFERENCES love_pages(id) ON DELETE CASCADE,
  -- One contribution per paid order; the unique key makes fulfilment idempotent.
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  -- The real signed-in contributor, or null for a guest contribution.
  contributor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  -- The order buyer: a real user, or the synthetic guest row created for guest checkout.
  buyer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  contributor_name TEXT NOT NULL,
  contributor_email TEXT NOT NULL,
  contributor_phone TEXT,
  -- The gift amount the giver chose, before the platform fee.
  amount_cents INT NOT NULL CHECK (amount_cents > 0),
  fee_cents INT NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  -- What the page owner was credited for this contribution.
  net_cents INT NOT NULL DEFAULT 0 CHECK (net_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'NGN' CHECK (currency IN ('NGN', 'USD')),
  message TEXT,
  anonymous BOOLEAN NOT NULL DEFAULT FALSE,
  -- The owner can hide a message without touching the money.
  hidden BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_love_contributions_page
  ON love_contributions (page_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_love_contributions_contributor
  ON love_contributions (contributor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_love_contributions_buyer
  ON love_contributions (buyer_id, created_at DESC);

ALTER TABLE love_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE love_contributions ENABLE ROW LEVEL SECURITY;

-- Pages are normally read through the API so unlisted links work and draft access can be checked
-- against the owner. These policies keep direct reads safe if a future client queries Supabase.
DROP POLICY IF EXISTS love_pages_read ON love_pages;
CREATE POLICY love_pages_read ON love_pages FOR SELECT
  USING (
    owner_id = public.current_uid()::text
    OR (status = 'active' AND visibility = 'public')
    OR public.is_admin()
  );

DROP POLICY IF EXISTS love_pages_owner_write ON love_pages;
CREATE POLICY love_pages_owner_write ON love_pages FOR ALL
  USING (owner_id = public.current_uid()::text OR public.is_admin())
  WITH CHECK (owner_id = public.current_uid()::text OR public.is_admin());

-- Contribution contact details are private. Owners see contributions on their own page only.
DROP POLICY IF EXISTS love_contributions_owner_read ON love_contributions;
CREATE POLICY love_contributions_owner_read ON love_contributions FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM love_pages p
      WHERE p.id = love_contributions.page_id
        AND (p.owner_id = public.current_uid()::text OR public.is_admin())
    )
  );

DROP POLICY IF EXISTS love_contributions_owner_write ON love_contributions;
CREATE POLICY love_contributions_owner_write ON love_contributions FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM love_pages p
      WHERE p.id = love_contributions.page_id
        AND (p.owner_id = public.current_uid()::text OR public.is_admin())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM love_pages p
      WHERE p.id = love_contributions.page_id
        AND (p.owner_id = public.current_uid()::text OR public.is_admin())
    )
  );
