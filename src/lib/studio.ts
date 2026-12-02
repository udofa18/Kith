/**
 * Creator Studio data access.
 *
 * Supabase is the source of truth for listings, orders, buyers and balances. These helpers assume
 * the Phase 1 migration is applied: creators can read their own orders, purchases and refunds, and
 * `creator_storefronts` holds the public shop identity.
 */
import { supabase } from '../supabase';
import { type MarketProduct } from './marketplace';
import { handleFormatError } from './storefrontHandle';

export type StudioProductStatus = 'draft' | 'published' | 'paused' | 'archived';

export interface StudioProduct extends MarketProduct {
  description?: string | null;
  tags?: string[] | null;
  what_included?: string[] | null;
  refund_policy?: string | null;
  updated_at: string | null;
  published_at: string | null;
  promoted_until?: string | null;
}

const STUDIO_PRODUCT_COLUMNS =
  'id, slug, title, tagline, product_type, cover_url, creator_name, creator_uid, price_cents, currency, fee_payer, pricing_mode, deposit_percent, deposit_amount_cents, min_hours, sales_count, rating_avg, rating_count, status, visibility, created_at, updated_at, published_at, promoted_until, description, what_included, refund_policy, tags';

export async function fetchStudioProducts(uid: string): Promise<StudioProduct[]> {
  if (!supabase) throw new Error('Marketplace is not available right now');
  const { data, error } = await supabase
    .from('products')
    .select(STUDIO_PRODUCT_COLUMNS)
    .eq('creator_uid', uid)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as StudioProduct[];
}

export async function updateProductStatus(
  productId: string,
  status: StudioProductStatus,
): Promise<void> {
  if (!supabase) throw new Error('Marketplace is not available right now');
  const { error } = await supabase.from('products').update({ status }).eq('id', productId);
  if (error) throw error;
}

export async function deleteStudioProduct(productId: string): Promise<void> {
  if (!supabase) throw new Error('Marketplace is not available right now');
  const { error } = await supabase.from('products').delete().eq('id', productId);
  if (error) throw error;
}

/* ------------------------------------------------------------------ Orders */

export type StudioOrderStatus = 'pending' | 'paid' | 'failed' | 'refunded' | 'partially_refunded';

export interface StudioBuyer {
  id: string;
  username: string | null;
  displayName: string | null;
  photoUrl: string | null;
}

export interface StudioOrderItem {
  id: string;
  productId: string;
  title: string;
  coverUrl: string | null;
  productType: string | null;
  unitPriceCents: number;
  platformFeeCents: number;
  creatorAmountCents: number;
  refundedCents: number;
  refundedCreatorCents: number;
  currency: string;
}

export interface StudioRefund {
  id: string;
  orderId: string;
  orderItemId: string;
  amountCents: number;
  creatorAmountCents: number;
  currency: string;
  reason: string;
  status: 'pending' | 'succeeded' | 'failed';
  failureReason: string | null;
  createdAt: string;
}

export interface StudioOrder {
  id: string;
  buyerId: string;
  buyer: StudioBuyer | null;
  status: StudioOrderStatus;
  currency: string;
  /** Whole-order total, including other creators' items when present. */
  totalCents: number;
  provider: string;
  paidAt: string | null;
  createdAt: string;
  items: StudioOrderItem[];
  /** What the buyer paid for this creator's items. */
  creatorGrossCents: number;
  /** Creator share after platform fees and refunds. */
  creatorNetCents: number;
  refundedCents: number;
  ownedEntireOrder: boolean;
}

interface RawOrderItem {
  id: string;
  order_id: string;
  product_id: string;
  unit_price_cents: number;
  platform_fee_cents: number;
  creator_amount_cents: number;
  currency: string;
  products:
    | { title: string | null; cover_url: string | null; product_type: string | null }
    | Array<{ title: string | null; cover_url: string | null; product_type: string | null }>
    | null;
}

function firstProduct(row: RawOrderItem['products']) {
  return Array.isArray(row) ? (row[0] ?? null) : row;
}

/** Orders that contain at least one item sold by `uid`, with refund state folded in. */
export async function fetchStudioOrders(uid: string): Promise<StudioOrder[]> {
  if (!supabase) throw new Error('Marketplace is not available right now');

  const { data: itemRows, error: itemsError } = await supabase
    .from('order_items')
    .select(
      'id, order_id, product_id, unit_price_cents, platform_fee_cents, creator_amount_cents, currency, products(title, cover_url, product_type)',
    )
    .eq('creator_id', uid)
    .order('created_at', { ascending: false });
  if (itemsError) throw itemsError;
  const items = (itemRows ?? []) as unknown as RawOrderItem[];
  if (items.length === 0) return [];

  const orderIds = [...new Set(items.map(item => item.order_id))];
  const [ordersResult, refundsResult] = await Promise.all([
    supabase
      .from('orders')
      .select('id, buyer_id, status, currency, total_cents, provider, paid_at, created_at')
      .in('id', orderIds),
    supabase
      .from('order_refunds')
      .select('id, order_id, order_item_id, amount_cents, creator_amount_cents, currency, reason, status, failure_reason, created_at')
      .eq('creator_id', uid)
      .in('order_id', orderIds),
  ]);
  if (ordersResult.error) throw ordersResult.error;
  // A deployment running the previous migration has no refund table yet; orders still work.
  const refundRows = refundsResult.error ? [] : ((refundsResult.data ?? []) as Array<Record<string, any>>);

  const orderRows = (ordersResult.data ?? []) as Array<Record<string, any>>;
  const buyerIds = [...new Set(orderRows.map(order => order.buyer_id).filter(Boolean))];
  let buyers: Array<Record<string, any>> = [];
  if (buyerIds.length > 0) {
    const { data, error } = await supabase
      .from('users')
      .select('id, username, display_name, photo_url')
      .in('id', buyerIds);
    if (error) throw error;
    buyers = data ?? [];
  }
  const buyerById = new Map(buyers.map(buyer => [buyer.id, buyer]));

  // Also count every line on the order so "you own the whole order" is accurate.
  const { data: allItems, error: allItemsError } = await supabase
    .from('order_items')
    .select('id, order_id, creator_id')
    .in('order_id', orderIds);
  if (allItemsError) throw allItemsError;
  const ownersByOrder = new Map<string, Set<string>>();
  for (const row of allItems ?? []) {
    const owners = ownersByOrder.get(row.order_id) ?? new Set<string>();
    owners.add(row.creator_id);
    ownersByOrder.set(row.order_id, owners);
  }

  const refundsByItem = new Map<string, StudioRefund[]>();
  for (const row of refundRows) {
    const refund: StudioRefund = {
      id: row.id,
      orderId: row.order_id,
      orderItemId: row.order_item_id,
      amountCents: Number(row.amount_cents ?? 0),
      creatorAmountCents: Number(row.creator_amount_cents ?? 0),
      currency: row.currency,
      reason: row.reason ?? 'other',
      status: row.status,
      failureReason: row.failure_reason ?? null,
      createdAt: row.created_at,
    };
    refundsByItem.set(refund.orderItemId, [...(refundsByItem.get(refund.orderItemId) ?? []), refund]);
  }

  const itemsByOrder = new Map<string, RawOrderItem[]>();
  for (const item of items) {
    itemsByOrder.set(item.order_id, [...(itemsByOrder.get(item.order_id) ?? []), item]);
  }

  const orders: StudioOrder[] = [];
  for (const row of orderRows) {
    const orderItems = itemsByOrder.get(row.id) ?? [];
    if (orderItems.length === 0) continue;
    const mappedItems: StudioOrderItem[] = orderItems.map(item => {
      const product = firstProduct(item.products);
      const refunds = refundsByItem.get(item.id) ?? [];
      const settled = refunds.filter(refund => refund.status === 'succeeded');
      const refundedCents = settled.reduce((sum, refund) => sum + refund.amountCents, 0);
      const refundedCreatorCents = settled.reduce((sum, refund) => sum + refund.creatorAmountCents, 0);
      return {
        id: item.id,
        productId: item.product_id,
        title: product?.title ?? 'Listing',
        coverUrl: product?.cover_url ?? null,
        productType: product?.product_type ?? null,
        unitPriceCents: Number(item.unit_price_cents ?? 0),
        platformFeeCents: Number(item.platform_fee_cents ?? 0),
        creatorAmountCents: Number(item.creator_amount_cents ?? 0),
        refundedCents,
        refundedCreatorCents,
        currency: item.currency,
      };
    });

    const creatorGrossCents = mappedItems.reduce((sum, item) => sum + item.unitPriceCents, 0);
    const refundedCents = mappedItems.reduce((sum, item) => sum + item.refundedCents, 0);
    const creatorNetCents = mappedItems.reduce(
      (sum, item) => sum + item.creatorAmountCents - item.refundedCreatorCents,
      0,
    );
    const owners = ownersByOrder.get(row.id) ?? new Set<string>();

    orders.push({
      id: row.id,
      buyerId: row.buyer_id,
      buyer: buyerById.has(row.buyer_id)
        ? {
            id: row.buyer_id,
            username: buyerById.get(row.buyer_id)?.username ?? null,
            displayName: buyerById.get(row.buyer_id)?.display_name ?? null,
            photoUrl: buyerById.get(row.buyer_id)?.photo_url ?? null,
          }
        : null,
      status: row.status,
      currency: row.currency,
      totalCents: Number(row.total_cents ?? 0),
      provider: row.provider,
      paidAt: row.paid_at,
      createdAt: row.created_at,
      items: mappedItems,
      creatorGrossCents,
      creatorNetCents,
      refundedCents,
      ownedEntireOrder: owners.size === 1 && owners.has(uid),
    });
  }

  return orders.sort(
    (a, b) => new Date(b.paidAt ?? b.createdAt).getTime() - new Date(a.paidAt ?? a.createdAt).getTime(),
  );
}

export interface StudioCustomer {
  id: string;
  username: string | null;
  displayName: string | null;
  photoUrl: string | null;
  itemCount: number;
  orderCount: number;
  spendCents: number;
  lastOrderAt: string;
  currency: string;
}

/** Buyer rollup for one creator, derived from the same orders the studio already loads. */
export function buildStudioCustomers(orders: StudioOrder[]): StudioCustomer[] {
  const customers = new Map<string, StudioCustomer>();
  for (const order of orders) {
    if (order.status !== 'paid' && order.status !== 'partially_refunded' && order.status !== 'refunded') {
      continue;
    }
    if (order.items.length === 0) continue;
    // One row per buyer and currency: adding naira and dollars into a single spend figure would
    // misreport both. A buyer with legacy dollar orders simply appears once per currency.
    const key = `${order.buyerId}:${order.currency}`;
    const existing = customers.get(key);
    const spent = order.items.reduce((sum, item) => sum + Math.max(0, item.unitPriceCents - item.refundedCents), 0);
    const when = order.paidAt ?? order.createdAt;
    if (existing) {
      existing.itemCount += order.items.length;
      existing.orderCount += 1;
      existing.spendCents += spent;
      if (new Date(when) > new Date(existing.lastOrderAt)) existing.lastOrderAt = when;
    } else {
      customers.set(key, {
        id: order.buyerId,
        username: order.buyer?.username ?? null,
        displayName: order.buyer?.displayName ?? null,
        photoUrl: order.buyer?.photoUrl ?? null,
        itemCount: order.items.length,
        orderCount: 1,
        spendCents: spent,
        lastOrderAt: when,
        currency: order.currency,
      });
    }
  }
  return [...customers.values()].sort(
    (a, b) => new Date(b.lastOrderAt).getTime() - new Date(a.lastOrderAt).getTime(),
  );
}

/* ------------------------------------------------------------------ Refunds */

/**
 * Preview of how much of a refund comes out of the creator's share. Mirrors the server rule: the
 * platform keeps its fee, and the last instalment uses the exact remaining creator amount.
 */
export function refundCreatorShare(
  creatorRemainingCents: number,
  unitPriceCents: number,
  amountCents: number,
  remainingCents: number,
): number {
  if (creatorRemainingCents <= 0 || unitPriceCents <= 0 || amountCents <= 0) return 0;
  if (amountCents >= remainingCents) return creatorRemainingCents;
  return Math.min(
    creatorRemainingCents,
    Math.floor((creatorRemainingCents * amountCents) / unitPriceCents),
  );
}

/* -------------------------------------------------------------- Storefront */

export interface CreatorStorefront {
  user_id: string;
  handle: string;
  headline: string;
  bio: string;
  banner_url: string | null;
  support_email: string | null;
  response_time: string;
  refund_policy: string;
  license_terms: string;
  service_terms: string;
  accent_color: string | null;
  updated_at: string;
}

const STOREFRONT_COLUMNS =
  'user_id, handle, headline, bio, banner_url, support_email, response_time, refund_policy, license_terms, service_terms, accent_color, updated_at';

export async function fetchStorefront(uid: string): Promise<CreatorStorefront | null> {
  if (!supabase || !uid) return null;
  const { data, error } = await supabase
    .from('creator_storefronts')
    .select(STOREFRONT_COLUMNS)
    .eq('user_id', uid)
    .maybeSingle();
  if (error) {
    // The storefront table may not be deployed yet; profile pages keep using Firestore.
    if (/does not exist|relation/i.test(error.message)) return null;
    throw error;
  }
  return (data as CreatorStorefront | null) ?? null;
}

export async function fetchStorefrontByHandle(handle: string): Promise<CreatorStorefront | null> {
  if (!supabase || !handle) return null;
  const clean = handle.replace(/^@/, '').trim().toLowerCase();
  if (!clean) return null;
  const { data, error } = await supabase
    .from('creator_storefronts')
    .select(STOREFRONT_COLUMNS)
    .eq('handle', clean)
    .maybeSingle();
  if (error) {
    if (/does not exist|relation/i.test(error.message)) return null;
    throw error;
  }
  return (data as CreatorStorefront | null) ?? null;
}

export type StorefrontPatch = Partial<
  Pick<
    CreatorStorefront,
    | 'handle'
    | 'headline'
    | 'bio'
    | 'banner_url'
    | 'support_email'
    | 'response_time'
    | 'refund_policy'
    | 'license_terms'
    | 'service_terms'
    | 'accent_color'
  >
>;

export async function saveStorefront(uid: string, patch: StorefrontPatch): Promise<CreatorStorefront> {
  if (!supabase) throw new Error('Storefront settings are not available right now');
  const clean: StorefrontPatch = { ...patch };
  if (clean.handle !== undefined) clean.handle = clean.handle.trim().toLowerCase();
  if (clean.support_email !== undefined) {
    clean.support_email = clean.support_email?.trim() || null;
  }
  if (clean.banner_url !== undefined) {
    clean.banner_url = clean.banner_url?.trim() || null;
  }
  if (clean.accent_color !== undefined) {
    clean.accent_color = clean.accent_color?.trim() || null;
  }

  const { data, error } = await supabase
    .from('creator_storefronts')
    .upsert({ user_id: uid, ...clean }, { onConflict: 'user_id' })
    .select(STOREFRONT_COLUMNS)
    .single();
  if (error) throw error;
  return data as CreatorStorefront;
}

export { HANDLE_RE, RESERVED_HANDLES } from './storefrontHandle';

export type HandleCheck = { available: boolean; reason?: string };

/** A handle is free when neither a storefront nor a profile username already uses it. */
export async function checkHandle(handle: string, uid: string): Promise<HandleCheck> {
  const clean = handle.trim().toLowerCase();
  const formatError = handleFormatError(clean);
  if (formatError) return { available: false, reason: formatError };
  if (!supabase) return { available: false, reason: 'Storefront settings are not available right now.' };

  const [storefrontResult, userResult] = await Promise.all([
    supabase.from('creator_storefronts').select('user_id').eq('handle', clean).maybeSingle(),
    // `ilike` finds case variants; verify the exact lowercase match in JS so `_` is not treated as
    // a SQL wildcard and a near-miss username does not block a free handle.
    supabase.from('users').select('id, username').ilike('username', clean).limit(20),
  ]);

  const owner = storefrontResult.data?.user_id;
  if (owner && owner !== uid) return { available: false, reason: 'That handle is already taken.' };
  const usernameOwner = (userResult.data ?? []).find(
    row => String(row.username ?? '').toLowerCase() === clean,
  )?.id;
  if (usernameOwner && usernameOwner !== uid) {
    return { available: false, reason: 'That handle belongs to another member.' };
  }
  return { available: true };
}

/* ----------------------------------------------------------------- Exports */

/** Quotes one CSV cell. Spreadsheet formulas are defused so a buyer name cannot run in Excel. */
export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function customersToCsv(customers: StudioCustomer[]): string {
  const header = ['Name', 'Handle', 'Orders', 'Items', 'Spent', 'Currency', 'Last order'];
  const rows = customers.map(customer => [
    customer.displayName ?? customer.username ?? customer.id,
    customer.username ?? '',
    customer.orderCount,
    customer.itemCount,
    (customer.spendCents / 100).toFixed(2),
    customer.currency,
    customer.lastOrderAt,
  ]);
  return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
}
