-- Read-only PDF reader (Phase 2): search index, outline, bookmarks, highlights and notes.
--
-- Search text, outline metadata and per-buyer annotations are server-only: every read and write
-- goes through `/api/reader/*` with Firebase auth, so clients have no direct table access.

BEGIN;

-- ============================================================
-- Document outline + search index flag
-- ============================================================
-- `outline` stores the PDF's own bookmark tree: [{ title, page, children }]. `search_indexed`
-- stays false for Phase 1 rows so existing documents are re-inspected (lazily) on their next
-- open and gain search + TOC without changing their rendered-asset version.
ALTER TABLE public.product_reader_docs
  ADD COLUMN IF NOT EXISTS outline JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.product_reader_docs
  ADD COLUMN IF NOT EXISTS search_indexed BOOLEAN NOT NULL DEFAULT FALSE;

-- ============================================================
-- Extracted page text (per-product search index)
-- ============================================================
-- Only pages with non-empty text are stored. Rows are replaced whenever the source PDF changes.
CREATE TABLE IF NOT EXISTS public.product_reader_pages (
  product_id TEXT NOT NULL REFERENCES public.product_reader_docs(product_id) ON DELETE CASCADE,
  page INT NOT NULL CHECK (page >= 1),
  text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (product_id, page)
);

ALTER TABLE public.product_reader_pages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_reader_pages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_reader_pages TO service_role;

-- ============================================================
-- Per-buyer annotations: bookmarks, highlights and notes
-- ============================================================
-- `rects` holds normalized (0..1) page rectangles for highlights:
--   [{ x, y, width, height }], relative to the page image's top-left corner.
-- At most one bookmark exists per (user, product, page), enforced by the partial unique index.
CREATE TABLE IF NOT EXISTS public.product_reader_annotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('highlight', 'note', 'bookmark')),
  page INT NOT NULL CHECK (page >= 1),
  color TEXT NOT NULL DEFAULT 'yellow'
    CHECK (color IN ('yellow', 'green', 'blue', 'pink', 'purple')),
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 4000),
  quote TEXT NOT NULL DEFAULT '' CHECK (char_length(quote) <= 1000),
  rects JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(rects) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS product_reader_annotations_user_product_idx
  ON public.product_reader_annotations (user_id, product_id, page);

CREATE UNIQUE INDEX IF NOT EXISTS product_reader_annotations_bookmark_unique
  ON public.product_reader_annotations (user_id, product_id, page)
  WHERE kind = 'bookmark';

ALTER TABLE public.product_reader_annotations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.product_reader_annotations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.product_reader_annotations TO service_role;

COMMIT;
