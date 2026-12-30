import { auth } from '../firebase';
import { supabase } from '../supabase';
import { toMinorUnits } from './payments';
import { fetchProductDetail, makeProductSlug, type ProductDetail } from './marketplace';
import { nextReadOnlySince, type DeliveryMode } from './readerPolicy';

export interface ProductSaveInput {
  id: string;
  slug?: string;
  title: string;
  tagline: string;
  description: string;
  productType: string;
  tags: string[];
  /** Major units, exactly as typed by the seller. */
  price: number;
  currency: 'NGN' | 'USD';
  /** Who absorbs the platform fee: the seller's payout, or the buyer at checkout. */
  feePayer: 'seller' | 'buyer';
  /** Service pricing. Non-service listings save 'fixed' with no deposit or hour settings. */
  pricingMode: 'fixed' | 'deposit' | 'hourly';
  depositPercent: number | null;
  depositAmountCents: number | null;
  minHours: number | null;
  coverUrl: string;
  /** PDFs default to `read_only`; sellers can opt into `download`. Non-PDF files always download. */
  deliveryMode: DeliveryMode;
  status: 'draft' | 'published' | 'paused' | 'archived';
  visibility: 'public' | 'unlisted';
  whatIncluded: string[];
  license: string;
  refundPolicy: string;
}

export interface LessonInput {
  /** Set for lessons that already exist in the database. */
  id?: string;
  section_title: string;
  title: string;
  content: string | null;
  duration_seconds: number | null;
  is_preview: boolean;
  position: number;
}

/**
 * Storage paths come from two generations of uploads:
 *   Firebase: .../o/<encoded storage path>?alt=media&token=...
 *   Supabase: supabase://<bucket>/<key> (private files) or .../object/public/<bucket>/<key>
 * Supabase paths keep the `supabase://` marker so the download API knows which backend to ask;
 * legacy Firebase paths stay as plain `<folder>/<key>`.
 */
function storagePathFromUrl(url?: string): string | null {
  if (!url) return null;
  const marker = url.match(/^supabase:\/\/([^/]+)\/(.+)$/);
  if (marker) return `supabase://${marker[1]}/${marker[2]}`;
  const publicUrl = url.match(/\/storage\/v1\/object\/public\/([^/]+)\/([^?]+)/);
  if (publicUrl) return `supabase://${publicUrl[1]}/${decodeURIComponent(publicUrl[2])}`;
  const firebase = url.match(/\/o\/([^?]+)/);
  return firebase ? decodeURIComponent(firebase[1]) : null;
}

/**
 * Saves the listing itself. Supabase is the only store for marketplace products now; Firestore is
 * no longer written here. The returned slug is what the public page and share links use.
 */
export async function saveProductRecord(input: ProductSaveInput): Promise<{ id: string; slug: string }> {
  const user = auth.currentUser;
  if (!supabase || !user) throw new Error('Store is not available right now');

  const slug = input.slug?.trim() || makeProductSlug(input.title, input.id);
  const priceCents = input.price > 0 ? toMinorUnits(input.price, input.currency) : 0;

  // `read_only_since` is the cutoff for grandfathered downloads: entering read-only starts it,
  // staying read-only preserves it, and going back to download clears it.
  const { data: current, error: currentError } = await supabase
    .from('products')
    .select('delivery_mode, read_only_since')
    .eq('id', input.id)
    .maybeSingle();
  if (currentError) throw new Error(currentError.message);
  const readOnlySince = nextReadOnlySince(current, input.deliveryMode);

  const { error } = await supabase.from('products').upsert(
    {
      id: input.id,
      slug,
      creator_uid: user.uid,
      creator_name: user.displayName || 'Anonymous',
      title: input.title,
      tagline: input.tagline,
      description: input.description,
      product_type: input.productType,
      category: input.productType,
      tags: input.tags,
      price_cents: priceCents,
      currency: input.currency,
      fee_payer: input.feePayer,
      pricing_mode: input.pricingMode,
      deposit_percent: input.depositPercent,
      deposit_amount_cents: input.depositAmountCents,
      min_hours: input.minHours,
      cover_url: input.coverUrl.startsWith('https://') ? input.coverUrl : null,
      delivery_mode: input.deliveryMode,
      read_only_since: readOnlySince,
      status: input.status,
      visibility: input.visibility,
      what_included: input.whatIncluded,
      license: input.license.trim() || null,
      refund_policy: input.refundPolicy.trim() || null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'id' },
  );
  if (error) throw new Error(error.message);
  return { id: input.id, slug };
}

/**
 * Keeps the downloadable file in sync without deleting and re-inserting it on every save. A
 * replaced file is swapped; an unchanged one is left alone so the row (and its id) stays stable.
 */
export async function syncProductFile(
  productId: string,
  file: { fileUrl: string; fileName?: string; mimeType?: string; sizeBytes?: number } | null,
): Promise<void> {
  if (!supabase) throw new Error('Store is not available right now');
  const storagePath = storagePathFromUrl(file?.fileUrl);
  if (!storagePath) return;

  // storage_path is hidden from clients by column-level grants; owners read it
  // through this RPC so the unchanged-file fast path still works.
  const { data: existing, error: readError } = await supabase.rpc('get_product_file_meta', {
    p_product_id: productId,
  });
  if (readError) throw new Error(readError.message);
  const current = Array.isArray(existing) ? existing[0] : existing;
  if (current?.storage_path === storagePath) return;

  const { error: deleteError } = await supabase.from('product_files').delete().eq('product_id', productId);
  if (deleteError) throw new Error(deleteError.message);

  const fileName =
    file?.fileName?.trim() ||
    storagePath.split('/').pop()?.replace(/^\d+_/, '') ||
    'download';

  const { error } = await supabase.from('product_files').insert({
    product_id: productId,
    storage_path: storagePath,
    file_name: fileName,
    mime_type: file?.mimeType ?? null,
    size_bytes: file?.sizeBytes ?? 0,
    position: 0,
  });
  if (error) throw new Error(error.message);
}

/** Loads a listing for the editor, by slug or legacy id. */
export async function loadProductForEdit(idOrSlug: string): Promise<ProductDetail | null> {
  return fetchProductDetail(idOrSlug);
}

/**
 * Saves the curriculum. Existing lessons keep their ids, so buyers' progress survives edits.
 * Lessons removed in the editor are deleted; their progress goes with them.
 */
export async function syncLessons(productId: string, lessons: LessonInput[], removedIds: string[]): Promise<void> {
  if (!supabase) throw new Error('Store is not available right now');

  if (removedIds.length > 0) {
    const { error } = await supabase.from('product_lessons').delete().in('id', removedIds).eq('product_id', productId);
    if (error) throw new Error(error.message);
  }

  const existing = lessons.filter(l => l.id).map(l => ({ ...l, product_id: productId }));
  const fresh = lessons.filter(l => !l.id).map(l => ({ ...l, product_id: productId }));

  if (existing.length > 0) {
    const { error } = await supabase.from('product_lessons').upsert(existing, { onConflict: 'id' });
    if (error) throw new Error(error.message);
  }
  if (fresh.length > 0) {
    const { error } = await supabase.from('product_lessons').insert(fresh);
    if (error) throw new Error(error.message);
  }
}

export async function loadLessons(productId: string): Promise<Array<LessonInput & { id: string }>> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('product_lessons')
    .select('id, section_title, title, content, duration_seconds, is_preview, position')
    .eq('product_id', productId)
    .order('position', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as Array<LessonInput & { id: string }>;
}

export interface ProductFileMeta {
  storage_path: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
}

/** The first downloadable file, so the editor can show what buyers will get. */
export async function loadProductFile(productId: string): Promise<ProductFileMeta | null> {
  if (!supabase) return null;
  // Owners read storage_path through an owner-only RPC; the table's column-level
  // grants keep it hidden from buyers.
  const { data, error } = await supabase.rpc('get_product_file_meta', {
    p_product_id: productId,
  });
  if (error) return null;
  const row = Array.isArray(data) ? data[0] : data;
  return (row as ProductFileMeta | null) ?? null;
}
