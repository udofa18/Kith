-- Fix product file access for listing editors.
--
-- product_files intentionally hides storage_path from buyers with column-level
-- SELECT grants. That also hid it from owners, so saving and reloading a
-- listing failed with "permission denied for table product_files".
--
-- Owners (and admins) now read file metadata through a SECURITY DEFINER RPC.
-- Buyers keep the column-level view and never see storage_path.

GRANT INSERT, UPDATE, DELETE ON public.product_files TO authenticated;

CREATE OR REPLACE FUNCTION public.get_product_file_meta(p_product_id TEXT)
RETURNS TABLE (
  storage_path TEXT,
  file_name TEXT,
  mime_type TEXT,
  size_bytes BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pf.storage_path, pf.file_name, pf.mime_type, pf.size_bytes
  FROM public.product_files pf
  WHERE pf.product_id = p_product_id
    AND (public.owns_product(pf.product_id) OR public.is_admin())
  ORDER BY pf.position ASC, pf.created_at ASC
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.get_product_file_meta(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_file_meta(TEXT) TO authenticated, service_role;
