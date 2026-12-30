-- Read-only PDF reader (Phase 1).
--
-- PDFs can be delivered in one of two ways:
--   * download  — buyers may download the original file (and read it in Kith).
--   * read_only — buyers read server-rendered page images in the Kith reader; the original
--                 PDF never reaches the browser.
--
-- `read_only_since` records when the listing last switched into read-only mode. Any completed
-- purchase created before that moment keeps download access, so changing an existing listing to
-- read-only never revokes download rights that were already promised.
--
-- Reader metadata, progress and rendered page assets are server-only: every read goes through
-- `/api/reader/*` with Firebase auth, so clients have no direct table or bucket access.

BEGIN;

-- ============================================================
-- Listing delivery mode
-- ============================================================
-- Existing rows default to 'download' so earlier listings and purchases keep working unchanged.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS delivery_mode TEXT NOT NULL DEFAULT 'download'
  CHECK (delivery_mode IN ('download', 'read_only'));

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS read_only_since TIMESTAMPTZ;

-- ============================================================
-- Prepared reader documents
-- ============================================================
-- One row per product. `version` is derived from the file id + storage path so replacing the PDF
-- invalidates cached page metadata without touching existing rendered assets (they are keyed by
-- version in the reader_assets bucket).
CREATE TABLE IF NOT EXISTS public.product_reader_docs (
  product_id TEXT PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  source_path TEXT NOT NULL,
  version TEXT NOT NULL,
  page_count INT NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  pages JSONB NOT NULL DEFAULT '[]'::jsonb,
  title TEXT,
  author TEXT,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'failed')),
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.product_reader_docs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_reader_docs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_reader_docs TO service_role;

-- ============================================================
-- Reading progress (resume where the buyer left off)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.product_reading_progress (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  page INT NOT NULL CHECK (page >= 1),
  percent REAL NOT NULL DEFAULT 0 CHECK (percent >= 0 AND percent <= 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, product_id)
);

ALTER TABLE public.product_reading_progress ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_reading_progress FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_reading_progress TO service_role;

-- ============================================================
-- Cached page images
-- ============================================================
-- Private bucket; only the service role writes rendered page/thumbnail WebPs. The browser fetches
-- them through `/api/reader/page` after the entitlement check, never from Storage directly.
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('reader_assets', 'reader_assets', false, 52428800)
ON CONFLICT (id) DO NOTHING;

COMMIT;
