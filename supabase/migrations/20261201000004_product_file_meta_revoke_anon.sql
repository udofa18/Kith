-- RPCs inherit Supabase's default EXECUTE grants, so revoke the anonymous role
-- explicitly. Only signed-in owners/admins should call this function.
REVOKE ALL ON FUNCTION public.get_product_file_meta(TEXT) FROM anon;
