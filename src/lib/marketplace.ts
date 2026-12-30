import { supabase } from '../supabase';
import { computePlatformFeeCents } from './payments';

export const PRODUCT_TYPES = [
  { id: 'all', label: 'All' },
  { id: 'course', label: 'Courses' },
  { id: 'ebook', label: 'E-books' },
  { id: 'template', label: 'Templates' },
  { id: 'asset', label: 'Design assets' },
  { id: 'app', label: 'Apps & tools' },
  { id: 'service', label: 'Services' },
  { id: 'music', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'other', label: 'Other' },
] as const;

/**
 * Buyer-facing grouping used by the editor's type picker. A listing still stores a single type;
 * the family only decides how the options are organised, so adding a type never changes storage.
 */
export const PRODUCT_FAMILIES = [
  { id: 'download', label: 'Download', hint: 'Files buyers keep', types: ['ebook', 'template', 'asset'] },
  { id: 'knowledge', label: 'Knowledge', hint: 'Lessons and video', types: ['course', 'video'] },
  { id: 'listening', label: 'Listening', hint: 'Music and audio', types: ['music'] },
  { id: 'tool', label: 'Tool', hint: 'Apps and access', types: ['app'] },
  { id: 'service', label: 'Service', hint: 'Scoped work', types: ['service'] },
  { id: 'other', label: 'Other', hint: 'Anything else', types: ['other'] },
] as const;

/**
 * Visual identity for each listing type in the editor's picker. The emoji and accent make the
 * choice scannable at a glance, while the blurb explains what the buyer actually gets.
 */
export const PRODUCT_TYPE_META: Record<string, { emoji: string; blurb: string; accent: string }> = {
  course: { emoji: '📚', blurb: 'Structured lessons people work through', accent: 'var(--ds-brand-lilac)' },
  ebook: { emoji: '📖', blurb: 'A book or guide to read and keep', accent: 'var(--ds-brand-amber)' },
  template: { emoji: '🧩', blurb: 'Ready-made layouts you can reuse', accent: 'var(--ds-brand-sky)' },
  asset: { emoji: '🎨', blurb: 'Fonts, icons, presets and packs', accent: 'var(--ds-brand-blush)' },
  app: { emoji: '⚡', blurb: 'Tools, access or software', accent: 'var(--ds-brand-mint)' },
  service: { emoji: '🤝', blurb: 'Scoped work you deliver', accent: 'var(--ds-brand-coral)' },
  music: { emoji: '🎧', blurb: 'Tracks, loops and sound packs', accent: '#f0a6e0' },
  video: { emoji: '🎬', blurb: 'Footage, tutorials and edits', accent: '#ff9f7a' },
  other: { emoji: '✨', blurb: 'Anything else you make', accent: '#c9c2d8' },
};

export type ProductType = (typeof PRODUCT_TYPES)[number]['id'];
export type PriceFilter = 'any' | 'free' | 'paid';
export type SortKey = 'new' | 'popular' | 'rating' | 'price-asc' | 'price-desc';

export const SORTS: Array<{ id: SortKey; label: string }> = [
  { id: 'new', label: 'Newest' },
  { id: 'popular', label: 'Most sold' },
  { id: 'rating', label: 'Top rated' },
  { id: 'price-asc', label: 'Price: low to high' },
  { id: 'price-desc', label: 'Price: high to low' },
];

export interface MarketProduct {
  id: string;
  slug: string | null;
  title: string;
  tagline?: string | null;
  product_type: string | null;
  cover_url: string | null;
  creator_name: string | null;
  creator_uid: string;
  price_cents: number;
  currency: string;
  /** Who absorbs the platform fee. Absent on legacy rows, which behave as 'seller'. */
  fee_payer?: string | null;
  /** Service pricing. Ignored for non-service listings, which always behave as 'fixed'. */
  pricing_mode?: string | null;
  deposit_percent?: number | null;
  deposit_amount_cents?: number | null;
  min_hours?: number | null;
  /** PDF delivery: `read_only` reads in Kith; absent/`download` allows the original file. */
  delivery_mode?: string | null;
  read_only_since?: string | null;
  sales_count: number;
  rating_avg: number | string | null;
  rating_count: number;
  created_at: string;
  /** Only set for the owner's own listings, so cards can flag drafts and unlisted work. */
  status?: string;
  visibility?: string;
}

export interface MarketQuery {
  search: string;
  type: ProductType;
  price: PriceFilter;
  sort: SortKey;
}

/** Columns safe to show on any public surface. */
export const MARKET_COLUMNS =
  'id, slug, title, tagline, product_type, cover_url, creator_name, creator_uid, price_cents, currency, fee_payer, pricing_mode, deposit_percent, deposit_amount_cents, min_hours, delivery_mode, read_only_since, sales_count, rating_avg, rating_count, status, visibility, created_at';

export type PricingMode = 'fixed' | 'deposit' | 'hourly';

interface PricedProduct {
  price_cents: number;
  fee_payer?: string | null;
  product_type?: string | null;
  pricing_mode?: string | null;
  deposit_percent?: number | null;
  deposit_amount_cents?: number | null;
  min_hours?: number | null;
}

/** Service pricing mode, defaulting to a single fixed price. Non-services are always fixed. */
export function pricingModeOf(product: Pick<PricedProduct, 'product_type' | 'pricing_mode'>): PricingMode {
  if (product.product_type !== 'service') return 'fixed';
  return product.pricing_mode === 'deposit' || product.pricing_mode === 'hourly'
    ? product.pricing_mode
    : 'fixed';
}

/** The amount collected now, before the platform fee: list/scope price, deposit or minimum hours. */
export function sellerDueCents(product: PricedProduct): number {
  const list = Number.isFinite(product.price_cents) ? Math.max(0, Math.round(product.price_cents)) : 0;
  const mode = pricingModeOf(product);
  if (mode === 'deposit') {
    const fixed = Number(product.deposit_amount_cents);
    if (Number.isFinite(fixed) && fixed > 0) return Math.min(Math.round(fixed), list);
    const percent = Number(product.deposit_percent);
    const pct = Number.isFinite(percent) && percent > 0 && percent <= 100 ? Math.round(percent) : 50;
    // Half-up, matching the server's integer percentage calc.
    return Math.floor((list * pct + 50) / 100);
  }
  if (mode === 'hourly') {
    const hours = Math.max(1, Math.round(Number(product.min_hours) || 1));
    const due = list * hours;
    return Number.isSafeInteger(due) ? due : list;
  }
  return list;
}

/**
 * What a buyer is charged now for a listing. When the buyer covers the platform fee, every
 * buyer-facing price shows the fee-inclusive amount. Checkout is still priced by the server.
 */
export function buyerPriceCents(product: PricedProduct): number {
  const due = sellerDueCents(product);
  return product.fee_payer === 'buyer' ? due + computePlatformFeeCents(due) : due;
}

/** Fee-inclusive hourly figure for an hourly service, for display only. */
export function buyerHourlyCents(product: PricedProduct): number {
  const hours = Math.max(1, Math.round(Number(product.min_hours) || 1));
  return Math.round(buyerPriceCents(product) / hours);
}

/** Public URL for a listing. Slugs are stable; the id is a fallback for legacy rows. */
export function productHref(product: Pick<MarketProduct, 'id' | 'slug'>): string {
  return `/products/${product.slug || product.id}`;
}

/** Lowercase, hyphenated, accent-stripped text. */
export function slugify(text: string): string {
  const base = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || 'product';
}

/**
 * A slug that is stable for the life of the listing. The short id suffix keeps two creators from
 * colliding when they both publish "Design system", without a round-trip to the database.
 */
export function makeProductSlug(title: string, id: string): string {
  const suffix = id.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase() || 'kith';
  return `${slugify(title)}-${suffix}`;
}

/** Strips characters that have meaning in PostgREST filter syntax. */
function cleanSearch(term: string): string {
  return term.replace(/[%_,()*]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** One page of published products. Only the public columns are read. */
export async function fetchProducts(query: MarketQuery, from: number, to: number) {
  if (!supabase) return { rows: [] as MarketProduct[], hasMore: false, error: 'Marketplace is not available right now' };

  let q = supabase
    .from('products')
    .select(MARKET_COLUMNS)
    .eq('status', 'published')
    .eq('visibility', 'public');
  if (query.type !== 'all') q = q.eq('product_type', query.type);
  if (query.price === 'free') q = q.eq('price_cents', 0);
  if (query.price === 'paid') q = q.gt('price_cents', 0);

  const term = cleanSearch(query.search);
  if (term) q = q.or(`title.ilike.%${term}%,description.ilike.%${term}%,creator_name.ilike.%${term}%`);

  switch (query.sort) {
    case 'popular':
      q = q.order('sales_count', { ascending: false }).order('created_at', { ascending: false });
      break;
    case 'rating':
      q = q.order('rating_avg', { ascending: false }).order('rating_count', { ascending: false });
      break;
    case 'price-asc':
      q = q.order('price_cents', { ascending: true });
      break;
    case 'price-desc':
      q = q.order('price_cents', { ascending: false });
      break;
    default:
      q = q.order('created_at', { ascending: false });
  }

  // Fetch one extra row to know whether another page exists.
  const { data, error } = await q.range(from, to + 1);
  if (error) return { rows: [] as MarketProduct[], hasMore: false, error: error.message };
  const rows = (data ?? []) as MarketProduct[];
  return { rows: rows.slice(0, to - from + 1), hasMore: rows.length > to - from + 1, error: null };
}

/** Top sellers for the trending strip. Ignores the search and filters. */
export async function fetchTrending(limit = 4): Promise<MarketProduct[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('products')
    .select(MARKET_COLUMNS)
    .eq('status', 'published')
    .eq('visibility', 'public')
    .gt('sales_count', 0)
    .order('sales_count', { ascending: false })
    .limit(limit);
  return error ? [] : ((data ?? []) as MarketProduct[]);
}

export function ratingOf(p: Pick<MarketProduct, 'rating_avg' | 'rating_count'>): number | null {
  if (!p.rating_count) return null;
  const value = Number(p.rating_avg);
  return Number.isFinite(value) ? value : null;
}

export interface TopSeller {
  creator_uid: string;
  creator_name: string | null;
  product_count: number;
  total_sales: number;
  review_count: number;
  rating: number | string | null;
}

/** Ranked by total sales. Reads the public creator_leaderboard view (published products only). */
export async function fetchTopSellers(limit = 5): Promise<TopSeller[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('creator_leaderboard')
    .select('creator_uid, creator_name, product_count, total_sales, review_count, rating')
    .gt('total_sales', 0)
    .order('total_sales', { ascending: false })
    .limit(limit);
  return error ? [] : ((data ?? []) as TopSeller[]);
}

/** Products with an active promotion, newest promotion first. */
export async function fetchPromoted(limit = 3): Promise<MarketProduct[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('products')
    .select(MARKET_COLUMNS)
    .eq('status', 'published')
    .eq('visibility', 'public')
    .gt('promoted_until', new Date().toISOString())
    .order('promoted_until', { ascending: false })
    .limit(limit);
  return error ? [] : ((data ?? []) as MarketProduct[]);
}

/** A creator's listings. Drafts are only included on the owner's own profile. */
export async function fetchCreatorProducts(
  creatorUid: string,
  includeDrafts: boolean,
  limit = 24,
): Promise<MarketProduct[]> {
  if (!supabase || !creatorUid) return [];
  let q = supabase
    .from('products')
    .select(MARKET_COLUMNS)
    .eq('creator_uid', creatorUid)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (!includeDrafts) q = q.eq('status', 'published').eq('visibility', 'public');
  const { data, error } = await q;
  return error ? [] : ((data ?? []) as MarketProduct[]);
}

export async function fetchCreatorProductCount(creatorUid: string, includeDrafts: boolean): Promise<number> {
  if (!supabase || !creatorUid) return 0;
  let q = supabase
    .from('products')
    .select('id', { count: 'exact', head: true })
    .eq('creator_uid', creatorUid);
  if (!includeDrafts) q = q.eq('status', 'published').eq('visibility', 'public');
  const { count } = await q;
  return count ?? 0;
}

/** Resolves a set of product ids, used by saved items and links that predate slugs. */
export async function fetchProductsByIds(ids: string[]): Promise<MarketProduct[]> {
  if (!supabase || ids.length === 0) return [];
  const { data, error } = await supabase.from('products').select(MARKET_COLUMNS).in('id', ids);
  return error ? [] : ((data ?? []) as MarketProduct[]);
}

export interface ProductDetail extends MarketProduct {
  description: string | null;
  tags: string[] | null;
  what_included: string[] | null;
  license: string | null;
  refund_policy: string | null;
  status: string;
  visibility: string;
  updated_at: string | null;
  published_at: string | null;
}
const DETAIL_COLUMNS = `${MARKET_COLUMNS}, description, tags, what_included, license, refund_policy, status, visibility, updated_at, published_at`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve a listing by its public slug, falling back to the legacy id. Used by the product page and
 * the editor, so shared links and old /products/<id> links both keep working.
 */
export async function fetchProductDetail(idOrSlug: string): Promise<ProductDetail | null> {
  if (!supabase || !idOrSlug) return null;

  // Listing ids are UUIDs and slugs never are, so the likely column is checked first. This saves a
  // round trip in the editor, which always addresses a listing by id.
  const columns: Array<'id' | 'slug'> = UUID_RE.test(idOrSlug) ? ['id', 'slug'] : ['slug', 'id'];
  for (const column of columns) {
    const { data } = await supabase.from('products').select(DETAIL_COLUMNS).eq(column, idOrSlug).maybeSingle();
    if (data) return data as ProductDetail;
  }
  return null;
}
