-- Marketplace Phase 0.
--
-- Supabase becomes the single source of truth for product listings. This migration adds the
-- buyer-facing detail the product page needs, gives every listing a stable public slug, allows
-- services as a product type (the public marketplace already advertises them), and closes the
-- draft leak in the products SELECT policy.
--
-- Money stays in integer minor units (kobo for NGN, cents for USD). New listings default to NGN.
ALTER TABLE products ALTER COLUMN currency SET DEFAULT 'NGN';

-- ============================================================
-- Listing detail
-- ============================================================
ALTER TABLE products ADD COLUMN IF NOT EXISTS tagline TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS what_included TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE products ADD COLUMN IF NOT EXISTS license TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS refund_policy TEXT;

-- 'public' appears in the market and can be indexed. 'unlisted' is reachable by link only.
ALTER TABLE products ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'public'
  CHECK (visibility IN ('public', 'unlisted'));

-- A stable public URL. Generated once when a listing is created and never rewritten on title edits,
-- so shared links keep working. Legacy rows get one here so every listing is shareable right away.
-- Existing duplicates keep their first slug; later rows get a short id suffix.
WITH ranked AS (
  SELECT id, slug, row_number() OVER (PARTITION BY lower(slug) ORDER BY created_at, id) AS rn
  FROM products
  WHERE slug IS NOT NULL AND slug <> ''
)
UPDATE products p
SET slug = ranked.slug || '-' || substr(md5(p.id), 1, 6)
FROM ranked
WHERE p.id = ranked.id AND ranked.rn > 1;

DO $$
DECLARE
  rec RECORD;
  base TEXT;
  candidate TEXT;
  attempt INT;
BEGIN
  FOR rec IN SELECT id, title FROM products WHERE slug IS NULL OR slug = '' LOOP
    base := left(
      trim(both '-' from lower(regexp_replace(coalesce(rec.title, 'product'), '[^a-zA-Z0-9]+', '-', 'g'))),
      56
    );
    IF base = '' THEN
      base := 'product';
    END IF;
    candidate := base || '-' || substr(md5(rec.id), 1, 6);
    attempt := 1;
    WHILE EXISTS (SELECT 1 FROM products WHERE lower(slug) = lower(candidate) AND id <> rec.id) LOOP
      attempt := attempt + 1;
      candidate := base || '-' || substr(md5(rec.id), 1, 6) || '-' || attempt;
    END LOOP;
    UPDATE products SET slug = candidate WHERE id = rec.id;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS products_slug_global_key
  ON products (lower(slug)) WHERE slug IS NOT NULL;

-- Services are sold as a scope of work, not a downloadable file.
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_product_type_check;
ALTER TABLE products ADD CONSTRAINT products_product_type_check
  CHECK (product_type IN ('ebook', 'course', 'template', 'asset', 'music', 'video', 'app', 'service', 'other')) NOT VALID;

-- ============================================================
-- Publishing: paid listings no longer need a payout account
-- ============================================================
-- Checkout settles into the platform balance and payouts open later, so requiring a connected
-- payout account blocked every paid listing (and admin-seeded products) for no money-safety gain.
-- This matches the server, which now reports sellers as ready for every checkout.
CREATE OR REPLACE FUNCTION public.enforce_product_publish_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'published'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    IF NEW.published_at IS NULL THEN
      NEW.published_at := NOW();
    END IF;
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- ============================================================
-- RLS: drafts belong to their creator
-- ============================================================
-- The old policy was `USING (true)`, so anyone with the anon key could read drafts, paused and
-- archived listings. Published listings stay public (including unlisted links); everything else
-- is visible only to its owner, an admin, or someone who already bought it.
DROP POLICY IF EXISTS products_select ON public.products;
DROP POLICY IF EXISTS "products_select" ON public.products;
CREATE POLICY products_select ON public.products FOR SELECT
  USING (
    status = 'published'
    OR creator_uid = public.current_uid()::text
    OR is_admin()
    OR has_purchased(id)
  );

-- ============================================================
-- Public seller ranking: published, public listings only
-- ============================================================
CREATE OR REPLACE VIEW creator_leaderboard AS
SELECT
  p.creator_uid,
  MAX(p.creator_name) AS creator_name,
  COUNT(p.id)::int AS product_count,
  COALESCE(SUM(p.sales_count), 0)::int AS total_sales,
  SUM(p.rating_count)::int AS review_count,
  CASE WHEN SUM(p.rating_count) > 0
    THEN ROUND(SUM(p.rating_avg * p.rating_count) / SUM(p.rating_count), 2)
  END AS rating
FROM products p
WHERE p.status = 'published' AND p.visibility = 'public'
GROUP BY p.creator_uid;

GRANT SELECT ON creator_leaderboard TO anon, authenticated;

-- Faster public catalogue reads.
CREATE INDEX IF NOT EXISTS idx_products_public_created
  ON products (created_at DESC) WHERE status = 'published' AND visibility = 'public';
