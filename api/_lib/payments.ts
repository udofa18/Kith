/**
 * Payments for everything the app sells, shared by the single Vercel function
 * (api/_lib/apiApp.ts) and by server.ts in local development.
 *
 * Every paid action is an order with a `kind`. The client sends only { kind, targetId, tierId? }; the
 * server prices it from the database or Firestore. Adding a paid feature means adding a pricing rule
 * in `priceTarget` and a fulfilment step in `grantOrder`.
 *
 * Kinds:
 *   product       marketplace product → purchase (entitlement) in Supabase, sold by a creator
 *   event_ticket  paid event → registration in Firestore, sold by the host
 *   event_boost   promote an event → promotion on the event in Firestore, sold by the platform
 *
 * Providers: Stripe and Paystack both run through the same order, pricing, commission, ledger and
 * fulfilment code. PAYMENT_PROVIDER selects the deployment default; a checkout request may also
 * name a provider explicitly. A provider is never selected implicitly when its configuration is
 * missing or when it cannot charge the order currency.
 *
 * Rules that always hold:
 * - Money is in minor units (cents for USD, kobo for NGN).
 * - Access is granted only after the provider confirms payment and the reference, amount, currency,
 *   order and buyer match the database order.
 * - Fulfilment is idempotent, so webhooks and the order-status poll can both run safely.
 */
import { createHash, randomUUID } from 'crypto';
import Stripe from 'stripe';
import { FieldValue } from 'firebase-admin/firestore';
import { supabaseAdmin } from './supabaseAdmin.js';
import { callerFromAuthHeader, firebaseApp, firestoreAdmin, uidFromAuthHeader } from './firebaseApp.js';
import * as paystack from './paystack.js';
import { PaystackError } from './paystack.js';
import * as stripeApi from './stripe.js';
import { ProviderConfigError, ProviderUnavailableError } from './paymentErrors.js';
import {
  assertProviderSupportsCurrency,
  defaultPaymentProvider,
  providerAdapter,
  providerInfo,
  providersForCurrency,
  resolvePaymentProvider,
  type NormalizedPaymentResult,
  type PaymentProviderId,
} from './paymentProviders.js';
import { isSuccess, isTerminalFailure, validatePaymentResult } from './paymentValidation.js';
import {
  computeFee,
  MoneyError,
  normalizeCurrency,
  payoutAvailableAt,
  pickHeadlineCurrency,
  toMinorUnits,
} from './money.js';
import { addDaysIso, membershipExpiryFields, membershipGraceDays } from './communityBilling.js';
import {
  notifyDisputeUpdate,
  notifyLoveContributionPaid,
  notifyOrderPaid,
  notifyPaymentFailed,
  notifyPayoutUpdate,
  notifyRefundUpdate,
  notifySubscriptionUpdate,
  sendOpsAlert,
  sendPayoutAccountChangedEmail,
} from './emails.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = [
  'product',
  'event_ticket',
  'event_boost',
  'product_boost',
  'community_membership',
  'love_contribution',
  'platform_subscription',
] as const;
type OrderKind = (typeof KINDS)[number];

/** Send Love limits, in minor units. The giver chooses the amount, so the server owns the bounds. */
const LOVE_MIN_CONTRIBUTION_CENTS = 10_000; // ₦100
const LOVE_MAX_CONTRIBUTION_CENTS = 1_000_000_000; // ₦10,000,000

const DAY = 86_400_000;
/** How long sale proceeds stay on hold before a creator can withdraw them. */
const payoutHoldDays = () => Math.max(0, Number(process.env.PAYOUT_HOLD_DAYS ?? 7));
/** Smallest withdrawal, in minor units, per payout currency. */
const MIN_WITHDRAWAL_CENTS: Record<'NGN' | 'USD', number> = { NGN: 100_000, USD: 1_000 };
/** Stripe card payments are USD only. Kept for the legacy Stripe payout adapter. */
export const STRIPE_CURRENCY = 'USD';
/**
 * Payouts run through Paystack naira transfers. Set PAYOUTS_COMING_SOON=true to pause new
 * withdrawals without hiding balances, history or payout setup.
 */
export const PAYOUTS_COMING_SOON = process.env.PAYOUTS_COMING_SOON === 'true';
export const PAYOUTS_COMING_SOON_MESSAGE =
  'Payouts are paused right now. Keep selling — your earnings stay safe in your Kith balance.';
/** Event boost tiers. Prices are USD cents and live only on the server. */
export const BOOST_TIERS = {
  feed_3d: { label: 'Feed boost · 3 days', placement: 'feed', days: 3, cents: 900 },
  spotlight_3d: { label: 'Spotlight · 3 days', placement: 'spotlight', days: 3, cents: 2900 },
  spotlight_7d: { label: 'Spotlight · 7 days', placement: 'spotlight', days: 7, cents: 5900 },
} as const;
export type BoostTierId = keyof typeof BOOST_TIERS;

/** Product promotion tiers (USD cents). Shown in the sidebar of the marketplace while active. */
export const PRODUCT_PROMO_TIERS = {
  promo_7d: { label: 'Promoted · 7 days', days: 7, cents: 500 },
  promo_30d: { label: 'Promoted · 30 days', days: 30, cents: 1500 },
} as const;
export type ProductPromoTierId = keyof typeof PRODUCT_PROMO_TIERS;

/**
 * Kith Premium plans. Prices live only on the server; the browser sends a plan id (or a loose
 * tier such as "yearly"). Each plan maps to a reusable Paystack plan code.
 *
 * ₦2,500 / $4 monthly · ₦25,000 / $36 yearly. Keep the yearly figure exact even when marketing
 * copy describes it as "ten months".
 */
export const PREMIUM_PLANS = {
  monthly_ngn: {
    label: 'Kith Premium · Monthly',
    currency: 'NGN',
    amountMinor: 250_000,
    interval: 'month',
    planInterval: 'monthly',
  },
  yearly_ngn: {
    label: 'Kith Premium · Yearly',
    currency: 'NGN',
    amountMinor: 2_500_000,
    interval: 'year',
    planInterval: 'annually',
  },
  monthly_usd: {
    label: 'Kith Premium · Monthly',
    currency: 'USD',
    amountMinor: 400,
    interval: 'month',
    planInterval: 'monthly',
  },
  yearly_usd: {
    label: 'Kith Premium · Yearly',
    currency: 'USD',
    amountMinor: 3_600,
    interval: 'year',
    planInterval: 'annually',
  },
} as const;
export type PremiumPlanId = keyof typeof PREMIUM_PLANS;

export interface PaymentResult {
  status: number;
  body: Record<string, unknown>;
}
const fail = (status: number, error: string): PaymentResult => ({ status, body: { error } });

/** The deployment default provider. Throws if PAYMENT_PROVIDER has an unknown value. */
export const paymentProvider = (): PaymentProviderId => defaultPaymentProvider();
/** Platform commission in basis points. 1000 = 10%. */
const platformFeeBps = () => Number(process.env.PLATFORM_FEE_BPS ?? 1000);
const appUrl = () => process.env.APP_URL || 'http://localhost:3000';

function absoluteUrl(path: string, base: string): string {
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return new URL(path.replace(/^\//, ''), normalizedBase).toString();
}

/** Paystack has a separate, optional public base URL from Stripe. Must be a site origin. */
function providerReturnBase(provider: PaymentProviderId): string {
  if (provider !== 'paystack') return appUrl();
  const configured = process.env.PAYSTACK_CALLBACK_URL?.trim();
  if (!configured) return appUrl();
  try {
    const url = new URL(configured);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('invalid protocol');
    return configured;
  } catch {
    throw new ProviderConfigError('PAYSTACK_CALLBACK_URL must be an absolute http(s) URL.');
  }
}

function successUrlFor(
  orderId: string,
  provider: PaymentProviderId,
  returnPath: string,
  extraParams?: Record<string, string>,
): string {
  const url = new URL(absoluteUrl(returnPath, providerReturnBase(provider)));
  url.searchParams.set('order', orderId);
  url.searchParams.set('provider', provider);
  for (const [key, value] of Object.entries(extraParams ?? {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function cancelUrlFor(returnPath: string): string {
  const url = new URL(absoluteUrl(returnPath, appUrl()));
  url.searchParams.set('cancelled', '1');
  return url.toString();
}

class CheckoutError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

interface PricedTarget {
  kind: OrderKind;
  targetId: string;
  /** Seller who receives most of the money. null for platform-only sales (boosts). */
  sellerId: string | null;
  currency: 'NGN' | 'USD';
  /** What the buyer is charged. When the buyer covers the fee this includes it. */
  amountMinor: number;
  /** The seller's list amount before any fee split, when the target knows it. */
  listAmountMinor?: number;
  /** The seller's net after the fee split, when the target has already computed it. */
  sellerAmountMinor?: number;
  /** The platform fee, when the target has already computed it. */
  feeMinor?: number;
  /** Who absorbs the platform fee. Only product listings set this today. */
  feePayer?: 'seller' | 'buyer';
  title: string;
  metadata: Record<string, unknown>;
  productLines: Array<{ product_id: string; creator_id: string; unit_price_cents: number }>;
  returnPath: string;
}

interface PricedProduct {
  price_cents: number;
  product_type?: string | null;
  pricing_mode?: string | null;
  deposit_percent?: number | null;
  deposit_amount_cents?: number | null;
  min_hours?: number | null;
}

/**
 * The seller amount collected now for a service listing: the fixed total, the deposit, or the
 * hourly rate times the minimum hours. Non-service listings always collect the full price.
 *
 * Mirrors `sellerDueCents` in the browser so displayed prices and the checkout total agree.
 */
export function serviceAmountDueCents(product: PricedProduct): number {
  const list = Number.isFinite(product.price_cents) ? Math.max(0, Math.round(product.price_cents)) : 0;
  if (product.product_type !== 'service') return list;
  if (product.pricing_mode === 'deposit') {
    const fixed = Number(product.deposit_amount_cents);
    if (Number.isFinite(fixed) && fixed > 0) return Math.min(Math.round(fixed), list);
    const percent = Number(product.deposit_percent);
    const pct = Number.isFinite(percent) && percent > 0 && percent <= 100 ? Math.round(percent) : 50;
    return Math.floor((list * pct + 50) / 100);
  }
  if (product.pricing_mode === 'hourly') {
    const hours = Math.max(1, Math.round(Number(product.min_hours) || 1));
    const due = list * hours;
    return Number.isSafeInteger(due) ? due : list;
  }
  return list;
}

async function priceProduct(uid: string, productId: string): Promise<PricedTarget> {
  const db = supabaseAdmin();
  const { data: product, error } = await db
    .from('products')
    .select('id, title, creator_uid, product_type, status, price_cents, currency, fee_payer, pricing_mode, deposit_percent, deposit_amount_cents, min_hours')
    .eq('id', productId)
    .maybeSingle();
  if (error) throw error;
  if (!product || product.status !== 'published') throw new CheckoutError(404, 'Product not found');
  if (product.creator_uid === uid) throw new CheckoutError(400, "You can't buy your own product");

  const { data: owned, error: ownedError } = await db
    .from('purchases')
    .select('id')
    .eq('buyer_id', uid)
    .eq('product_id', productId)
    .eq('status', 'completed')
    .maybeSingle();
  if (ownedError) throw ownedError;
  if (owned) throw new CheckoutError(409, 'You already own this product');

  const listPriceCents = Math.max(0, Number(product.price_cents ?? 0));
  const feePayer: 'seller' | 'buyer' = product.fee_payer === 'buyer' ? 'buyer' : 'seller';
  // What the buyer is charged now: the full price, a deposit, or the hourly minimum. The fee is
  // computed from that amount, so a deposit never pays the fee on the uninvoiced remainder.
  const dueCents = serviceAmountDueCents(product);
  const feeMinor = computeFee(dueCents, platformFeeBps());
  const buyerTotalCents = feePayer === 'buyer' ? dueCents + feeMinor : dueCents;
  const sellerNetCents = feePayer === 'buyer' ? dueCents : dueCents - feeMinor;

  return {
    kind: 'product',
    targetId: product.id,
    sellerId: product.creator_uid,
    currency: normalizeCurrency(product.currency),
    amountMinor: buyerTotalCents,
    listAmountMinor: dueCents,
    sellerAmountMinor: sellerNetCents,
    feeMinor,
    feePayer,
    title: String(product.title ?? 'Product').slice(0, 120),
    metadata: {
      productId: product.id,
      feePayer,
      listAmountMinor: listPriceCents,
      amountDueMinor: dueCents,
      pricingMode: product.product_type === 'service' ? product.pricing_mode ?? 'fixed' : 'fixed',
    },
    productLines: [{ product_id: product.id, creator_id: product.creator_uid, unit_price_cents: buyerTotalCents }],
    returnPath: '/library',
  };
}

async function priceEventTicket(uid: string, eventId: string): Promise<PricedTarget> {
  const fs = firestoreAdmin();
  const event = (await fs.doc(`events/${eventId}`).get()).data();
  if (!event) throw new CheckoutError(404, 'Event not found');
  if (!event.isPaid || !(Number(event.price) > 0)) throw new CheckoutError(400, 'This event is free');
  if (event.visibility !== 'public') throw new CheckoutError(400, 'Only public events can be bought right now');
  if (new Date(event.endDate).getTime() < Date.now()) throw new CheckoutError(400, 'This event has already ended');
  if (event.hostId === uid) throw new CheckoutError(400, "You can't buy a ticket to your own event");

  const registration = await fs.doc(`events/${eventId}/registrations/${uid}`).get();
  if (registration.exists) throw new CheckoutError(409, 'You are already registered for this event');

  const currency = normalizeCurrency(event.currency ?? 'USD');
  return {
    kind: 'event_ticket',
    targetId: eventId,
    sellerId: event.hostId,
    currency,
    amountMinor: toMinorUnits(event.price, currency),
    title: String(event.title ?? 'Event ticket').slice(0, 120),
    metadata: { eventId },
    productLines: [],
    returnPath: `/events/${eventId}`,
  };
}

async function priceEventBoost(uid: string, eventId: string, tierId: string): Promise<PricedTarget> {
  const tier = BOOST_TIERS[tierId as BoostTierId];
  if (!tier) throw new CheckoutError(400, 'Unknown boost tier');

  const fs = firestoreAdmin();
  const event = (await fs.doc(`events/${eventId}`).get()).data();
  if (!event) throw new CheckoutError(404, 'Event not found');
  const isHost = event.hostId === uid || (event.coHostIds ?? []).includes(uid);
  if (!isHost) throw new CheckoutError(403, 'Only the host can boost this event');
  if (event.visibility !== 'public') throw new CheckoutError(400, 'Only public events can be boosted');
  if (event.status === 'ended' || new Date(event.endDate).getTime() < Date.now()) {
    throw new CheckoutError(400, 'This event has already ended');
  }

  return {
    kind: 'event_boost',
    targetId: eventId,
    sellerId: null,
    currency: 'USD',
    amountMinor: tier.cents,
    title: `${tier.label}: ${String(event.title ?? 'Event').slice(0, 80)}`,
    metadata: { eventId, tierId, uid },
    productLines: [],
    returnPath: `/events/${eventId}`,
  };
}

async function priceProductBoost(uid: string, productId: string, tierId: string): Promise<PricedTarget> {  const tier = PRODUCT_PROMO_TIERS[tierId as ProductPromoTierId];
  if (!tier) throw new CheckoutError(400, 'Unknown promotion tier');

  const { data: product, error } = await supabaseAdmin()
    .from('products')
    .select('id, title, creator_uid, status')
    .eq('id', productId)
    .maybeSingle();
  if (error) throw error;
  if (!product || product.status !== 'published') throw new CheckoutError(404, 'Product not found');
  if (product.creator_uid !== uid) throw new CheckoutError(403, 'Only the creator can promote this product');

  return {
    kind: 'product_boost',
    targetId: product.id,
    sellerId: null,
    currency: 'USD',
    amountMinor: tier.cents,
    title: `${tier.label}: ${String(product.title ?? 'Product').slice(0, 80)}`,
    metadata: { productId: product.id, tierId, uid },
    productLines: [],
    returnPath: '/dashboard',
  };
}

/**
 * The joining fee stored on a community. Real-money fees are charged in naira; XP fees stay on the
 * legacy client-side XP transfer path. Monthly billing is only valid for real money.
 */
export interface CommunityFee {
  amount: number;
  currency: 'xp' | 'ngn';
  interval: 'once' | 'month';
}

export function parseCommunityFee(community: any): CommunityFee | null {
  const raw = community?.fee;
  if (raw && Number(raw.amount) > 0) {
    // `usd` is the legacy real-money value. It is read as NGN so older communities keep using the
    // card path; owners should review the amount in community settings.
    const currency = raw.currency === 'ngn' || raw.currency === 'usd' ? 'ngn' : 'xp';
    return {
      amount: Number(raw.amount),
      currency,
      interval: currency === 'ngn' && raw.interval === 'month' ? 'month' : 'once',
    };
  }
  // Legacy communities only have isPaid + price, and those were always XP one-time fees.
  if (community?.isPaid && Number(community.price) > 0) {
    return { amount: Number(community.price), currency: 'xp', interval: 'once' };
  }
  return null;
}

/** True when an existing member's paid access is still valid. */
function membershipIsActive(member: any): boolean {
  if (!member) return false;
  if (member.subscriptionStatus === 'cancelled') return false;
  const expires = member.membershipExpiresAt ? new Date(member.membershipExpiresAt).getTime() : 0;
  return !expires || expires > Date.now();
}

async function priceCommunityMembership(uid: string, communityId: string): Promise<PricedTarget> {
  const fs = firestoreAdmin();
  const snapshot = await fs.doc(`communities/${communityId}`).get();
  if (!snapshot.exists) throw new CheckoutError(404, 'Community not found');
  const community = snapshot.data() ?? {};

  const fee = parseCommunityFee(community);
  if (!fee) throw new CheckoutError(400, 'This community is free to join');
  if (fee.currency !== 'ngn') {
    throw new CheckoutError(400, 'This community charges XP to join. Card checkout is only available for naira fees.');
  }
  if (community.creatorId === uid) throw new CheckoutError(400, "You can't pay to join your own community");
  if (typeof community.creatorId !== 'string' || !community.creatorId) {
    throw new CheckoutError(400, 'This community has no owner to pay');
  }

  const member = (await fs.doc(`communities/${communityId}/members/${uid}`).get()).data();
  if (membershipIsActive(member)) throw new CheckoutError(409, 'You are already a member of this community');

  // Paid access is still access: a ban (or a timed ban that hasn't lapsed) blocks checkout even
  // though the server writes the member document outside the Firestore rules.
  const ban = (await fs.doc(`communities/${communityId}/bans/${uid}`).get()).data();
  if (ban) {
    const raw = ban.expiresAt;
    const expires = raw?.toMillis?.() ?? (raw ? new Date(raw).getTime() : 0);
    if (!expires || !Number.isFinite(expires) || expires > Date.now()) {
      throw new CheckoutError(403, "You can't join this community right now");
    }
  }

  // Approval-gated communities collect payment only after an admin approved the request. Without
  // this check a member could skip review by calling checkout directly.
  const control = community.membershipControl ?? {};
  const requiresApproval =
    community.isPrivate === true ||
    control.approvalRequired === true ||
    (typeof control.accessType === 'string' && control.accessType !== 'public');
  if (requiresApproval) {
    const request = (await fs.doc(`communities/${communityId}/joinRequests/${uid}`).get()).data();
    if (request?.status !== 'approved') {
      throw new CheckoutError(403, 'Your join request must be approved before you can pay');
    }
  }

  const amountMinor = toMinorUnits(fee.amount, 'NGN');
  if (amountMinor <= 0) throw new CheckoutError(400, 'This community joining fee is invalid');

  return {
    kind: 'community_membership',
    targetId: communityId,
    sellerId: community.creatorId,
    currency: 'NGN',
    amountMinor,
    title: `Membership: ${String(community.name ?? 'Community').slice(0, 80)}`,
    metadata: {
      communityId,
      memberId: uid,
      interval: fee.interval,
      subscription: fee.interval === 'month',
    },
    productLines: [],
    returnPath: `/community/${communityId}`,
  };
}

/**
 * Maps a browser tier id onto a server-owned Premium plan. Accepts the exact plan ids plus loose
 * values such as "yearly", "annual", "monthly_usd" or "premium", always falling back to monthly
 * naira. Currency and amount are never taken from the client.
 */
export function resolvePremiumPlanId(raw: unknown): PremiumPlanId {
  if (typeof raw !== 'string' || !raw.trim()) return 'monthly_ngn';
  const value = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const currency = value.includes('usd') || value.includes('$') ? 'usd' : 'ngn';
  const yearly = /year|annual|annum|12m|12_month/.test(value);
  return `${yearly ? 'yearly' : 'monthly'}_${currency}` as PremiumPlanId;
}

/** The fixed plan list the billing UI renders. Prices still come from PREMIUM_PLANS only. */
export function premiumPlanOptions() {
  return (Object.keys(PREMIUM_PLANS) as PremiumPlanId[]).map(id => ({
    id,
    label: PREMIUM_PLANS[id].label,
    currency: PREMIUM_PLANS[id].currency,
    amountMinor: PREMIUM_PLANS[id].amountMinor,
    interval: PREMIUM_PLANS[id].interval,
  }));
}

/**
 * Prices one Kith Premium subscription. The buyer chooses a plan (currency + interval) but the
 * amount is always the server constant.
 */
async function pricePlatformPremium(uid: string, rawPlanId?: string): Promise<PricedTarget> {
  const planId = resolvePremiumPlanId(rawPlanId);
  const plan = PREMIUM_PLANS[planId];

  const { data: existing, error } = await supabaseAdmin()
    .from('platform_subscriptions')
    .select('status, current_period_end')
    .eq('buyer_id', uid)
    .maybeSingle();
  if (error) throw error;
  if (existing) {
    const end = existing.current_period_end ? Date.parse(existing.current_period_end) : NaN;
    const stillPaid = Number.isFinite(end) && end > Date.now();
    if (existing.status === 'active' && (!Number.isFinite(end) || stillPaid)) {
      throw new CheckoutError(409, 'You already have Kith Premium');
    }
    // Switching plans early would double-bill. Let the current paid period finish first.
    if (stillPaid && ['active', 'attention', 'non-renewing'].includes(String(existing.status))) {
      throw new CheckoutError(409, 'Your Kith Premium plan is still active until the end of this period');
    }
  }

  return {
    kind: 'platform_subscription',
    targetId: 'kith-premium',
    sellerId: null,
    currency: plan.currency,
    amountMinor: plan.amountMinor,
    title: plan.label,
    metadata: { planId, interval: plan.interval, subscription: true },
    productLines: [],
    returnPath: '/billing',
  };
}

/**
 * Prices one Send Love contribution.
 *
 * The giver chooses the amount, which is the only checkout kind allowed to do so. The server still
 * owns every bound: minimum/maximum, the uncollected remainder when overfunding is off, and the fee
 * split. `coverFee` is a per-contribution override that forces the giver to pay the platform fee even
 * when the page normally absorbs it.
 */
async function priceLoveContribution(
  uid: string | null,
  pageId: string,
  rawAmount: unknown,
  coverFee: boolean,
): Promise<PricedTarget> {
  const db = supabaseAdmin();
  const { data: page, error } = await db
    .from('love_pages')
    .select('id, owner_id, title, status, currency, target_cents, fee_payer, allow_overfunding, allow_anonymous, allow_messages')
    .eq('id', pageId)
    .maybeSingle();
  if (error) throw error;
  if (!page) throw new CheckoutError(404, 'This Send Love page was not found');
  if (page.status !== 'active') {
    throw new CheckoutError(400, 'This page is not accepting contributions right now');
  }
  if (uid && page.owner_id === uid) {
    throw new CheckoutError(400, "You can't contribute to your own page");
  }

  const currency = normalizeCurrency(page.currency);
  if (currency !== 'NGN') {
    throw new CheckoutError(400, 'Send Love is only available in naira right now');
  }

  const amount = typeof rawAmount === 'string' ? Number(rawAmount) : rawAmount;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new CheckoutError(400, 'Enter an amount to send');
  }
  if (amount < LOVE_MIN_CONTRIBUTION_CENTS) {
    throw new CheckoutError(400, 'The smallest gift is ₦100');
  }
  if (amount > LOVE_MAX_CONTRIBUTION_CENTS) {
    throw new CheckoutError(400, 'That amount is too large for one contribution');
  }

  const { data: contributions, error: contributionsError } = await db
    .from('love_contributions')
    .select('net_cents')
    .eq('page_id', pageId);
  if (contributionsError) throw contributionsError;
  const raisedCents = (contributions ?? []).reduce(
    (sum: number, row: { net_cents: number | null }) => sum + Math.max(0, Number(row.net_cents) || 0),
    0,
  );

  const targetCents = page.target_cents === null ? null : Math.max(0, Math.round(Number(page.target_cents)));
  const remainingCents = targetCents === null ? null : Math.max(0, targetCents - raisedCents);
  const feePayer: 'seller' | 'buyer' = page.fee_payer === 'buyer' || coverFee ? 'buyer' : 'seller';
  const feeBps = Math.min(9_999, Math.max(0, platformFeeBps()));

  let chosenCents = amount;
  if (page.allow_overfunding !== true && remainingCents !== null) {
    if (remainingCents <= 0) {
      throw new CheckoutError(409, 'This page has reached its target');
    }
    // With the giver covering the fee, the chosen amount is exactly what reaches the page. When the
    // page absorbs the fee, the chosen amount must be a little larger to net the remaining balance.
    const maxChosen =
      feePayer === 'buyer' ? remainingCents : grossUpNetCents(remainingCents, feeBps);
    if (chosenCents > maxChosen) chosenCents = maxChosen;
    if (chosenCents < LOVE_MIN_CONTRIBUTION_CENTS) {
      throw new CheckoutError(409, 'Only a small amount is left on this page. Add a custom amount or enable overfunding.');
    }
  }

  const feeMinor = computeFee(chosenCents, feeBps);
  const buyerTotalCents = feePayer === 'buyer' ? chosenCents + feeMinor : chosenCents;
  const sellerNetCents = feePayer === 'buyer' ? chosenCents : chosenCents - feeMinor;

  return {
    kind: 'love_contribution',
    targetId: page.id,
    sellerId: page.owner_id,
    currency: 'NGN',
    amountMinor: buyerTotalCents,
    listAmountMinor: chosenCents,
    sellerAmountMinor: sellerNetCents,
    feeMinor,
    feePayer,
    title: `Send Love: ${String(page.title ?? 'A gift').slice(0, 100)}`,
    metadata: {
      pageId: page.id,
      pageOwnerId: page.owner_id,
      contributionAmountMinor: chosenCents,
      feeMinor,
      feePayer,
      pageFeePayer: page.fee_payer,
      coverFee: feePayer === 'buyer',
      raisedBeforeMinor: raisedCents,
      remainingBeforeMinor: remainingCents,
      allowOverfunding: page.allow_overfunding !== false,
      allowAnonymous: page.allow_anonymous !== false,
      allowMessages: page.allow_messages !== false,
    },
    productLines: [],
    returnPath: `/love/${page.id}`,
  };
}

/**
 * Smallest gift amount whose net (after a seller-paid fee) reaches `netCents`.
 * Used only to cap a no-overfunding page; normal "gift the full amount" forces buyer-pays instead.
 */
function grossUpNetCents(netCents: number, feeBps: number): number {
  if (feeBps <= 0) return netCents;
  let amount = Math.max(1, Math.ceil((netCents * 10_000) / (10_000 - feeBps)));
  // Rounding can leave the net a few minor units short; step up until it covers the balance.
  for (let i = 0; i < 4 && amount - computeFee(amount, feeBps) < netCents; i += 1) {
    amount += 1;
  }
  return amount;
}

async function priceTarget(
  kind: OrderKind,
  uid: string,
  targetId: string,
  tierId?: string,
  body?: any,
): Promise<PricedTarget> {
  if (kind === 'love_contribution') {
    return priceLoveContribution(uid || null, targetId, body?.amountMinor, body?.coverFee === true);
  }
  if (kind === 'product') return priceProduct(uid, targetId);
  if (kind === 'event_ticket') return priceEventTicket(uid, targetId);
  if (kind === 'product_boost') return priceProductBoost(uid, targetId, tierId ?? '');
  if (kind === 'community_membership') return priceCommunityMembership(uid, targetId);
  if (kind === 'platform_subscription') return pricePlatformPremium(uid, tierId);
  return priceEventBoost(uid, targetId, tierId ?? '');
}

/** Adds calendar months without rolling a 31st into the next month. */
function addMonthsIso(from: string | number | Date, months = 1): string {
  const date = new Date(from);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}

/**
 * Returns a Paystack plan for this exact community fee, creating one if the owner changed the
 * amount/currency. Plans are keyed by community + currency + amount so unrelated communities never
 * share billing settings.
 */
async function ensureCommunityPlan(
  communityId: string,
  amountMinor: number,
  currency: 'NGN' | 'USD',
  communityName: string,
): Promise<string> {
  const db = supabaseAdmin();
  const lookup = () =>
    db
      .from('community_subscription_plans')
      .select('provider_plan_code')
      .eq('community_id', communityId)
      .eq('provider', 'paystack')
      .eq('currency', currency)
      .eq('amount_cents', amountMinor)
      .eq('interval', 'month')
      .maybeSingle();

  const { data: existing, error: lookupError } = await lookup();
  if (lookupError) throw lookupError;
  if (existing?.provider_plan_code) return String(existing.provider_plan_code);

  const plan = await paystack.createPlan({
    name: `${String(communityName || 'Community').slice(0, 80)} membership`,
    description: 'Monthly community membership',
    amountMinor,
    currency,
    interval: 'monthly',
  });
  if (!plan?.plan_code) throw new PaystackError('Paystack did not return a plan code', 502);
  if (plan.amount !== amountMinor || (plan.currency && plan.currency.toUpperCase() !== currency)) {
    throw new PaystackError('Paystack returned a plan with a different amount or currency', 502);
  }

  const { error: insertError } = await db.from('community_subscription_plans').insert({
    community_id: communityId,
    provider: 'paystack',
    provider_plan_code: plan.plan_code,
    currency,
    amount_cents: amountMinor,
    interval: 'month',
  });
  if (insertError) {
    if (insertError.code === '23505') {
      const { data: raced, error: racedError } = await lookup();
      if (racedError) throw racedError;
      if (raced?.provider_plan_code) return String(raced.provider_plan_code);
    }
    throw insertError;
  }
  return plan.plan_code;
}

/** Stops a previous Paystack subscription for this member before a replacement starts. */
async function disableStaleCommunitySubscription(
  communityId: string,
  memberId: string,
  keepSubscriptionId?: string | null,
): Promise<void> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from('community_subscriptions')
    .select('provider_subscription_id, provider_email_token, status')
    .eq('community_id', communityId)
    .eq('member_id', memberId)
    .maybeSingle();
  if (error) throw error;
  const code = data?.provider_subscription_id ? String(data.provider_subscription_id) : null;
  if (!code || code === keepSubscriptionId) return;
  if (data?.status === 'cancelled' || data?.status === 'completed') return;

  try {
    await paystack.disableSubscription({ code, token: String(data?.provider_email_token ?? '') });
  } catch (e) {
    // The old subscription will still be reconciled by its own webhooks. Never block a payment
    // that already succeeded because cleanup failed.
    console.error('Could not disable stale Paystack subscription', code, e);
  }
}

/** Saves the plan/member pairing before checkout so subscription.create can be matched safely. */
async function upsertPendingCommunitySubscription(input: {
  communityId: string;
  memberId: string;
  sellerId: string;
  planCode: string;
  currency: 'NGN' | 'USD';
  amountMinor: number;
  orderId: string;
}): Promise<void> {
  await disableStaleCommunitySubscription(input.communityId, input.memberId);
  const { error } = await supabaseAdmin()
    .from('community_subscriptions')
    .upsert(
      {
        community_id: input.communityId,
        member_id: input.memberId,
        seller_id: input.sellerId,
        provider: 'paystack',
        provider_plan_code: input.planCode,
        provider_subscription_id: null,
        provider_customer_code: null,
        provider_email_token: null,
        currency: input.currency,
        amount_cents: input.amountMinor,
        interval: 'month',
        status: 'pending',
        current_period_end: null,
        last_order_id: input.orderId,
        last_invoice_code: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'community_id,member_id' },
    );
  if (error) throw error;
}

/**
 * Returns a Paystack plan for one Kith Premium plan, creating and caching it on first use. The
 * `plan_id` is the logical key; a price change creates a new row rather than editing a live plan.
 */
async function ensurePlatformPlan(planId: PremiumPlanId): Promise<string> {
  const plan = PREMIUM_PLANS[planId];
  const db = supabaseAdmin();
  const lookup = () =>
    db
      .from('platform_subscription_plans')
      .select('provider_plan_code')
      .eq('plan_id', planId)
      .eq('provider', 'paystack')
      .maybeSingle();

  const { data: existing, error: lookupError } = await lookup();
  if (lookupError) throw lookupError;
  if (existing?.provider_plan_code) return String(existing.provider_plan_code);

  const created = await paystack.createPlan({
    name: `Kith Premium · ${plan.interval === 'year' ? 'Yearly' : 'Monthly'} (${plan.currency})`,
    description: 'Kith Premium membership',
    amountMinor: plan.amountMinor,
    currency: plan.currency,
    interval: plan.planInterval,
  });
  if (!created?.plan_code) throw new PaystackError('Paystack did not return a plan code', 502);
  if (
    created.amount !== plan.amountMinor ||
    (created.currency && created.currency.toUpperCase() !== plan.currency)
  ) {
    throw new PaystackError('Paystack returned a plan with a different amount or currency', 502);
  }

  const { error: insertError } = await db.from('platform_subscription_plans').insert({
    plan_id: planId,
    provider: 'paystack',
    provider_plan_code: created.plan_code,
    currency: plan.currency,
    amount_cents: plan.amountMinor,
    interval: plan.interval,
  });
  if (insertError) {
    if (insertError.code === '23505') {
      const { data: raced, error: racedError } = await lookup();
      if (racedError) throw racedError;
      if (raced?.provider_plan_code) return String(raced.provider_plan_code);
    }
    throw insertError;
  }
  return created.plan_code;
}

/** Stops a buyer's previous Premium subscription before a replacement starts. */
async function disableStalePlatformSubscription(
  buyerId: string,
  keepSubscriptionId?: string | null,
): Promise<void> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from('platform_subscriptions')
    .select('provider_subscription_id, provider_email_token, status')
    .eq('buyer_id', buyerId)
    .maybeSingle();
  if (error) throw error;
  const code = data?.provider_subscription_id ? String(data.provider_subscription_id) : null;
  if (!code || code === keepSubscriptionId) return;
  if (data?.status === 'cancelled' || data?.status === 'completed') return;

  try {
    await paystack.disableSubscription({ code, token: String(data?.provider_email_token ?? '') });
  } catch (e) {
    // The old subscription has its own webhooks. Never block a payment that already succeeded.
    console.error('Could not disable stale Premium subscription', code, e);
  }
}

/** Saves the plan/buyer pairing before checkout so subscription.create can be matched safely. */
async function upsertPendingPlatformSubscription(input: {
  buyerId: string;
  planId: PremiumPlanId;
  planCode: string;
  currency: 'NGN' | 'USD';
  amountMinor: number;
  interval: 'month' | 'year';
  orderId: string;
}): Promise<void> {
  await disableStalePlatformSubscription(input.buyerId);
  const { error } = await supabaseAdmin()
    .from('platform_subscriptions')
    .upsert(
      {
        buyer_id: input.buyerId,
        plan_id: input.planId,
        provider: 'paystack',
        provider_plan_code: input.planCode,
        provider_subscription_id: null,
        provider_customer_code: null,
        provider_email_token: null,
        currency: input.currency,
        amount_cents: input.amountMinor,
        interval: input.interval,
        status: 'pending',
        current_period_end: null,
        last_order_id: input.orderId,
        last_invoice_code: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'buyer_id' },
    );
  if (error) throw error;
}

/** Merges premium entitlement fields onto the user doc. Server writes bypass the client rules. */
async function mergePremiumUser(uid: string, fields: Record<string, unknown>): Promise<void> {
  if (!uid) return;
  const ref = firestoreAdmin().doc(`users/${uid}`);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  await ref.set(fields, { merge: true });
}

export async function listBanks(): Promise<PaymentResult> {  try {
    return { status: 200, body: { banks: await paystack.listNigerianBanks() } };
  } catch (e) {
    return failure(e);
  }
}

/** PostgREST's code for a missing RPC, e.g. when the balance migration hasn't been applied. */
function isMissingRpc(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { code?: string }).code === 'PGRST202';
}

/** True when Postgres/PostgREST rejects a column that the pending audit migration adds. */
function isMissingColumn(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const { code, message } = e as { code?: string; message?: string };
  return code === '42703' || code === 'PGRST204' || /column .* does not exist/i.test(message ?? '');
}

/** True when a table the payments code needs has not been created by its migration yet. */
function isMissingTable(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const { code, message } = e as { code?: string; message?: string };
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    /Could not find the table|relation .* does not exist/i.test(message ?? '')
  );
}

/** The community memberships migration widens the orders.kind check constraint. */
function isMissingOrderKindConstraint(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const { code, message } = e as { code?: string; message?: string };
  return code === '23514' && /orders_kind_check/i.test(message ?? '');
}

const MISSING_PAYMENTS_SCHEMA_MESSAGE =
  'Card payments are not available yet because the payment database is missing a required migration. ' +
  'Ask the platform operator to apply supabase/migrations/20261110000001_community_memberships.sql.';

function failure(e: unknown): PaymentResult {
  console.error('Payments error:', e);
  // Checked before the typed errors: Supabase rejects with a plain PostgREST/Postgres error object.
  if (isMissingTable(e) || isMissingOrderKindConstraint(e)) {
    console.error(
      'Payments database migration is missing. Apply supabase/migrations/20261110000001_community_memberships.sql.',
    );
    return fail(503, MISSING_PAYMENTS_SCHEMA_MESSAGE);
  }
  if (e instanceof CheckoutError) return fail(e.status, e.message);
  if (e instanceof ProviderConfigError) return fail(503, e.message);
  if (e instanceof ProviderUnavailableError) return fail(400, e.message);
  if (e instanceof MoneyError) return fail(400, e.message);
  if (e instanceof Stripe.errors.StripeError) return fail(502, e.message);
  if (e instanceof PaystackError && e.status !== 500) return fail(502, e.message);
  return fail(500, 'Payments failed. Please try again.');
}

/**
 * Makes sure the caller has a row in Supabase's users table. The app normally syncs this on sign-in,
 * but users who were already signed in before the marketplace tables existed don't have one yet.
 * Orders and creator_accounts both reference users, so this prevents foreign-key failures.
 */
async function ensureSupabaseUser(uid: string): Promise<{ email: string | null; displayName: string | null }> {
  const db = supabaseAdmin();
  const { data, error } = await db.from('users').select('email, display_name').eq('id', uid).maybeSingle();
  if (error) throw error;

  const storedEmail = data?.email ?? null;
  // Only hit Firebase when the stored row is missing or still carries the placeholder address.
  const needsFirebase = !storedEmail || storedEmail.endsWith('@users.kith.local');
  const fbUser = needsFirebase ? await firebaseApp().auth().getUser(uid).catch(() => null) : null;
  const realEmail = fbUser?.email ?? (storedEmail && !storedEmail.endsWith('@users.kith.local') ? storedEmail : null);
  const displayName = fbUser?.displayName ?? data?.display_name ?? null;

  if (data) return { email: realEmail, displayName };

  const base =
    (realEmail?.split('@')[0] || fbUser?.displayName || 'user')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 24) || 'user';

  const { error: insertError } = await db.from('users').insert({
    id: uid,
    uid,
    username: `${base}${Math.floor(Math.random() * 100000)}`,
    email: realEmail || `${uid}@users.kith.local`,
    display_name: displayName,
    photo_url: fbUser?.photoURL ?? null,
  });
  if (insertError && insertError.code !== '23505') throw insertError;
  return { email: realEmail, displayName };
}

/**
 * Starts Stripe Connect onboarding for the signed-in seller. Sellers complete identity and bank
 * details on Stripe's hosted pages, then come back to /payouts.
 */
export async function startConnectOnboarding(body: any, authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');
  if (PAYOUTS_COMING_SOON) return fail(503, PAYOUTS_COMING_SOON_MESSAGE);
  const country = typeof body?.country === 'string' ? body.country.toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(country)) return fail(400, 'Choose your country');

  const db = supabaseAdmin();
  try {
    const { data: existing, error: existingError } = await db
      .from('creator_accounts')
      .select('provider, provider_account_id')
      .eq('user_id', uid)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing && existing.provider !== 'stripe') {
      return fail(409, 'Your payout account uses a different provider. Contact support to change it.');
    }

    let accountId = existing?.provider_account_id as string | undefined;
    if (!accountId) {
      const user = await ensureSupabaseUser(uid);
      if (!user.email) {
        return fail(400, 'Add an email address to your Kith account before setting up payouts.');
      }
      const account = await stripeApi.createExpressAccount({
        country,
        email: user.email,
        userId: uid,
        businessName: user.displayName ?? undefined,
      });
      accountId = account.id;
      const { error } = await db.from('creator_accounts').insert({
        user_id: uid,
        provider: 'stripe',
        provider_account_id: accountId,
        country,
        details_submitted: false,
        charges_enabled: false,
        payouts_enabled: false,
      });
      if (error) throw error;
    }

    const link = await stripeApi.createOnboardingLink(
      accountId,
      `${appUrl()}/payouts?connect=return`,
      `${appUrl()}/payouts?connect=refresh`,
    );
    return { status: 200, body: { url: link.url } };
  } catch (e) {
    if (e instanceof Stripe.errors.StripeError) {
      const unsupported = /currently unavailable in ([A-Z]{2}) for your platform/i.exec(e.message);
      if (unsupported) {
        return fail(
          400,
          `Stripe payouts aren't available in ${unsupported[1]} yet. You can keep selling — earnings stay in your Kith balance until payouts open there.`,
        );
      }
      if (/no longer recommends Accounts v1|v2\/core\/accounts/i.test(e.message)) {
        return fail(500, 'Stripe Connect is misconfigured on this server. Contact support.');
      }
      if (/country|supported|not available/i.test(e.message)) {
        return fail(400, `Stripe can't create a payout account for ${country} yet: ${e.message}`);
      }
    }
    return failure(e);
  }
}

/** Current payout status for the signed-in seller. Reads Stripe, so the answer is never stale. */
export async function getConnectStatus(authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  try {
    const { data: row, error } = await supabaseAdmin()
      .from('creator_accounts')
      .select('provider, provider_account_id, country')
      .eq('user_id', uid)
      .maybeSingle();
    if (error) throw error;
    if (!row || row.provider !== 'stripe') return { status: 200, body: { connected: false } };

    const account = await stripeApi.retrieveAccountState(row.provider_account_id);
    await syncConnectRow(account);
    return {
      status: 200,
      body: {
        connected: true,
        country: row.country,
        chargesEnabled: account.chargesEnabled,
        payoutsEnabled: account.payoutsEnabled,
        transfersEnabled: account.transfersEnabled,
        detailsSubmitted: account.detailsSubmitted,
        requirementsStatus: account.requirementsStatus,
      },
    };
  } catch (e) {
    return failure(e);
  }
}

async function syncConnectRow(account: stripeApi.ConnectAccountState): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('creator_accounts')
    .update({
      details_submitted: account.detailsSubmitted,
      charges_enabled: account.chargesEnabled,
      payouts_enabled: account.payoutsEnabled,
      transfers_enabled: account.transfersEnabled,
      updated_at: new Date().toISOString(),
    })
    .eq('provider', 'stripe')
    .eq('provider_account_id', account.id);
  if (error) throw error;
}

/**
 * Returns the authoritative currency, amount and available providers for a checkout target.
 * The browser never supplies price/currency; this is also what the checkout UI uses to decide
 * whether to offer Paystack for a particular product/event/boost.
 */
export async function getCheckoutOptions(body: any, authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  const kind = body?.kind as OrderKind;
  const targetId = typeof body?.targetId === 'string' ? body.targetId : '';
  const tierId = typeof body?.tierId === 'string' ? body.tierId : undefined;
  if (!KINDS.includes(kind) || !/^[\w-]{1,128}$/.test(targetId)) return fail(400, 'Invalid checkout request');
  // Send Love is the only guest checkout. Every other kind still requires a signed-in buyer.
  if (kind !== 'love_contribution' && !uid) return fail(401, 'Sign in required');

  try {
    const target = await priceTarget(kind, uid ?? '', targetId, tierId, body);
    const providers = providersForCurrency(target.currency);
    // Payouts are paused while Stripe is "coming soon", so sellers do not need a connected payout
    // account to sell. Their share is still credited to the existing creator ledger.
    const sellerReady = true;
    const comingSoonProviders = providerInfo()
      .filter(p => p.comingSoon)
      .map(p => ({ id: p.id, label: p.label }));

    return {
      status: 200,
      body: {
        kind,
        targetId: target.targetId,
        title: target.title,
        currency: target.currency,
        amountMinor: target.amountMinor,
        listAmountMinor: target.listAmountMinor ?? target.amountMinor,
        // The server is authoritative about the split; clients only use these for display.
        feeMinor: target.sellerId
          ? (target.feeMinor ?? computeFee(target.amountMinor, platformFeeBps()))
          : 0,
        feePayer: target.feePayer ?? 'seller',
        free: target.amountMinor === 0,
        provider: defaultPaymentProvider(),
        providers,
        comingSoonProviders,
        sellerReady,
        ...(kind === 'love_contribution'
          ? {
              minAmountMinor: LOVE_MIN_CONTRIBUTION_CENTS,
              maxAmountMinor: LOVE_MAX_CONTRIBUTION_CENTS,
              coverFee: target.feePayer === 'buyer',
            }
          : {}),
      },
    };
  } catch (e) {
    return failure(e);
  }
}

const LOVE_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * A guest contribution still needs a real `users` row because `orders.buyer_id` is NOT NULL and
 * provider validation reads the buyer's email. The synthetic row is never signed in to; it exists
 * only to anchor the order and the receipt.
 */
async function createGuestUser(name: string, email: string): Promise<{ id: string; email: string }> {
  const id = `guest_${randomUUID()}`;
  const base =
    email
      .split('@')[0]
      ?.toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 24) || 'guest';
  const username = `${base}${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const { error } = await supabaseAdmin().from('users').insert({
    id,
    uid: id,
    username,
    email,
    display_name: name,
  });
  if (error) throw error;
  return { id, email };
}

export async function createCheckout(body: any, authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  const kind = body?.kind as OrderKind;
  const targetId = typeof body?.targetId === 'string' ? body.targetId : '';
  const tierId = typeof body?.tierId === 'string' ? body.tierId : undefined;
  if (!KINDS.includes(kind) || !/^[\w-]{1,128}$/.test(targetId)) return fail(400, 'Invalid checkout request');
  // Send Love is the only guest checkout. Every other kind still requires a signed-in buyer.
  if (kind !== 'love_contribution' && !uid) return fail(401, 'Sign in required');

  try {
    const target = await priceTarget(kind, uid ?? '', targetId, tierId, body);
    const orderId = randomUUID();
    const isLove = kind === 'love_contribution';

    // Gather the buyer and contributor details. Signed-in buyers reuse their profile; Send Love
    // guests are anchored to a synthetic user row with the real email so receipts and provider
    // validation work exactly as they do for a member.
    let buyerId = uid ?? '';
    let buyerEmail: string | null = null;

    if (isLove) {
      const rawName = typeof body?.contributorName === 'string' ? body.contributorName.trim().slice(0, 120) : '';
      const rawEmail = typeof body?.contributorEmail === 'string' ? body.contributorEmail.trim() : '';
      const phone = typeof body?.contributorPhone === 'string' ? body.contributorPhone.trim().slice(0, 40) : '';
      // The page can disallow public anonymity or messages; the server ignores those fields rather
      // than trusting the client. A message may still be kept privately when messages are off, so
      // only the public display flag is enforced there.
      const message = typeof body?.message === 'string' ? body.message.trim().slice(0, 500) : '';
      const anonymous = body?.anonymous === true && target.metadata.allowAnonymous !== false;

      if (uid) {
        const buyer = await ensureSupabaseUser(uid);
        const name = rawName || buyer.displayName || 'A Kith member';
        const contactEmail = rawEmail || buyer.email || '';
        // A signed-in giver pays with the email on their account: provider verification compares
        // the charge's customer email to the stored buyer email. The typed contact email is still
        // kept on the gift so the host can reply.
        if (!buyer.email) {
          throw new CheckoutError(400, 'Add an email address to your profile so we can send your receipt');
        }
        if (!LOVE_EMAIL_RE.test(contactEmail)) {
          throw new CheckoutError(400, 'Enter a valid email address');
        }
        buyerEmail = buyer.email;
        target.metadata = {
          ...target.metadata,
          contributorId: uid,
          contributorName: name,
          contributorEmail: contactEmail,
          contributorPhone: phone || null,
          message: message || null,
          anonymous,
        };
      } else {
        if (!rawName) throw new CheckoutError(400, 'Enter your name');
        if (!LOVE_EMAIL_RE.test(rawEmail)) throw new CheckoutError(400, 'Enter a valid email address');
        const guest = await createGuestUser(rawName, rawEmail);
        buyerId = guest.id;
        buyerEmail = guest.email;
        target.metadata = {
          ...target.metadata,
          contributorId: null,
          contributorName: rawName,
          contributorEmail: rawEmail,
          contributorPhone: phone || null,
          message: message || null,
          anonymous,
        };
      }

      // A random token is the guest's receipt key: it lets the public page poll the order without
      // requiring an account, and it is never guessable from the page id.
      target.metadata = { ...target.metadata, loveToken: randomUUID() };
    } else {
      const buyer = await ensureSupabaseUser(uid!);
      buyerEmail = buyer.email;
    }

    // Free orders never contact a payment provider. An explicit unknown provider is still rejected.
    const provider: PaymentProviderId =
      target.amountMinor === 0 && !body?.provider
        ? defaultPaymentProvider()
        : resolvePaymentProvider(body?.provider);

    if (target.amountMinor === 0) {
      // Free products are granted directly. Free events never reach checkout.
      await insertOrder({
        id: orderId,
        buyer_id: buyerId,
        status: 'paid',
        currency: target.currency,
        total_cents: 0,
        kind,
        target_id: target.targetId,
        seller_id: target.sellerId,
        fee_cents: 0,
        seller_cents: 0,
        provider,
        metadata: { ...target.metadata, provider, buyerId },
        paid_at: new Date().toISOString(),
      });
      await insertOrderItems(orderId, target.productLines.map(l => ({ ...l, platform_fee_cents: 0, creator_amount_cents: 0, currency: target.currency })));
      await grantOrder(orderId);
      return { status: 200, body: { free: true, orderId, provider, currency: target.currency, amountMinor: 0 } };
    }

    // Sellers no longer need a Stripe payout account while payouts are paused. Earnings accrue in
    // the creator ledger and become withdrawable when Stripe payouts return.
    assertProviderSupportsCurrency(provider, target.currency);

    const fee = target.sellerId
      ? (target.feeMinor ?? computeFee(target.amountMinor, platformFeeBps()))
      : target.amountMinor;
    const sellerCents = target.sellerId
      ? (target.sellerAmountMinor ?? target.amountMinor - fee)
      : 0;

    // Recurring plans are created/reused before the order so a failure here never leaves a
    // chargeable order without a matching plan.
    let paystackPlanCode: string | undefined;
    let premiumPlanId: PremiumPlanId | null = null;
    if (kind === 'community_membership' && target.metadata.interval === 'month') {
      if (provider !== 'paystack') {
        throw new CheckoutError(400, 'Recurring community memberships are only available with Paystack');
      }
      paystackPlanCode = await ensureCommunityPlan(
        target.targetId,
        target.amountMinor,
        target.currency,
        target.title,
      );
      target.metadata = { ...target.metadata, paystackPlanCode };
    } else if (kind === 'platform_subscription') {
      if (provider !== 'paystack') {
        throw new CheckoutError(400, 'Kith Premium is only available with Paystack');
      }
      premiumPlanId = resolvePremiumPlanId(target.metadata.planId);
      paystackPlanCode = await ensurePlatformPlan(premiumPlanId);
      target.metadata = { ...target.metadata, planId: premiumPlanId, paystackPlanCode };
    }

    await insertOrder({
      id: orderId,
      buyer_id: buyerId,
      status: 'pending',
      currency: target.currency,
      total_cents: target.amountMinor,
      kind,
      target_id: target.targetId,
      seller_id: target.sellerId,
      fee_cents: fee,
      seller_cents: sellerCents,
      provider,
      metadata: { ...target.metadata, provider, buyerId },
      // Both providers collect into the platform account. Creator sales are credited to the
      // existing ledger and withdrawn through Stripe Connect; boosts are platform revenue.
      funds_held: !!target.sellerId,
    });
    await insertOrderItems(
      orderId,
      target.productLines.map(l => ({ ...l, platform_fee_cents: fee, creator_amount_cents: sellerCents, currency: target.currency })),
    );

    // Persist the pending subscription before the hosted page can send `subscription.create`.
    if (paystackPlanCode && target.sellerId) {
      await upsertPendingCommunitySubscription({
        communityId: target.targetId,
        memberId: buyerId,
        sellerId: target.sellerId,
        planCode: paystackPlanCode,
        currency: target.currency,
        amountMinor: target.amountMinor,
        orderId,
      });
    } else if (paystackPlanCode && premiumPlanId) {
      await upsertPendingPlatformSubscription({
        buyerId,
        planId: premiumPlanId,
        planCode: paystackPlanCode,
        currency: target.currency,
        amountMinor: target.amountMinor,
        interval: PREMIUM_PLANS[premiumPlanId].interval,
        orderId,
      });
    }

    if (provider === 'paystack' && !buyerEmail) {
      throw new CheckoutError(400, 'Add an email address to your profile to check out with Paystack');
    }

    const session = await providerAdapter(provider).createSession({
      orderId,
      kind,
      targetId: target.targetId,
      title: target.title,
      amountMinor: target.amountMinor,
      currency: target.currency,
      buyerEmail: buyerEmail ?? '',
      successUrl: successUrlFor(
        orderId,
        provider,
        target.returnPath,
        typeof target.metadata.loveToken === 'string' ? { loveToken: target.metadata.loveToken } : undefined,
      ),
      cancelUrl: cancelUrlFor(target.returnPath),
      metadata: { orderId, kind, targetId: target.targetId, buyerId, provider },
      paystackPlanCode,
    });
    await setOrderProviderReference(orderId, session.providerReference);

    return {
      status: 200,
      body: {
        authorizationUrl: session.authorizationUrl,
        orderId,
        provider,
        currency: target.currency,
        amountMinor: target.amountMinor,
      },
    };
  } catch (e) {
    return failure(e);
  }
}

/** Reads a community's display name from Firestore for email copy; falls back safely. */
async function membershipPlanName(communityId: string): Promise<string> {
  try {
    const snap = await firestoreAdmin().doc(`communities/${communityId}`).get();
    const name = snap?.exists ? snap.data()?.name : null;
    if (typeof name === 'string' && name.trim()) return name.trim();
  } catch {
    /* fall through */
  }
  return 'Community';
}

/**
 * Stops a member's monthly community renewal. Two intents:
 *
 *  - `period_end` (default): stop future charges but keep the access they already paid for until
 *    `current_period_end`. The member becomes "non-renewing" and can renew at any time.
 *  - `now`: stop future charges and give up the rest of the current period immediately.
 *
 * Safe to call when there is no subscription (one-time memberships and free communities).
 */
export async function cancelCommunityMembership(
  body: any,
  authorization?: string,
): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');
  const communityId = typeof body?.communityId === 'string' ? body.communityId : '';
  if (!/^[\w-]{1,128}$/.test(communityId)) return fail(400, 'Invalid community');
  const mode: 'period_end' | 'now' = body?.mode === 'now' ? 'now' : 'period_end';

  try {
    const db = supabaseAdmin();
    const { data: subscription, error } = await db
      .from('community_subscriptions')
      .select('id, provider_subscription_id, provider_email_token, status, current_period_end, currency, amount_cents')
      .eq('community_id', communityId)
      .eq('member_id', uid)
      .maybeSingle();
    if (error) throw error;
    if (!subscription) return { status: 200, body: { cancelled: false, mode } };

    const code = subscription.provider_subscription_id
      ? String(subscription.provider_subscription_id)
      : null;
    const active = subscription.status !== 'cancelled' && subscription.status !== 'completed';
    if (code && active) {
      // Paystack needs the email token from subscription.create. Without it we cannot stop future
      // charges, so fail loudly instead of leaving the member to be billed again.
      const token = String(subscription.provider_email_token ?? '');
      if (!token) {
        return fail(502, "We couldn't stop the recurring payment yet. Please try again in a moment.");
      }
      await paystack.disableSubscription({ code, token });
    }

    const periodEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end)
      : null;
    const stillPaid = !!periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > Date.now();
    const accessUntil = periodEnd
      ? addDaysIso(periodEnd, membershipGraceDays())
      : null;

    if (active) {
      const { error: updateError } = await db
        .from('community_subscriptions')
        .update({
          status: stillPaid && mode === 'period_end' ? 'non-renewing' : 'cancelled',
          updated_at: new Date().toISOString(),
        })
        .eq('id', subscription.id);
      if (updateError) throw updateError;

      const keepsPeriod = stillPaid && mode === 'period_end';
      try {
        const planName = await membershipPlanName(communityId);
        await notifySubscriptionUpdate({
          uid,
          key: `community-cancel:${subscription.id}:${keepsPeriod ? 'period_end' : 'now'}`,
          planName: `${planName} membership`,
          status: 'cancelled',
          periodEnd: keepsPeriod ? periodEnd!.toISOString() : null,
          amountCents: Number(subscription.amount_cents) || null,
          currency: subscription.currency || null,
          linkPath: `/community/${communityId}`,
        });
      } catch (emailError) {
        console.warn('Community cancellation email skipped:', emailError);
      }
    }

    const fs = firestoreAdmin();
    const memberRef = fs.doc(`communities/${communityId}/members/${uid}`);
    const communityRef = fs.doc(`communities/${communityId}`);

    if (mode === 'period_end' && stillPaid) {
      // Keep the paid period. Channels stay open until `membershipExpiresAt`; after that the member
      // is in grace until `accessUntil` and the nightly job removes them.
      const memberSnap = await memberRef.get();
      if (memberSnap.exists) {
        await memberRef.set(
          {
            subscriptionStatus: 'non-renewing',
            renewalCancelledAt: new Date().toISOString(),
            ...membershipExpiryFields(periodEnd!.toISOString(), accessUntil),
          },
          { merge: true },
        );
      }
      return {
        status: 200,
        body: {
          cancelled: true,
          mode,
          accessUntil: periodEnd!.toISOString(),
          graceUntil: accessUntil,
        },
      };
    }

    // Leaving now (or cancelling something already past its paid period) removes paid access.
    await fs.runTransaction(async tx => {
      const [memberSnap, communitySnap] = await Promise.all([tx.get(memberRef), tx.get(communityRef)]);
      if (!memberSnap.exists) return;
      tx.delete(memberRef);
      if (communitySnap.exists) tx.update(communityRef, { memberCount: FieldValue.increment(-1) });
    });

    return {
      status: 200,
      body: { cancelled: true, mode, accessUntil: null, graceUntil: accessUntil },
    };
  } catch (e) {
    return failure(e);
  }
}

/**
 * Stops a Kith Premium renewal. `period_end` (default) keeps the paid period; `now` gives it up.
 * Safe to call when there is no subscription.
 */
export async function cancelPlatformSubscription(
  body: any,
  authorization?: string,
): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');
  const mode: 'period_end' | 'now' = body?.mode === 'now' ? 'now' : 'period_end';

  try {
    const db = supabaseAdmin();
    const { data: subscription, error } = await db
      .from('platform_subscriptions')
      .select('id, provider_subscription_id, provider_email_token, status, current_period_end, currency, amount_cents')
      .eq('buyer_id', uid)
      .maybeSingle();
    if (error) throw error;
    if (!subscription) return { status: 200, body: { cancelled: false, mode } };

    const code = subscription.provider_subscription_id
      ? String(subscription.provider_subscription_id)
      : null;
    const active = subscription.status !== 'cancelled' && subscription.status !== 'completed';
    if (code && active) {
      const token = String(subscription.provider_email_token ?? '');
      if (!token) {
        return fail(502, "We couldn't stop the recurring payment yet. Please try again in a moment.");
      }
      await paystack.disableSubscription({ code, token });
    }

    const periodEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end)
      : null;
    const stillPaid =
      !!periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > Date.now();
    const accessUntil = periodEnd ? addDaysIso(periodEnd, membershipGraceDays()) : null;

    if (active) {
      const { error: updateError } = await db
        .from('platform_subscriptions')
        .update({
          status: stillPaid && mode === 'period_end' ? 'non-renewing' : 'cancelled',
          updated_at: new Date().toISOString(),
        })
        .eq('id', subscription.id);
      if (updateError) throw updateError;

      const keepsPeriod = stillPaid && mode === 'period_end';
      try {
        await notifySubscriptionUpdate({
          uid,
          key: `premium-cancel:${subscription.id}:${keepsPeriod ? 'period_end' : 'now'}`,
          planName: 'Kith Premium',
          status: 'cancelled',
          periodEnd: keepsPeriod ? periodEnd!.toISOString() : null,
          amountCents: Number(subscription.amount_cents) || null,
          currency: subscription.currency || null,
          linkPath: '/billing',
        });
      } catch (emailError) {
        console.warn('Premium cancellation email skipped:', emailError);
      }
    }

    const now = new Date().toISOString();
    if (mode === 'period_end' && stillPaid) {
      const endIso = periodEnd!.toISOString();
      await mergePremiumUser(uid, {
        isPremium: true,
        premiumUntil: endIso,
        premiumUntilMs: periodEnd!.getTime(),
        premiumStatus: 'non-renewing',
        premiumRenewalCancelledAt: now,
      });
      return {
        status: 200,
        body: {
          cancelled: true,
          mode,
          accessUntil: endIso,
          graceUntil: accessUntil,
        },
      };
    }

    // Leaving now removes paid access immediately.
    await mergePremiumUser(uid, {
      isPremium: false,
      premiumStatus: 'cancelled',
      premiumUntil: periodEnd ? periodEnd.toISOString() : null,
      premiumUntilMs: periodEnd ? periodEnd.getTime() : null,
      premiumRenewalCancelledAt: now,
    });
    return {
      status: 200,
      body: { cancelled: true, mode, accessUntil: null, graceUntil: accessUntil },
    };
  } catch (e) {
    return failure(e);
  }
}

function premiumMembershipState(
  status: string,
  periodEnd: string | null,
  accessUntil: string | null,
  now: number,
): 'active' | 'non-renewing' | 'grace' | 'expired' | 'pending' {
  if (status === 'pending' && !periodEnd) return 'pending';
  if (status === 'cancelled' || status === 'completed') return 'expired';
  const end = periodEnd ? Date.parse(periodEnd) : NaN;
  const access = accessUntil ? Date.parse(accessUntil) : NaN;
  if (Number.isFinite(end) && end > now) return status === 'non-renewing' ? 'non-renewing' : 'active';
  if (Number.isFinite(access) && access > now) return 'grace';
  return 'expired';
}

/**
 * The signed-in buyer's Kith Premium plan, fixed plan options and premium payment history. The
 * subscription tables are server-only, so this endpoint proves the caller owns the row first.
 */
export async function getMyPremium(authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  try {
    const db = supabaseAdmin();

    // A hosted checkout can finish while the webhook is delayed or cannot reach this deployment
    // (common on localhost). Verify any pending Premium order before reading the subscription, so
    // returning to Billing or opening the Premium dialog repairs the purchase without a webhook.
    const pendingRes = await db
      .from('orders')
      .select('id, provider, metadata')
      .eq('buyer_id', uid)
      .eq('kind', 'platform_subscription')
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(5);
    if (!pendingRes.error) {
      await Promise.all(
        (pendingRes.data ?? []).map(order =>
          reconcileOrder(String(order.id), String(order.provider), order.metadata).catch(e =>
            console.error('Could not reconcile pending Kith Premium order', order.id, e),
          ),
        ),
      );
    }

    const [subRes, receiptsRes, userSnap] = await Promise.all([
      db
        .from('platform_subscriptions')
        .select(
          'id, plan_id, provider, provider_plan_code, provider_subscription_id, currency, amount_cents, interval, status, current_period_end, last_order_id, created_at, updated_at',
        )
        .eq('buyer_id', uid)
        .maybeSingle(),
      db
        .from('orders')
        .select(
          'id, status, currency, total_cents, kind, target_id, provider, provider_transaction_id, metadata, paid_at, created_at',
        )
        .eq('buyer_id', uid)
        .eq('kind', 'platform_subscription')
        .eq('status', 'paid')
        .order('paid_at', { ascending: false })
        .limit(100),
      firestoreAdmin()
        .doc(`users/${uid}`)
        .get()
        .catch(() => null),
    ]);
    if (subRes.error) throw subRes.error;
    if (receiptsRes.error) throw receiptsRes.error;

    const now = Date.now();
    const graceDays = membershipGraceDays();
    const receipts = (receiptsRes.data ?? []) as Array<Record<string, any>>;
    let sub = subRes.data as Record<string, any> | null;

    // A stale deployment can record `subscription.create` without linking it (for example after a
    // deploy changes the subscription handling). The event payload is kept, so replay the match
    // here instead of leaving the buyer on a Pending plan with no renewal code.
    if (sub && !sub.provider_subscription_id) {
      const planCode = typeof sub.provider_plan_code === 'string' ? sub.provider_plan_code : null;
      const email = await buyerEmailFor(uid).catch(() => null);
      const { data: events, error: eventsError } = planCode
        ? await db
            .from('payment_events')
            .select('payload')
            .eq('provider', 'paystack')
            .eq('type', 'subscription.create')
            .order('received_at', { ascending: false })
            .limit(25)
        : { data: null, error: null };
      if (!eventsError) {
        const data = (events ?? [])
          .map(event => event.payload?.data)
          .find(
            event =>
              paystackPlanCode(event) === planCode &&
              (!email || paystackCustomerEmail(event) === email),
          );
        const subscriptionCode = paystackSubscriptionCode(data);
        if (data && subscriptionCode) {
          await handlePaystackPlatformSubscriptionCreated(data, planCode!, subscriptionCode);
          const { data: refreshed, error: refreshError } = await db
            .from('platform_subscriptions')
            .select(
              'id, plan_id, provider, provider_plan_code, provider_subscription_id, currency, amount_cents, interval, status, current_period_end, last_order_id, created_at, updated_at',
            )
            .eq('buyer_id', uid)
            .maybeSingle();
          if (refreshError) throw refreshError;
          if (refreshed) sub = refreshed;
        }
      }
    }
    const subscriptionPeriodEnd = sub ? isoOrNull(sub.current_period_end) : null;

    let premium: Record<string, unknown> | null = null;
    if (sub) {
      const periodEnd = subscriptionPeriodEnd;
      const accessUntil = periodEnd ? addDaysIso(periodEnd, graceDays) : null;
      const state = premiumMembershipState(String(sub.status), periodEnd, accessUntil, now);
      premium = {
        planId: sub.plan_id,
        status: sub.status,
        state,
        interval: sub.interval,
        currency: sub.currency,
        amountCents: sub.amount_cents,
        currentPeriodEnd: periodEnd,
        accessUntil,
        canCancelRenewal: state === 'active' && !!sub.provider_subscription_id,
        providerSubscriptionId: sub.provider_subscription_id ?? null,
        lastPaidAt: isoOrNull(receipts[0]?.paid_at) ?? null,
        lastOrderId: sub.last_order_id ?? null,
      };
    }

    const history = receipts.map((order, index) => {
      const metadata = order.metadata && typeof order.metadata === 'object' ? order.metadata : {};
      const paidAt = isoOrNull(order.paid_at) ?? isoOrNull(order.created_at);
      // The initial payment is written before Paystack reports the plan period end, so the newest
      // receipt falls back to the live subscription period when that period starts after payment.
      const metadataEnd = isoOrNull(metadata.periodEnd);
      const fallbackEnd = index === 0 ? subscriptionPeriodEnd : null;
      const periodEnd =
        metadataEnd ??
        (fallbackEnd && paidAt && Date.parse(fallbackEnd) > Date.parse(paidAt) ? fallbackEnd : null);
      return {
        orderId: order.id,
        planId: typeof metadata.planId === 'string' ? metadata.planId : null,
        amountCents: Number(order.total_cents ?? 0),
        currency: order.currency ?? 'NGN',
        paidAt,
        periodStart: paidAt,
        periodEnd,
        provider: order.provider ?? 'paystack',
        providerTransactionId: order.provider_transaction_id ?? null,
        status: order.status ?? 'paid',
      };
    });

    let user = userSnap?.exists ? userSnap.data() ?? {} : {};
    // Repairs an order that was marked paid by an older deployment but never reached the grant
    // code. Granting is idempotent through `premiumLastOrderId`, so this is safe on every read.
    if (
      user.isPremium !== true &&
      receipts[0] &&
      (!sub || (sub.status !== 'cancelled' && sub.status !== 'completed'))
    ) {
      await grantOrder(String(receipts[0].id)).catch(e =>
        console.error('Could not grant paid Kith Premium order', receipts[0].id, e),
      );
      const refreshedUser = await firestoreAdmin()
        .doc(`users/${uid}`)
        .get()
        .catch(() => null);
      if (refreshedUser?.exists) user = refreshedUser.data() ?? {};
    }

    return {
      status: 200,
      body: {
        plans: premiumPlanOptions(),
        premium,
        receipts: history,
        entitlement: {
          isPremium: user.isPremium === true,
          premiumUntil: typeof user.premiumUntil === 'string' ? user.premiumUntil : null,
          premiumStyle: typeof user.premiumStyle === 'string' ? user.premiumStyle : 'aurora',
        },
      },
    };
  } catch (e) {
    return failure(e);
  }
}

/**
 * Nightly reconciliation for Kith Premium:
 *  - repairs a missed renewal when Paystack says the plan is still active;
 *  - keeps entitlement through grace after a lapsed period;
 *  - clears `isPremium` once grace ends.
 */
export async function reconcilePlatformSubscriptions(): Promise<PaymentResult> {
  try {
    const db = supabaseAdmin();
    const { data, error } = await db
      .from('platform_subscriptions')
      .select(
        'id, buyer_id, plan_id, provider_subscription_id, currency, amount_cents, interval, status, current_period_end, last_order_id',
      )
      .in('status', ['active', 'attention', 'non-renewing', 'cancelled'])
      .order('current_period_end', { ascending: true })
      .limit(1000);
    if (error) throw error;

    const subs = (data ?? []) as PlatformSubscriptionRow[];
    const now = Date.now();
    const graceDays = membershipGraceDays();
    const result = {
      scanned: subs.length,
      active: 0,
      inGrace: 0,
      ended: 0,
      repaired: 0,
      errors: 0,
    };

    for (const sub of subs) {
      try {
        let periodEnd = isoOrNull(sub.current_period_end);
        let status = sub.status;

        // A missed webhook must not cut off a buyer Paystack says is still paid up.
        if (
          periodEnd &&
          Date.parse(periodEnd) <= now &&
          status !== 'non-renewing' &&
          status !== 'cancelled' &&
          sub.provider_subscription_id
        ) {
          const remote = await paystack
            .fetchSubscription(String(sub.provider_subscription_id))
            .catch(() => null);
          const remoteEnd = isoOrNull(remote?.next_payment_date);
          if (remote?.status === 'active' && remoteEnd && Date.parse(remoteEnd) > Date.parse(periodEnd)) {
            periodEnd = remoteEnd;
            status = 'active';
            const { error: repairError } = await db
              .from('platform_subscriptions')
              .update({
                status: 'active',
                current_period_end: remoteEnd,
                updated_at: new Date().toISOString(),
              })
              .eq('id', sub.id);
            if (repairError) throw repairError;
            result.repaired += 1;
          }
        }

        if (!periodEnd) continue;
        const endMs = Date.parse(periodEnd);
        if (!Number.isFinite(endMs)) continue;
        const accessUntil = addDaysIso(periodEnd, graceDays);
        const accessMs = Date.parse(accessUntil);

        // A buyer who left immediately has already given up the paid period. Never re-grant from a
        // stale `current_period_end`; let the row settle as completed below.
        if (endMs > now && status !== 'cancelled') {
          await mergePremiumUser(sub.buyer_id, {
            isPremium: true,
            premiumUntil: periodEnd,
            premiumUntilMs: endMs,
            premiumPlan: sub.plan_id,
            premiumInterval: sub.interval,
            premiumStatus: status === 'non-renewing' ? 'non-renewing' : 'active',
          });
          result.active += 1;
          continue;
        }

        if (accessMs > now && status !== 'cancelled') {
          if (status === 'active') {
            status = 'attention';
            const { error: graceError } = await db
              .from('platform_subscriptions')
              .update({ status: 'attention', updated_at: new Date().toISOString() })
              .eq('id', sub.id);
            if (graceError) throw graceError;
          }
          await mergePremiumUser(sub.buyer_id, {
            isPremium: true,
            premiumUntil: periodEnd,
            premiumUntilMs: endMs,
            premiumStatus: 'attention',
          });
          try {
            await notifySubscriptionUpdate({
              uid: sub.buyer_id,
              key: `premium-retry:${sub.id}:${periodEnd.slice(0, 10)}`,
              planName: 'Kith Premium',
              status: 'payment_failed',
              periodEnd,
              accessUntil,
              amountCents: Number(sub.amount_cents) || null,
              currency: sub.currency || null,
              linkPath: '/billing',
              retryNotice: true,
              retryStage: 'grace',
            });
          } catch (emailError) {
            console.warn('Premium retry notice skipped:', emailError);
          }
          result.inGrace += 1;
          continue;
        }

        // Grace is over: premium styling and included features stop.
        await mergePremiumUser(sub.buyer_id, {
          isPremium: false,
          premiumUntil: periodEnd,
          premiumUntilMs: endMs,
          premiumStatus: 'ended',
        });
        const { error: endError } = await db
          .from('platform_subscriptions')
          .update({ status: 'completed', updated_at: new Date().toISOString() })
          .eq('id', sub.id);
        if (endError) throw endError;
        result.ended += 1;
      } catch (e) {
        result.errors += 1;
        console.error('Could not reconcile Premium subscription', sub.id, e);
      }
    }

    return { status: 200, body: { ok: true, graceDays, ...result } };
  } catch (e) {
    return failure(e);
  }
}

/** Looks up the order for the signed-in buyer. Reconciles with the provider if the webhook hasn't arrived yet. */
export async function getOrderStatus(orderId: string, authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');
  if (!UUID_RE.test(orderId)) return fail(400, 'Invalid order');

  try {
    const db = supabaseAdmin();
    const { data: order, error } = await db
      .from('orders')
      .select('id, buyer_id, status, provider, metadata')
      .eq('id', orderId)
      .maybeSingle();
    if (error) throw error;
    if (!order || order.buyer_id !== uid) return fail(404, 'Order not found');

    if (order.status === 'pending') {
      await reconcileOrder(orderId, order.provider, order.metadata).catch(e => console.error('Order reconcile failed:', e));
    }

    const { data: current, error: currentError } = await db
      .from('orders')
      .select('status, paid_at, kind, provider, currency, total_cents')
      .eq('id', orderId)
      .single();
    if (currentError) throw currentError;
    return {
      status: 200,
      body: {
        orderId,
        kind: current.kind,
        status: current.status,
        paidAt: current.paid_at,
        provider: current.provider,
        currency: current.currency,
        amountMinor: current.total_cents,
      },
    };
  } catch (e) {
    return failure(e);
  }
}

/**
 * Guest-safe status check for one Send Love contribution. The random `loveToken` stored on the
 * order is the proof that the caller owns the receipt; the page id alone is not enough.
 */
export async function getLoveContributionStatus(orderId: string, token: string): Promise<PaymentResult> {
  if (!UUID_RE.test(orderId) || typeof token !== 'string' || token.length < 20) {
    return fail(400, 'Invalid contribution');
  }

  try {
    const db = supabaseAdmin();
    const { data: order, error } = await db
      .from('orders')
      .select('id, kind, status, provider, metadata, currency, total_cents, paid_at')
      .eq('id', orderId)
      .maybeSingle();
    if (error) throw error;
    if (!order || order.kind !== 'love_contribution' || order.metadata?.loveToken !== token) {
      return fail(404, 'Contribution not found');
    }

    if (order.status === 'pending') {
      await reconcileOrder(orderId, order.provider, order.metadata).catch(e =>
        console.error('Love contribution reconcile failed:', e),
      );
    }

    const { data: current, error: currentError } = await db
      .from('orders')
      .select('status, paid_at, currency, total_cents')
      .eq('id', orderId)
      .single();
    if (currentError) throw currentError;

    return {
      status: 200,
      body: {
        orderId,
        pageId: order.metadata?.pageId ?? null,
        status: current.status,
        paidAt: current.paid_at,
        currency: current.currency,
        amountMinor: current.total_cents,
      },
    };
  } catch (e) {
    return failure(e);
  }
}

async function reconcileOrder(
  orderId: string,
  provider: string,
  metadata?: Record<string, unknown> | null,
): Promise<void> {
  if (provider !== 'stripe' && provider !== 'paystack') return;

  // Paystack uses the internal order id as the reference. Stripe's checkout session id is stored in
  // the order metadata when the session is created; older rows fall back to the webhook.
  const providerReference =
    provider === 'paystack'
      ? orderId
      : typeof metadata?.providerReference === 'string'
        ? metadata.providerReference
        : null;
  if (!providerReference) return;

  const result = await providerAdapter(provider).verify(providerReference);
  await fulfilOrder(orderId, provider, result);
}

/** Verifies the Paystack webhook signature, then fulfils the referenced order. Paystack retries on non-200. */
export async function handlePaystackWebhook(
  rawBody: Buffer,
  headers: paystack.PaystackWebhookHeaders | string | undefined,
): Promise<PaymentResult> {
  const normalizedHeaders: paystack.PaystackWebhookHeaders =
    typeof headers === 'string' ? { legacySignature: headers } : (headers ?? {});

  let matched: string | null;
  try {
    matched = paystack.verifyWebhookSignature(rawBody, normalizedHeaders);
  } catch (e) {
    return failure(e);
  }
  if (!matched) return fail(401, 'Invalid signature');

  let event: any;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return fail(400, 'Invalid JSON');
  }
  if (!event || typeof event !== 'object' || typeof event.event !== 'string') {
    return fail(400, 'Invalid event');
  }

  const reference = typeof event?.data?.reference === 'string' ? event.data.reference : null;
  const orderId = reference && UUID_RE.test(reference) ? reference : null;
  const data = event?.data ?? {};
  // Subscription events do not always carry a transaction reference or numeric id. Build a stable
  // key from the most specific identifier so retries dedupe instead of overwriting each other.
  const eventKey =
    data?.id != null
      ? String(data.id)
      : data?.invoice_code
        ? String(data.invoice_code)
        : data?.subscription_code
          ? String(data.subscription_code)
          : data?.subscription?.subscription_code
            ? String(data.subscription.subscription_code)
            : data?.plan?.plan_code
              ? String(data.plan.plan_code)
              : reference ?? createHash('sha256').update(rawBody).digest('hex').slice(0, 32);
  const eventRecordId = `paystack:${event.event}:${eventKey}`;

  try {
    // Persist before doing any slow work. A duplicate delivery still runs through idempotent
    // fulfilment, which is what makes retries and out-of-order events safe.
    await recordEvent(eventRecordId, 'paystack', event.event, {
      payload: event,
      providerReference: reference,
      orderId,
    });

    if (event.event === 'charge.success' && orderId) {
      await fulfilPaystackOrder(orderId);
    } else if (event.event === 'charge.failed' && orderId) {
      try {
        await notifyPaymentFailed({
          orderId,
          attemptKey: eventKey,
          reason:
            typeof data?.gateway_response === 'string'
              ? data.gateway_response
              : typeof data?.message === 'string'
                ? data.message
                : null,
        });
      } catch (emailError) {
        console.warn('Payment failed email skipped:', emailError);
      }
    } else if (event.event === 'subscription.create') {
      await handlePaystackSubscriptionCreated(data);
    } else if (event.event === 'invoice.update' || event.event === 'invoice.paid') {
      await handlePaystackSubscriptionInvoice(data);
    } else if (event.event === 'invoice.payment_failed') {
      await handlePaystackSubscriptionFailed(data);
    } else if (event.event === 'subscription.not_renew') {
      await setPaystackSubscriptionStatus(data, 'non-renewing');
    } else if (event.event === 'subscription.disable') {
      await handlePaystackSubscriptionDisabled(data);
    } else if (event.event.includes('dispute')) {
      await handlePaystackDisputeEvent(event.event, data);
    } else if (event.event === 'refund.processed' || event.event === 'refund.failed') {
      await handlePaystackRefundEvent(event.event, data);
    } else if (event.event === 'transfer.success' || event.event === 'transfer.failed' || event.event === 'transfer.reversed') {
      await handlePaystackTransferEvent(event.event, data);
    }

    await markEventProcessed(eventRecordId);
    return { status: 200, body: { received: true } };
  } catch (e) {
    console.error('Paystack webhook processing failed:', e);
    await markEventError(eventRecordId, e).catch(markError => console.error('Could not flag webhook event:', markError));
    await sendOpsAlert({
      key: `ops:payment-webhook:paystack:${eventRecordId}`,
      kind: 'payment_webhook_failure',
      title: `Paystack webhook failed: ${event.event}`,
      detail: e instanceof Error ? e.message : String(e),
      fields: [
        { label: 'Event', value: event.event },
        { label: 'Record', value: eventRecordId },
        { label: 'Reference', value: reference || 'n/a' },
        ...(orderId ? [{ label: 'Order', value: orderId }] : []),
      ],
      linkPath: '/admin',
    }).catch(() => undefined);
    return fail(500, 'Could not process event');
  }
}

/** Maps Paystack dispute webhooks (`charge.dispute.*`) to the shared dispute notifier. */
async function handlePaystackDisputeEvent(event: string, data: any): Promise<void> {
  const candidates = [
    data?.transaction?.reference,
    data?.reference,
    data?.transaction?.metadata?.orderId,
    data?.metadata?.orderId,
  ];
  const orderId =
    candidates.find((value): value is string => typeof value === 'string' && UUID_RE.test(value)) ??
    null;
  const disputeId = String(
    data?.id ?? data?.dispute_id ?? data?.reference ?? data?.transaction?.reference ?? 'dispute',
  );
  const status = event.includes('resolve')
    ? data?.resolution === 'merchant-accepted'
      ? 'lost'
      : 'won'
    : event.includes('remind')
      ? 'updated'
      : 'opened';
  const amount = Number(data?.amount ?? data?.transaction?.amount ?? 0);
  const currency =
    typeof data?.currency === 'string'
      ? data.currency.toUpperCase()
      : typeof data?.transaction?.currency === 'string'
        ? data.transaction.currency.toUpperCase()
        : 'NGN';
  const reason =
    typeof data?.reason === 'string'
      ? data.reason
      : typeof data?.message === 'string'
        ? data.message
        : null;
  const dueRaw = data?.evidence_due_by ?? data?.due_date ?? data?.deadline;
  const evidenceDueBy = isoOrNull(dueRaw);

  if (orderId) {
    await notifyDisputeUpdate({
      disputeId,
      orderId,
      status,
      amountCents: Number.isFinite(amount) && amount > 0 ? amount : null,
      currency,
      reason,
      evidenceDueBy,
    });
    return;
  }
  await sendOpsAlert({
    key: `ops:dispute:${disputeId}:${status}`,
    kind: 'dispute',
    title: `Payment dispute ${status} (unmatched order)`,
    detail: reason,
    fields: [
      { label: 'Dispute', value: disputeId },
      { label: 'Event', value: event },
      ...(reason ? [{ label: 'Reason', value: reason }] : []),
    ],
    linkPath: '/admin',
  }).catch(() => undefined);
}

/**
 * A refund that Paystack could not complete after accepting it: release the reserved creator share
 * and restore the buyer's entitlement. A completed refund is normally already settled synchronously.
 */
async function handlePaystackRefundEvent(event: string, data: any): Promise<void> {
  const providerRefundId = data?.id != null ? String(data.id) : null;
  if (!providerRefundId) return;

  const { data: refund, error } = await supabaseAdmin()
    .from('order_refunds')
    .select('id, status')
    .eq('provider_refund_id', providerRefundId)
    .maybeSingle();
  if (error) throw error;
  if (!refund) return;

  if (event === 'refund.failed') {
    const reason = typeof data?.reason === 'string' ? data.reason : 'Paystack could not complete the refund';
    const { error: failError } = await supabaseAdmin().rpc('fail_creator_refund', {
      p_refund_id: refund.id,
      p_reason: reason,
    });
    if (failError) throw failError;
    try {
      await notifyRefundUpdate({ refundId: String(refund.id), status: 'failed' });
    } catch (emailError) {
      console.warn('Refund failure email skipped:', emailError);
    }
    return;
  }

  const { error: settleError } = await supabaseAdmin().rpc('settle_creator_refund', {
    p_refund_id: refund.id,
    p_provider_refund_id: providerRefundId,
  });
  if (settleError) throw settleError;
  try {
    await notifyRefundUpdate({ refundId: String(refund.id), status: 'completed' });
  } catch (emailError) {
    console.warn('Refund completion email skipped:', emailError);
  }
}

/** Settles a payout once Paystack reports the transfer result. */
async function handlePaystackTransferEvent(event: string, data: any): Promise<void> {
  const reference = typeof data?.reference === 'string' ? data.reference : null;
  if (!reference || !UUID_RE.test(reference)) return;

  const transferCode =
    typeof data?.transfer_code === 'string'
      ? data.transfer_code
      : typeof data?.id === 'number'
        ? String(data.id)
        : null;
  const failed = event === 'transfer.failed' || event === 'transfer.reversed';
  const failureReason = failed
    ? typeof data?.reason === 'string'
      ? data.reason
      : 'Paystack could not complete the transfer'
    : null;

  const { error } = await supabaseAdmin().rpc('settle_creator_payout', {
    p_payout_id: reference,
    p_status: failed ? 'failed' : 'paid',
    p_transfer_id: transferCode,
    p_failure_reason: failureReason,
  });
  if (error) throw error;

  try {
    await notifyPayoutUpdate({
      payoutId: reference,
      status: failed ? 'failed' : 'paid',
      failureReason,
    });
  } catch (emailError) {
    console.warn('Payout update email skipped:', emailError);
  }
}

function paystackSubscriptionCode(data: any): string | null {
  const code = data?.subscription?.subscription_code ?? data?.subscription_code ?? data?.code;
  return typeof code === 'string' && /^SUB_[A-Za-z0-9]+$/.test(code) ? code : null;
}

function paystackPlanCode(data: any): string | null {
  const code = data?.plan?.plan_code ?? data?.plan_code;
  return typeof code === 'string' && /^PLN_[A-Za-z0-9]+$/.test(code) ? code : null;
}

function paystackCustomerEmail(data: any): string | null {
  const email = data?.customer?.email ?? data?.email;
  return typeof email === 'string' && email.includes('@') ? email.toLowerCase() : null;
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Merges subscription state onto an existing Firestore member. Never creates a membership. */
async function updateCommunityMemberSubscription(
  communityId: string,
  memberId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  const fs = firestoreAdmin();
  const ref = fs.doc(`communities/${communityId}/members/${memberId}`);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  await ref.set(fields, { merge: true });
}

/** Removes paid access when a subscription ends. A newer subscription is left alone. */
async function revokeCommunityMembership(
  communityId: string,
  memberId: string,
  subscriptionCode: string,
): Promise<void> {
  const fs = firestoreAdmin();
  const communityRef = fs.doc(`communities/${communityId}`);
  const memberRef = fs.doc(`communities/${communityId}/members/${memberId}`);

  await fs.runTransaction(async tx => {
    const memberSnap = await tx.get(memberRef);
    if (!memberSnap.exists) return;
    const member = memberSnap.data() ?? {};
    // If the member has already started a different subscription, leave the new one in place.
    if (member.providerSubscriptionId && member.providerSubscriptionId !== subscriptionCode) return;
    tx.delete(memberRef);
    tx.update(communityRef, { memberCount: FieldValue.increment(-1) });
  });
}

interface PlatformSubscriptionRow {
  id: string;
  buyer_id: string;
  plan_id: string;
  provider_subscription_id: string | null;
  provider_email_token: string | null;
  currency: string;
  amount_cents: number;
  interval: string;
  status: string;
  current_period_end: string | null;
  last_order_id: string | null;
  last_invoice_code: string | null;
}

async function platformSubscriptionByCode(code: string): Promise<PlatformSubscriptionRow | null> {
  const { data, error } = await supabaseAdmin()
    .from('platform_subscriptions')
    .select(
      'id, buyer_id, plan_id, provider_subscription_id, provider_email_token, currency, amount_cents, interval, status, current_period_end, last_order_id, last_invoice_code',
    )
    .eq('provider_subscription_id', code)
    .maybeSingle();
  if (error) throw error;
  return (data as PlatformSubscriptionRow | null) ?? null;
}

/**
 * Links a Paystack subscription to the pending Kith Premium row created before checkout.
 * Returns false when the plan does not belong to Kith Premium, so the community path can run.
 */
async function handlePaystackPlatformSubscriptionCreated(
  data: any,
  planCode: string,
  subscriptionCode: string,
): Promise<boolean> {
  const db = supabaseAdmin();
  const { data: plans, error: planError } = await db
    .from('platform_subscription_plans')
    .select('plan_id')
    .eq('provider_plan_code', planCode)
    .limit(1);
  if (planError) throw planError;
  if (!plans?.length) return false;

  const { data: pending, error: pendingError } = await db
    .from('platform_subscriptions')
    .select('id, buyer_id, status')
    .eq('provider_plan_code', planCode)
    .is('provider_subscription_id', null)
    .order('created_at', { ascending: false })
    .limit(25);
  if (pendingError) throw pendingError;

  let target = (pending ?? [])[0] as { id: string; buyer_id: string; status: string } | undefined;
  const email = paystackCustomerEmail(data);

  if (!target) {
    // Repeated subscription.create after the link was stored.
    const { data: linked, error: linkedError } = await db
      .from('platform_subscriptions')
      .select('id, buyer_id, status')
      .eq('provider_subscription_id', subscriptionCode)
      .maybeSingle();
    if (linkedError) throw linkedError;
    if (!linked) return true;
    target = linked as { id: string; buyer_id: string; status: string };
  } else if ((pending ?? []).length > 1 && email) {
    // Several buyers can share one plan. Match the Paystack customer email to the buyer.
    const buyerIds = (pending ?? []).map(row => row.buyer_id);
    const { data: users, error: usersError } = await db.from('users').select('id, email').in('id', buyerIds);
    if (usersError) throw usersError;
    const matched = (pending ?? []).find(row =>
      (users ?? []).some(
        user => user.id === row.buyer_id && String(user.email ?? '').toLowerCase() === email,
      ),
    );
    if (matched) target = matched as { id: string; buyer_id: string; status: string };
  }

  // The buyer left before Paystack finished creating the subscription. Stop it immediately.
  if (target.status === 'cancelled' || target.status === 'completed') {
    const token = typeof data?.email_token === 'string' ? data.email_token : '';
    if (token) {
      await paystack
        .disableSubscription({ code: subscriptionCode, token })
        .catch(e => console.error('Could not disable a cancelled Premium subscription', subscriptionCode, e));
    }
    const { error: cancelError } = await db
      .from('platform_subscriptions')
      .update({
        provider_subscription_id: subscriptionCode,
        provider_email_token: token || null,
        status: 'cancelled',
        updated_at: new Date().toISOString(),
      })
      .eq('id', target.id);
    if (cancelError) throw cancelError;
    return true;
  }

  const periodEnd = isoOrNull(data?.next_payment_date);
  const { error: updateError } = await db
    .from('platform_subscriptions')
    .update({
      provider_subscription_id: subscriptionCode,
      provider_customer_code:
        typeof data?.customer?.customer_code === 'string' ? data.customer.customer_code : null,
      provider_email_token: typeof data?.email_token === 'string' ? data.email_token : null,
      status: 'active',
      current_period_end: periodEnd,
      updated_at: new Date().toISOString(),
    })
    .eq('id', target.id);
  if (updateError) throw updateError;

  // Entitlement is granted by the paid invoice/charge, not by subscription.create.
  return true;
}

/**
 * Credits a Kith Premium renewal. The webhook body is never trusted for the amount: the
 * transaction is re-verified with Paystack before an order is written or access is extended.
 */
async function handlePlatformSubscriptionInvoice(
  data: any,
  subscription: PlatformSubscriptionRow,
): Promise<void> {
  const reference = typeof data?.transaction?.reference === 'string' ? data.transaction.reference : null;
  if (!reference) throw new Error('Successful Premium invoice has no transaction reference');
  const invoiceCode = String(data?.invoice_code ?? data?.id ?? reference);

  const db = supabaseAdmin();

  // Initial payments are fulfilled via charge.success with the internal order id. Never credit twice.
  if (UUID_RE.test(reference)) {
    const { data: initialOrder, error: initialError } = await db
      .from('orders')
      .select('id, status')
      .eq('id', reference)
      .maybeSingle();
    if (initialError) throw initialError;
    if (initialOrder) {
      const periodEnd = isoOrNull(data?.period_end) ?? isoOrNull(data?.subscription?.next_payment_date);
      if (initialOrder.status === 'paid') await grantOrder(initialOrder.id);
      await updatePlatformSubscriptionPeriod(
        subscription.id,
        subscription.buyer_id,
        invoiceCode,
        initialOrder.id,
        periodEnd,
      );
      return;
    }
  }

  if (subscription.last_invoice_code === invoiceCode) {
    if (subscription.last_order_id) await grantOrder(subscription.last_order_id);
    return;
  }

  const { data: existingOrder, error: existingError } = await db
    .from('orders')
    .select('id')
    .eq('kind', 'platform_subscription')
    .contains('metadata', { invoiceCode })
    .maybeSingle();
  if (existingError) throw existingError;
  if (existingOrder) {
    await grantOrder(existingOrder.id);
    return;
  }

  const verified = await paystack.verifyTransaction(reference);
  if (verified.status !== 'success') {
    throw new Error(`Paystack Premium renewal ${reference} is ${verified.status}`);
  }
  const amount = Number(verified.amount);
  const currency = normalizeCurrency(verified.currency);
  if (amount !== subscription.amount_cents || currency !== subscription.currency) {
    throw new Error(
      `Premium renewal amount mismatch: expected ${subscription.amount_cents} ${subscription.currency}, got ${amount} ${currency}`,
    );
  }

  const buyerEmail = await buyerEmailFor(subscription.buyer_id);
  const paidEmail = verified.customer?.email?.toLowerCase();
  if (buyerEmail && paidEmail && paidEmail !== buyerEmail.toLowerCase()) {
    throw new Error('Premium renewal customer email does not match the buyer');
  }

  const periodEnd = isoOrNull(data?.period_end) ?? isoOrNull(data?.subscription?.next_payment_date);
  const orderId = randomUUID();
  const interval = subscription.interval === 'year' ? 'year' : 'month';

  const { error: insertError } = await db.from('orders').insert({
    id: orderId,
    buyer_id: subscription.buyer_id,
    status: 'paid',
    currency,
    total_cents: amount,
    kind: 'platform_subscription',
    target_id: 'kith-premium',
    seller_id: null,
    fee_cents: amount,
    seller_cents: 0,
    provider: 'paystack',
    provider_transaction_id: reference,
    metadata: {
      planId: subscription.plan_id,
      interval,
      renewal: true,
      subscriptionId: subscription.provider_subscription_id,
      invoiceCode,
      periodEnd,
      provider: 'paystack',
    },
    funds_held: false,
    paid_at: new Date().toISOString(),
  });

  if (insertError) {
    if (insertError.code === '23505') {
      const { data: paidOrder, error: paidError } = await db
        .from('orders')
        .select('id')
        .eq('provider_transaction_id', reference)
        .maybeSingle();
      if (paidError) throw paidError;
      if (paidOrder) {
        await grantOrder(paidOrder.id);
        await updatePlatformSubscriptionPeriod(
          subscription.id,
          subscription.buyer_id,
          invoiceCode,
          paidOrder.id,
          periodEnd,
        );
        return;
      }
    }
    throw insertError;
  }

  await grantOrder(orderId);
  await updatePlatformSubscriptionPeriod(
    subscription.id,
    subscription.buyer_id,
    invoiceCode,
    orderId,
    periodEnd,
  );
}

async function updatePlatformSubscriptionPeriod(
  id: string,
  buyerId: string,
  invoiceCode: string,
  orderId: string,
  periodEnd: string | null,
): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('platform_subscriptions')
    .update({
      status: 'active',
      last_invoice_code: invoiceCode,
      last_order_id: orderId,
      ...(periodEnd ? { current_period_end: periodEnd } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);
  if (error) throw error;

  await mergePremiumUser(buyerId, {
    premiumStatus: 'active',
    premiumRenewalCancelledAt: null,
  });
}

/**
 * Links a Paystack subscription to the pending community subscription created before checkout.
 * Paystack identifies the payer by plan + customer email, which is the email we sent to checkout.
 */
async function handlePaystackSubscriptionCreated(data: any): Promise<void> {
  const planCode = paystackPlanCode(data);
  const subscriptionCode = paystackSubscriptionCode(data);
  if (!planCode || !subscriptionCode) {
    console.error('Paystack subscription.create is missing a plan or subscription code');
    return;
  }

  if (await handlePaystackPlatformSubscriptionCreated(data, planCode, subscriptionCode)) return;

  const db = supabaseAdmin();
  const { data: plans, error: planError } = await db
    .from('community_subscription_plans')
    .select('community_id')
    .eq('provider_plan_code', planCode)
    .limit(1);
  if (planError) throw planError;
  if (!plans?.length) {
    // Not a Kith community plan (for example an operator-created plan). Acknowledge and ignore.
    return;
  }

  const { data: pending, error: pendingError } = await db
    .from('community_subscriptions')
    .select('id, community_id, member_id, seller_id, status')
    .eq('provider_plan_code', planCode)
    .is('provider_subscription_id', null)
    .order('created_at', { ascending: false })
    .limit(25);
  if (pendingError) throw pendingError;

  let target = (pending ?? [])[0];
  const email = paystackCustomerEmail(data);
  if (!target) {
    // Repeated subscription.create after the link was stored.
    const { data: linked, error: linkedError } = await db
      .from('community_subscriptions')
      .select('id, community_id, member_id, seller_id, status')
      .eq('provider_subscription_id', subscriptionCode)
      .maybeSingle();
    if (linkedError) throw linkedError;
    if (!linked) return;
    target = linked;
  } else if ((pending ?? []).length > 1 && email) {
    // Several members may share a plan. Disambiguate by the customer email Paystack charged.
    const memberIds = (pending ?? []).map(row => row.member_id);
    const { data: users, error: usersError } = await db.from('users').select('id, email').in('id', memberIds);
    if (usersError) throw usersError;
    const matched = (pending ?? []).find(row =>
      (users ?? []).some(user => user.id === row.member_id && String(user.email ?? '').toLowerCase() === email),
    );
    if (matched) target = matched;
  }

  // The member left before Paystack finished creating the subscription. Stop it immediately so a
  // cancelled checkout can never start billing later.
  if (target.status === 'cancelled' || target.status === 'completed') {
    const token = typeof data?.email_token === 'string' ? data.email_token : '';
    if (token) {
      await paystack
        .disableSubscription({ code: subscriptionCode, token })
        .catch(e => console.error('Could not disable a cancelled subscription', subscriptionCode, e));
    }
    const { error: cancelError } = await db
      .from('community_subscriptions')
      .update({
        provider_subscription_id: subscriptionCode,
        provider_email_token: token || null,
        status: 'cancelled',
        updated_at: new Date().toISOString(),
      })
      .eq('id', target.id);
    if (cancelError) throw cancelError;
    return;
  }

  const periodEnd = isoOrNull(data?.next_payment_date);
  const { error: updateError } = await db
    .from('community_subscriptions')
    .update({
      provider_subscription_id: subscriptionCode,
      provider_customer_code: typeof data?.customer?.customer_code === 'string' ? data.customer.customer_code : null,
      provider_email_token: typeof data?.email_token === 'string' ? data.email_token : null,
      status: 'active',
      current_period_end: periodEnd,
      updated_at: new Date().toISOString(),
    })
    .eq('id', target.id);
  if (updateError) throw updateError;

  await updateCommunityMemberSubscription(target.community_id, target.member_id, {
    providerSubscriptionId: subscriptionCode,
    subscriptionStatus: 'active',
    ...(periodEnd
      ? membershipExpiryFields(periodEnd, addDaysIso(periodEnd, membershipGraceDays()))
      : {}),
  });
}

/**
 * Credits a successful subscription renewal. The webhook body is never trusted for the amount:
 * every transaction is re-verified with Paystack before an order or ledger row is written.
 */
async function handlePaystackSubscriptionInvoice(data: any): Promise<void> {
  const subscriptionCode = paystackSubscriptionCode(data);
  if (!subscriptionCode) return;

  const paid = data?.paid === true || data?.paid === 1;
  if (!paid || data?.status !== 'success') return;

  // Kith Premium subscriptions share the same Paystack webhook shape as community memberships.
  const platform = await platformSubscriptionByCode(subscriptionCode);
  if (platform) {
    await handlePlatformSubscriptionInvoice(data, platform);
    return;
  }

  const db = supabaseAdmin();
  const { data: subscription, error: subscriptionError } = await db
    .from('community_subscriptions')
    .select('id, community_id, member_id, seller_id, currency, amount_cents, last_invoice_code, last_order_id')
    .eq('provider_subscription_id', subscriptionCode)
    .maybeSingle();
  if (subscriptionError) throw subscriptionError;
  if (!subscription) {
    console.error('Paystack invoice for an unknown subscription', subscriptionCode);
    return;
  }

  const reference = typeof data?.transaction?.reference === 'string' ? data.transaction.reference : null;
  if (!reference) throw new Error('Successful subscription invoice has no transaction reference');
  const invoiceCode = String(data?.invoice_code ?? data?.id ?? reference);

  // Initial payments are fulfilled via charge.success with the internal order id. Never credit twice.
  if (UUID_RE.test(reference)) {
    const { data: initialOrder, error: initialError } = await db
      .from('orders')
      .select('id, status')
      .eq('id', reference)
      .maybeSingle();
    if (initialError) throw initialError;
    if (initialOrder) {
      const periodEnd = isoOrNull(data?.period_end) ?? isoOrNull(data?.subscription?.next_payment_date);
      await updateCommunitySubscriptionPeriod(subscription.id, invoiceCode, initialOrder.id, periodEnd);
      return;
    }
  }

  if (subscription.last_invoice_code === invoiceCode) return;

  const { data: existingOrder, error: existingError } = await db
    .from('orders')
    .select('id')
    .eq('kind', 'community_membership')
    .contains('metadata', { invoiceCode })
    .maybeSingle();
  if (existingError) throw existingError;
  if (existingOrder) {
    await grantOrder(existingOrder.id);
    return;
  }

  const verified = await paystack.verifyTransaction(reference);
  if (verified.status !== 'success') {
    throw new Error(`Paystack renewal ${reference} is ${verified.status}`);
  }
  const amount = Number(verified.amount);
  const currency = normalizeCurrency(verified.currency);
  if (amount !== subscription.amount_cents || currency !== subscription.currency) {
    throw new Error(
      `Renewal amount mismatch: expected ${subscription.amount_cents} ${subscription.currency}, got ${amount} ${currency}`,
    );
  }

  const buyerEmail = await buyerEmailFor(subscription.member_id);
  const paidEmail = verified.customer?.email?.toLowerCase();
  if (buyerEmail && paidEmail && paidEmail !== buyerEmail.toLowerCase()) {
    throw new Error('Renewal customer email does not match the member');
  }

  const periodEnd = isoOrNull(data?.period_end) ?? isoOrNull(data?.subscription?.next_payment_date);
  const orderId = randomUUID();
  const fee = computeFee(amount, platformFeeBps());
  const sellerCents = amount - fee;

  const { error: insertError } = await db.from('orders').insert({
    id: orderId,
    buyer_id: subscription.member_id,
    status: 'paid',
    currency,
    total_cents: amount,
    kind: 'community_membership',
    target_id: subscription.community_id,
    seller_id: subscription.seller_id,
    fee_cents: fee,
    seller_cents: sellerCents,
    provider: 'paystack',
    provider_transaction_id: reference,
    metadata: {
      communityId: subscription.community_id,
      memberId: subscription.member_id,
      interval: 'month',
      renewal: true,
      subscriptionId: subscriptionCode,
      invoiceCode,
      periodEnd,
      provider: 'paystack',
    },
    funds_held: !!subscription.seller_id,
    paid_at: new Date().toISOString(),
  });

  if (insertError) {
    if (insertError.code === '23505') {
      // The provider transaction was already recorded. Grant again (idempotent) instead of failing.
      const { data: paidOrder, error: paidError } = await db
        .from('orders')
        .select('id')
        .eq('provider_transaction_id', reference)
        .maybeSingle();
      if (paidError) throw paidError;
      if (paidOrder) {
        await grantOrder(paidOrder.id);
        await updateCommunitySubscriptionPeriod(subscription.id, invoiceCode, paidOrder.id, periodEnd);
        return;
      }
    }
    throw insertError;
  }

  await grantOrder(orderId);
  await updateCommunitySubscriptionPeriod(subscription.id, invoiceCode, orderId, periodEnd);
}

async function updateCommunitySubscriptionPeriod(
  id: string,
  invoiceCode: string,
  orderId: string,
  periodEnd: string | null,
): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('community_subscriptions')
    .update({
      status: 'active',
      last_invoice_code: invoiceCode,
      last_order_id: orderId,
      ...(periodEnd ? { current_period_end: periodEnd } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);
  if (error) throw error;
}

/** A failed renewal starts the grace period; channels lock at the paid period end. */
async function handlePaystackSubscriptionFailed(data: any): Promise<void> {
  const subscriptionCode = paystackSubscriptionCode(data);
  if (!subscriptionCode) return;
  const invoiceKey =
    (typeof data?.invoice_code === 'string' && data.invoice_code) ||
    (typeof data?.invoice?.invoice_code === 'string' && data.invoice.invoice_code) ||
    (typeof data?.reference === 'string' && data.reference) ||
    (data?.id != null ? String(data.id) : null) ||
    subscriptionCode;
  const failureReason =
    typeof data?.reason === 'string' && data.reason.trim() ? data.reason.trim() : null;

  const platform = await platformSubscriptionByCode(subscriptionCode);
  if (platform) {
    const { error } = await supabaseAdmin()
      .from('platform_subscriptions')
      .update({ status: 'attention', updated_at: new Date().toISOString() })
      .eq('id', platform.id);
    if (error) throw error;
    // Keep access through the paid period and grace; reconcile removes it when grace ends.
    await mergePremiumUser(platform.buyer_id, { premiumStatus: 'attention' });
    try {
      const periodEnd = platform.current_period_end ? isoOrNull(platform.current_period_end) : null;
      await notifySubscriptionUpdate({
        uid: platform.buyer_id,
        key: `premium-failed:${platform.id}:${invoiceKey}`,
        planName: 'Kith Premium',
        status: 'payment_failed',
        periodEnd,
        accessUntil: periodEnd ? addDaysIso(periodEnd, membershipGraceDays()) : null,
        amountCents: Number(platform.amount_cents) || null,
        currency: platform.currency || null,
        reason: failureReason,
        linkPath: '/billing',
      });
    } catch (emailError) {
      console.warn('Premium payment-failed email skipped:', emailError);
    }
    return;
  }

  const db = supabaseAdmin();
  const { data: subscription, error } = await db
    .from('community_subscriptions')
    .select('id, community_id, member_id, last_order_id, current_period_end, currency, amount_cents')
    .eq('provider_subscription_id', subscriptionCode)
    .maybeSingle();
  if (error) throw error;
  if (!subscription) return;

  const { error: updateError } = await db
    .from('community_subscriptions')
    .update({ status: 'attention', updated_at: new Date().toISOString() })
    .eq('id', subscription.id);
  if (updateError) throw updateError;

  // Do not remove access before the first successful payment. After that, a failed renewal means
  // the paid period is over: the member enters grace and the nightly job removes them if unpaid.
  if (subscription.last_order_id) {
    const periodEnd = subscription.current_period_end
      ? new Date(subscription.current_period_end)
      : new Date();
    const endIso = Number.isNaN(periodEnd.getTime()) ? new Date().toISOString() : periodEnd.toISOString();
    await updateCommunityMemberSubscription(subscription.community_id, subscription.member_id, {
      subscriptionStatus: 'attention',
      ...membershipExpiryFields(endIso, addDaysIso(endIso, membershipGraceDays())),
    });
  } else {
    await updateCommunityMemberSubscription(subscription.community_id, subscription.member_id, {
      subscriptionStatus: 'attention',
    });
  }

  try {
    const planName = await membershipPlanName(String(subscription.community_id));
    const periodEnd = subscription.current_period_end
      ? isoOrNull(subscription.current_period_end)
      : null;
    await notifySubscriptionUpdate({
      uid: String(subscription.member_id),
      key: `community-failed:${subscription.id}:${invoiceKey}`,
      planName: `${planName} membership`,
      status: 'payment_failed',
      periodEnd,
      accessUntil: periodEnd ? addDaysIso(periodEnd, membershipGraceDays()) : null,
      amountCents: Number(subscription.amount_cents) || null,
      currency: subscription.currency || null,
      reason: failureReason,
      linkPath: `/community/${subscription.community_id}`,
    });
  } catch (emailError) {
    console.warn('Community payment-failed email skipped:', emailError);
  }
}

async function setPaystackSubscriptionStatus(data: any, status: string): Promise<void> {
  const subscriptionCode = paystackSubscriptionCode(data);
  if (!subscriptionCode) return;

  const platform = await platformSubscriptionByCode(subscriptionCode);
  if (platform) {
    const { error } = await supabaseAdmin()
      .from('platform_subscriptions')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', platform.id);
    if (error) throw error;
    // Turning off auto-renew keeps the period the buyer already paid for.
    await mergePremiumUser(platform.buyer_id, { premiumStatus: status });
    return;
  }

  const db = supabaseAdmin();
  const { data: subscription, error } = await db
    .from('community_subscriptions')
    .select('id, community_id, member_id')
    .eq('provider_subscription_id', subscriptionCode)
    .maybeSingle();
  if (error) throw error;
  if (!subscription) return;

  const { error: updateError } = await db
    .from('community_subscriptions')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', subscription.id);
  if (updateError) throw updateError;

  // Access is not removed here: a member who turned off auto-renew keeps the period they paid for.
  await updateCommunityMemberSubscription(subscription.community_id, subscription.member_id, {
    subscriptionStatus: status,
  });
}

async function handlePaystackSubscriptionDisabled(data: any): Promise<void> {
  const subscriptionCode = paystackSubscriptionCode(data);
  if (!subscriptionCode) return;

  const platform = await platformSubscriptionByCode(subscriptionCode);
  if (platform) {
    const periodEnd = platform.current_period_end ? new Date(platform.current_period_end) : null;
    const stillPaid =
      !!periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > Date.now();
    const complete = data?.status === 'complete';
    const status = complete ? 'completed' : stillPaid ? 'non-renewing' : 'cancelled';

    const { error } = await supabaseAdmin()
      .from('platform_subscriptions')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', platform.id);
    if (error) throw error;

    if (stillPaid) {
      const endIso = periodEnd!.toISOString();
      await mergePremiumUser(platform.buyer_id, {
        isPremium: true,
        premiumUntil: endIso,
        premiumUntilMs: periodEnd!.getTime(),
        premiumStatus: complete ? 'completed' : 'non-renewing',
      });
    } else {
      await mergePremiumUser(platform.buyer_id, {
        isPremium: false,
        premiumUntil: periodEnd ? periodEnd.toISOString() : null,
        premiumUntilMs: periodEnd ? periodEnd.getTime() : null,
        premiumStatus: complete ? 'completed' : 'cancelled',
      });
    }
    return;
  }

  const db = supabaseAdmin();
  const { data: subscription, error } = await db
    .from('community_subscriptions')
    .select('id, community_id, member_id, current_period_end')
    .eq('provider_subscription_id', subscriptionCode)
    .maybeSingle();
  if (error) throw error;
  if (!subscription) return;

  const periodEnd = subscription.current_period_end
    ? new Date(subscription.current_period_end)
    : null;
  const stillPaid = !!periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > Date.now();
  const complete = data?.status === 'complete';
  const status = complete ? 'completed' : stillPaid ? 'non-renewing' : 'cancelled';

  const { error: updateError } = await db
    .from('community_subscriptions')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', subscription.id);
  if (updateError) throw updateError;

  if (stillPaid) {
    const endIso = periodEnd!.toISOString();
    await updateCommunityMemberSubscription(subscription.community_id, subscription.member_id, {
      subscriptionStatus: complete ? 'completed' : 'non-renewing',
      ...membershipExpiryFields(endIso, addDaysIso(endIso, membershipGraceDays())),
    });
  } else {
    // Channels are already locked by the expiry rule; keep the doc for grace + renewal.
    await updateCommunityMemberSubscription(subscription.community_id, subscription.member_id, {
      subscriptionStatus: complete ? 'completed' : 'cancelled',
    });
  }
}

async function communitySubscriptionTarget(
  subscriptionCode: string,
): Promise<{ communityId: string; memberId: string } | null> {
  const { data, error } = await supabaseAdmin()
    .from('community_subscriptions')
    .select('community_id, member_id')
    .eq('provider_subscription_id', subscriptionCode)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { communityId: String(data.community_id), memberId: String(data.member_id) };
}

/**
 * Verifies the Stripe webhook signature and handles payment and account events.
 * Stripe retries on non-2xx, so processing errors return 500.
 */
export async function handleStripeWebhook(rawBody: Buffer, signature: string | undefined): Promise<PaymentResult> {
  let event: Stripe.Event;
  try {
    if (!signature) return fail(400, 'Missing signature');
    event = stripeApi.constructWebhookEvent(rawBody, signature);
  } catch {
    return fail(400, 'Invalid signature');
  }

  const recordId = `stripe:${event.id}`;
  const session =
    event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded'
      ? (event.data.object as Stripe.Checkout.Session)
      : null;
  try {
    await recordEvent(recordId, 'stripe', event.type, {
      payload: event,
      providerReference: session?.id ?? null,
      orderId: session?.client_reference_id && UUID_RE.test(session.client_reference_id) ? session.client_reference_id : null,
    });

    if (session) {
      await fulfilStripeSession(session.id);
    } else if (event.type === 'checkout.session.async_payment_failed') {
      const failed = event.data.object as any;
      const orderId = stripeSessionOrderId(failed);
      if (orderId) {
        try {
          await notifyPaymentFailed({
            orderId,
            attemptKey:
              typeof failed?.payment_intent === 'string' ? failed.payment_intent : event.id,
            reason: failed?.last_payment_error?.message || null,
          });
        } catch (emailError) {
          console.warn('Stripe async payment-failed email skipped:', emailError);
        }
      }
    } else if (event.type === 'payment_intent.payment_failed') {
      const intent = event.data.object as Stripe.PaymentIntent & {
        last_payment_error?: { message?: string | null } | null;
      };
      const orderId =
        typeof intent.metadata?.orderId === 'string' && UUID_RE.test(intent.metadata.orderId)
          ? intent.metadata.orderId
          : null;
      if (orderId) {
        try {
          await notifyPaymentFailed({
            orderId,
            attemptKey: intent.id || event.id,
            reason: intent.last_payment_error?.message || null,
          });
        } catch (emailError) {
          console.warn('Stripe payment-failed email skipped:', emailError);
        }
      }
    } else if (event.type.startsWith('charge.dispute.')) {
      await handleStripeDisputeEvent(event);
    } else if (event.type === 'account.updated') {
      const account = event.data.object as Stripe.Account;
      await syncConnectRow(await stripeApi.retrieveAccountState(account.id));
    } else if (event.type.startsWith('transfer.')) {
      await handleTransferEvent(event);
    }

    await markEventProcessed(recordId);
    return { status: 200, body: { received: true } };
  } catch (e) {
    console.error('Stripe webhook processing failed:', e);
    await markEventError(recordId, e).catch(markError => console.error('Could not flag webhook event:', markError));
    await sendOpsAlert({
      key: `ops:payment-webhook:stripe:${recordId}`,
      kind: 'payment_webhook_failure',
      title: `Stripe webhook failed: ${event.type}`,
      detail: e instanceof Error ? e.message : String(e),
      fields: [
        { label: 'Event', value: event.type },
        { label: 'Record', value: recordId },
      ],
      linkPath: '/admin',
    }).catch(() => undefined);
    return fail(500, 'Could not process event');
  }
}

async function resolveStripeDisputeOrderId(dispute: any): Promise<string | null> {
  const direct = dispute?.metadata?.orderId;
  if (typeof direct === 'string' && UUID_RE.test(direct)) return direct;
  const paymentIntent =
    typeof dispute?.payment_intent === 'string'
      ? dispute.payment_intent
      : typeof dispute?.payment_intent?.id === 'string'
        ? dispute.payment_intent.id
        : null;
  if (paymentIntent) {
    try {
      const { data } = await supabaseAdmin()
        .from('orders')
        .select('id')
        .eq('provider_transaction_id', paymentIntent)
        .maybeSingle();
      if (data?.id) return String(data.id);
    } catch {
      /* fall through */
    }
  }
  const chargeId =
    typeof dispute?.charge === 'string'
      ? dispute.charge
      : typeof dispute?.charge?.id === 'string'
        ? dispute.charge.id
        : null;
  if (chargeId) {
    try {
      const { data } = await supabaseAdmin()
        .from('orders')
        .select('id')
        .eq('provider_transaction_id', chargeId)
        .maybeSingle();
      if (data?.id) return String(data.id);
    } catch {
      /* fall through */
    }
  }
  return null;
}

/** Notifies buyer/seller/ops for Stripe `charge.dispute.created|updated|closed` events. */
async function handleStripeDisputeEvent(event: Stripe.Event): Promise<void> {
  const dispute = event.data.object as any;
  const disputeId = String(dispute?.id || event.id);
  const status =
    event.type === 'charge.dispute.created'
      ? 'opened'
      : event.type === 'charge.dispute.closed'
        ? dispute?.status === 'won'
          ? 'won'
          : 'lost'
        : 'updated';
  const orderId = await resolveStripeDisputeOrderId(dispute);
  const amountCents = Number(dispute?.amount) || 0;
  const currency = typeof dispute?.currency === 'string' ? dispute.currency.toUpperCase() : 'USD';
  const reason = typeof dispute?.reason === 'string' ? dispute.reason : null;
  const dueSeconds = Number(dispute?.evidence_details?.due_by);
  const evidenceDueBy =
    Number.isFinite(dueSeconds) && dueSeconds > 0
      ? new Date(dueSeconds * 1000).toISOString()
      : null;

  if (orderId) {
    await notifyDisputeUpdate({
      disputeId,
      orderId,
      status,
      amountCents,
      currency,
      reason,
      evidenceDueBy,
    });
    return;
  }
  await sendOpsAlert({
    key: `ops:dispute:${disputeId}:${status}`,
    kind: 'dispute',
    title: `Payment dispute ${status} (unmatched order)`,
    detail: reason,
    fields: [
      { label: 'Dispute', value: disputeId },
      { label: 'Amount', value: `${currency} ${(amountCents / 100).toFixed(2)}` },
      ...(reason ? [{ label: 'Reason', value: reason }] : []),
    ],
    linkPath: '/admin',
  }).catch(() => undefined);
}

function stripeSessionOrderId(session: any): string | null {
  const direct = session?.client_reference_id;
  if (typeof direct === 'string' && UUID_RE.test(direct)) return direct;
  const fromMetadata = session?.metadata?.orderId;
  return typeof fromMetadata === 'string' && UUID_RE.test(fromMetadata) ? fromMetadata : null;
}

/** Settles a withdrawal when Stripe reports the transfer outcome. Safe to call more than once. */
async function handleTransferEvent(event: Stripe.Event): Promise<void> {
  const transfer = event.data.object as Stripe.Transfer;
  const payoutId = typeof transfer.metadata?.payoutId === 'string' ? transfer.metadata.payoutId : '';
  if (!UUID_RE.test(payoutId)) return;

  if (event.type === 'transfer.reversed') {
    await supabaseAdmin().rpc('settle_creator_payout', {
      p_payout_id: payoutId,
      p_status: 'failed',
      p_failure_reason: 'Stripe could not complete the transfer',
    });
    try {
      await notifyPayoutUpdate({
        payoutId,
        status: 'failed',
        failureReason: 'Stripe could not complete the transfer',
      });
    } catch (emailError) {
      console.warn('Payout reversal email skipped:', emailError);
    }
    return;
  }
  if (event.type === 'transfer.created' || event.type === 'transfer.updated') {
    await supabaseAdmin().rpc('settle_creator_payout', {
      p_payout_id: payoutId,
      p_status: 'paid',
      p_transfer_id: transfer.id,
    });
  }
}

interface RecordEventExtra {
  payload?: unknown;
  providerReference?: string | null;
  orderId?: string | null;
}

async function recordEvent(
  id: string,
  provider: string,
  type: string,
  extra: RecordEventExtra = {},
): Promise<void> {
  const full = {
    id,
    provider,
    type,
    payload: extra.payload ?? null,
    provider_reference: extra.providerReference ?? null,
    order_id: extra.orderId ?? null,
  };
  const { error } = await supabaseAdmin()
    .from('payment_events')
    .upsert(full, { onConflict: 'id', ignoreDuplicates: true });
  if (!error) return;

  // Deploying the code before the audit migration must not break Stripe fulfilment. Keep the basic
  // audit row and let the handler carry on; the new columns activate as soon as the migration lands.
  if (isMissingColumn(error)) {
    const { error: fallbackError } = await supabaseAdmin()
      .from('payment_events')
      .upsert({ id, provider, type }, { onConflict: 'id', ignoreDuplicates: true });
    if (!fallbackError) return;
    throw fallbackError;
  }
  throw error;
}

async function markEventProcessed(id: string): Promise<void> {
  const { error } = await supabaseAdmin()
    .from('payment_events')
    .update({ processed_at: new Date().toISOString(), processing_error: null })
    .eq('id', id);
  if (error && !isMissingColumn(error)) throw error;
}

async function markEventError(id: string, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const { error: updateError } = await supabaseAdmin()
    .from('payment_events')
    .update({ processing_error: message.slice(0, 1000) })
    .eq('id', id);
  if (updateError && !isMissingColumn(updateError)) throw updateError;
}

/** Stores the provider session id so the order-status poll can verify without waiting for a webhook. */
async function setOrderProviderReference(orderId: string, providerReference: string): Promise<void> {
  const db = supabaseAdmin();
  const { data, error } = await db.from('orders').select('metadata').eq('id', orderId).single();
  if (error) throw error;
  const metadata =
    data?.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
      ? (data.metadata as Record<string, unknown>)
      : {};
  const { error: updateError } = await db
    .from('orders')
    .update({ metadata: { ...metadata, providerReference } })
    .eq('id', orderId);
  if (updateError) throw updateError;
}

/** Fetches the session from Stripe, never trusting the webhook body alone, then fulfils the order. */
async function fulfilStripeSession(sessionId: string): Promise<void> {
  const result = await providerAdapter('stripe').verify(sessionId);
  if (result.status !== 'success' || !UUID_RE.test(result.reference)) return;
  await fulfilOrder(result.reference, 'stripe', result);
}

async function fulfilPaystackOrder(orderId: string): Promise<void> {
  if (!UUID_RE.test(orderId)) return;
  const result = await providerAdapter('paystack').verify(orderId);
  await fulfilOrder(orderId, 'paystack', result);
}

async function buyerEmailFor(buyerId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin().from('users').select('email').eq('id', buyerId).maybeSingle();
  if (error) throw error;
  const email = typeof data?.email === 'string' ? data.email : null;
  // Placeholder addresses are not real contact addresses and cannot match a provider customer.
  return email && !email.endsWith('@users.kith.local') ? email : null;
}

/**
 * Applies an already-verified provider result to an order.
 *
 * The provider result is checked against the database (reference, order metadata, buyer, amount and
 * currency) before the order becomes paid. A mismatch marks the order failed and grants nothing.
 * Safe to call repeatedly: the status update only matches pending orders and grants are idempotent.
 */
async function fulfilOrder(
  orderId: string,
  provider: PaymentProviderId,
  result: NormalizedPaymentResult,
): Promise<void> {
  if (!UUID_RE.test(orderId)) return;
  const db = supabaseAdmin();
  const { data: order, error } = await db
    .from('orders')
    .select('id, buyer_id, status, provider, total_cents, currency, metadata')
    .eq('id', orderId)
    .maybeSingle();
  if (error) throw error;
  if (!order || order.provider !== provider) return;

  if (order.status === 'paid') {
    // Webhook retry / status poll after fulfilment: grants are idempotent by order id.
    await grantOrder(orderId);
    return;
  }
  if (order.status !== 'pending') return;

  if (!isSuccess(result.status)) {
    if (isTerminalFailure(result.status)) {
      await db.from('orders').update({ status: 'failed' }).eq('id', orderId).eq('status', 'pending');
    }
    return;
  }

  const buyerEmail = await buyerEmailFor(order.buyer_id);
  const validation = validatePaymentResult(order, result, buyerEmail);
  if (!validation.ok) {
    console.error('Payment verification rejected for order', orderId, validation.reason, validation.message);
    await db.from('orders').update({ status: 'failed' }).eq('id', orderId).eq('status', 'pending');
    return;
  }

  const { error: claimError } = await db
    .from('orders')
    .update({
      status: 'paid',
      paid_at: new Date().toISOString(),
      provider_transaction_id: result.providerTransactionId,
    })
    .eq('id', orderId)
    .eq('status', 'pending');
  if (claimError) throw claimError;

  await grantOrder(orderId);
}

/** Grants what a paid order is for. Each kind is idempotent, so a retry never double-grants. */
async function grantOrder(orderId: string): Promise<void> {
  const { data: order, error } = await supabaseAdmin()
    .from('orders')
    .select('id, kind, buyer_id, target_id, total_cents, currency, metadata, seller_id, seller_cents, fee_cents, funds_held')
    .eq('id', orderId)
    .single();
  if (error) throw error;

  // Platform-held sales credit the seller's withdrawable balance. Idempotent per order.
  if (order.funds_held && order.seller_id && order.seller_cents > 0) {
    await creditCreatorEarnings(order);
  }

  if (order.kind === 'product') {
    await grantPurchases(orderId);
  } else if (order.kind === 'event_ticket') {
    await grantEventRegistration(order);
  } else if (order.kind === 'event_boost') {
    await grantBoost(order);
  } else if (order.kind === 'product_boost') {
    await grantProductPromotion(order);
  } else if (order.kind === 'community_membership') {
    await grantCommunityMembership(order);
  } else if (order.kind === 'platform_subscription') {
    await grantPlatformSubscription(order);
  } else if (order.kind === 'love_contribution') {
    await grantLoveContribution(order);
  }

  // Receipts and sale alerts are idempotent per order and never fail fulfilment.
  try {
    await notifyOrderPaid(orderId);
  } catch (emailError) {
    console.warn('Order email notification skipped:', emailError);
  }
}

/**
 * Records a paid Send Love contribution. The ledger credit already happened in
 * `creditCreatorEarnings`; this row is the public activity entry and the idempotency key is the
 * order id, so a retried webhook cannot create a second contribution.
 */
async function grantLoveContribution(order: OrderRow): Promise<void> {
  const metadata = order.metadata ?? {};
  const pageId = typeof metadata.pageId === 'string' ? metadata.pageId : '';
  const amountCents = Number(metadata.contributionAmountMinor);
  const email = typeof metadata.contributorEmail === 'string' ? metadata.contributorEmail : '';
  if (!UUID_RE.test(pageId) || !Number.isSafeInteger(amountCents) || amountCents <= 0 || !email) {
    throw new Error(`Send Love order ${order.id} is missing contribution details`);
  }

  const { error } = await supabaseAdmin().from('love_contributions').insert({
    page_id: pageId,
    order_id: order.id,
    contributor_id: typeof metadata.contributorId === 'string' ? metadata.contributorId : null,
    buyer_id: order.buyer_id,
    contributor_name: String(metadata.contributorName ?? 'A friend').slice(0, 120),
    contributor_email: email,
    contributor_phone: typeof metadata.contributorPhone === 'string' ? metadata.contributorPhone : null,
    amount_cents: amountCents,
    fee_cents: Math.max(0, Number(order.fee_cents) || 0),
    // Progress counts what the beneficiary actually receives, never the giver's gross total.
    net_cents: Math.max(0, Number(order.seller_cents) || 0),
    currency: order.currency,
    message: typeof metadata.message === 'string' ? metadata.message : null,
    anonymous: metadata.anonymous === true,
  });
  if (error && error.code !== '23505') throw error; // 23505 = already recorded

  // Contributor receipt + host alert, deduped per order.
  try {
    await notifyLoveContributionPaid(order);
  } catch (emailError) {
    console.warn('Send Love email notification skipped:', emailError);
  }
}

/** Credits the seller's platform balance for a paid, platform-held order. */
async function creditCreatorEarnings(order: OrderRow): Promise<void> {
  if (!order.seller_id || !order.seller_cents || order.seller_cents <= 0) return;
  await ensureSupabaseUser(order.seller_id);
  const { error } = await supabaseAdmin().from('creator_ledger').insert({
    creator_id: order.seller_id,
    currency: order.currency,
    amount_cents: order.seller_cents,
    kind: 'sale',
    order_id: order.id,
    available_at: payoutAvailableAt(payoutHoldDays()),
  });
  if (error && error.code !== '23505') throw error; // 23505 = already credited
}

/**
 * Extends a product's promotion from now, or from the current end date if it's still running.
 * Keyed by order id, so a retried webhook never extends it twice.
 */
async function grantProductPromotion(order: OrderRow): Promise<void> {
  const tier = PRODUCT_PROMO_TIERS[order.metadata?.tierId as ProductPromoTierId];
  if (!tier || !order.target_id) throw new Error(`Unknown promotion tier on order ${order.id}`);

  const db = supabaseAdmin();
  const { data: product, error } = await db
    .from('products')
    .select('promoted_until, promoted_order_id')
    .eq('id', order.target_id)
    .single();
  if (error) throw error;
  if (product.promoted_order_id === order.id) return;

  const now = Date.now();
  const current = product.promoted_until ? new Date(product.promoted_until).getTime() : 0;
  const start = current > now ? current : now;
  const { error: updateError } = await db
    .from('products')
    .update({ promoted_until: new Date(start + tier.days * DAY).toISOString(), promoted_order_id: order.id })
    .eq('id', order.target_id);
  if (updateError) throw updateError;
}

async function grantPurchases(orderId: string): Promise<void> {
  const db = supabaseAdmin();
  const { data: order, error: orderError } = await db.from('orders').select('buyer_id').eq('id', orderId).single();
  if (orderError) throw orderError;
  const { data: items, error: itemsError } = await db
    .from('order_items')
    .select('product_id, unit_price_cents')
    .eq('order_id', orderId);
  if (itemsError) throw itemsError;

  for (const item of items ?? []) {
    const { error } = await db.from('purchases').insert({
      id: randomUUID(),
      buyer_id: order.buyer_id,
      product_id: item.product_id,
      order_id: orderId,
      price_cents: item.unit_price_cents,
      status: 'completed',
    });
    if (error && error.code !== '23505') throw error; // 23505 = already granted
  }
}

type OrderRow = {
  id: string;
  buyer_id: string;
  target_id: string | null;
  total_cents: number;
  currency: string;
  metadata?: any;
  seller_id?: string | null;
  seller_cents?: number;
  fee_cents?: number;
  funds_held?: boolean;
};

async function grantEventRegistration(order: OrderRow): Promise<void> {
  const fs = firestoreAdmin();
  const eventRef = fs.doc(`events/${order.target_id}`);
  const regRef = fs.doc(`events/${order.target_id}/registrations/${order.buyer_id}`);

  await fs.runTransaction(async tx => {
    const existing = await tx.get(regRef);
    if (existing.exists) return;
    tx.set(regRef, {
      userId: order.buyer_id,
      eventId: order.target_id,
      registeredAt: new Date().toISOString(),
      paid: true,
      amount: order.total_cents / 100,
      currency: order.currency,
      orderId: order.id,
    });
    tx.update(eventRef, { attendeeCount: FieldValue.increment(1) });
  });
}

function nextMembershipExpiry(order: OrderRow, existing: any): string {
  const explicit = typeof order.metadata?.periodEnd === 'string' ? new Date(order.metadata.periodEnd) : null;
  if (explicit && !Number.isNaN(explicit.getTime()) && explicit.getTime() > Date.now() - DAY) {
    return explicit.toISOString();
  }
  const current = existing?.membershipExpiresAt ? new Date(existing.membershipExpiresAt).getTime() : 0;
  const start = Math.max(Date.now(), Number.isFinite(current) ? current : 0);
  return addMonthsIso(start, 1);
}

/**
 * Grants or extends a paid community membership. Idempotent per order id; monthly renewals extend
 * from the later of "now" and the current expiry, so a late webhook never shortens access.
 */
async function grantCommunityMembership(order: OrderRow): Promise<void> {
  if (!order.target_id) throw new Error(`Community membership order ${order.id} has no community`);
  const interval = order.metadata?.interval === 'month' ? 'month' : 'once';
  const renewal = order.metadata?.renewal === true;

  // A one-time membership replaces any lapsed monthly subscription so it stops charging.
  if (interval === 'once' && !renewal) {
    await disableStaleCommunitySubscription(order.target_id, order.buyer_id);
  }

  const { data: subscription, error: subscriptionError } = await supabaseAdmin()
    .from('community_subscriptions')
    .select('provider_subscription_id, status, current_period_end')
    .eq('community_id', order.target_id)
    .eq('member_id', order.buyer_id)
    .maybeSingle();
  if (subscriptionError) throw subscriptionError;

  const fs = firestoreAdmin();
  const communityRef = fs.doc(`communities/${order.target_id}`);
  const memberRef = fs.doc(`communities/${order.target_id}/members/${order.buyer_id}`);
  const now = new Date().toISOString();

  await fs.runTransaction(async tx => {
    const [memberSnap, communitySnap] = await Promise.all([tx.get(memberRef), tx.get(communityRef)]);
    if (!communitySnap.exists) throw new Error('Community no longer exists');

    const existing = memberSnap.exists ? memberSnap.data() : null;
    if (existing && (existing.lastOrderId === order.id || existing.orderId === order.id)) return;
    if (existing && interval === 'once' && membershipIsActive(existing)) return;

    const base: Record<string, unknown> = {
      userId: order.buyer_id,
      role: existing?.role ?? 'member',
      joinedAt: existing?.joinedAt ?? now,
      paid: true,
      paymentInterval: interval,
      feeCurrency: order.currency.toLowerCase(),
      feeAmount: order.total_cents / 100,
      membershipStartedAt: existing?.membershipStartedAt ?? now,
      subscriptionStatus: interval === 'month' ? 'active' : 'paid',
      lastOrderId: order.id,
      orderId: order.id,
    };

    if (interval === 'month') {
      const expiry = nextMembershipExpiry(order, existing);
      Object.assign(
        base,
        membershipExpiryFields(expiry, addDaysIso(expiry, membershipGraceDays())),
      );
      base.providerSubscriptionId =
        subscription?.provider_subscription_id ?? existing?.providerSubscriptionId ?? null;
    } else {
      Object.assign(base, membershipExpiryFields(null, null));
      base.providerSubscriptionId = null;
    }
    // A new paid period starts a fresh reminder cycle.
    base.renewalReminder = null;
    base.renewalCancelledAt = null;

    if (!memberSnap.exists) {
      tx.set(memberRef, base);
      tx.update(communityRef, { memberCount: FieldValue.increment(1) });
    } else {
      tx.set(memberRef, { ...existing, ...base }, { merge: true });
    }
  });
}

/**
 * Grants or extends Kith Premium. Idempotent per order id; renewals extend from the later of "now"
 * and the current expiry, so a late webhook never shortens access.
 */
async function grantPlatformSubscription(order: OrderRow): Promise<void> {
  const interval = order.metadata?.interval === 'year' ? 'year' : 'month';
  const planId =
    typeof order.metadata?.planId === 'string'
      ? order.metadata.planId
      : interval === 'year'
        ? 'yearly_ngn'
        : 'monthly_ngn';
  const explicit =
    typeof order.metadata?.periodEnd === 'string' ? new Date(order.metadata.periodEnd) : null;
  // `subscription.create` often arrives before the first invoice. Its next payment date is the
  // authoritative end of the initial period when the order metadata does not carry one.
  let periodEnd = explicit;
  if (!periodEnd) {
    const { data: subRow } = await supabaseAdmin()
      .from('platform_subscriptions')
      .select('current_period_end')
      .eq('buyer_id', order.buyer_id)
      .maybeSingle();
    if (subRow?.current_period_end) periodEnd = new Date(String(subRow.current_period_end));
  }

  const fs = firestoreAdmin();
  const ref = fs.doc(`users/${order.buyer_id}`);
  await fs.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error('Premium buyer account no longer exists');
    const existing = snap.data() ?? {};
    if (existing.premiumLastOrderId === order.id) return;

    const existingUntil = existing.premiumUntil ? Date.parse(existing.premiumUntil) : 0;
    const start = Math.max(Date.now(), Number.isFinite(existingUntil) ? existingUntil : 0);

    let until: string;
    if (periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > Math.max(start, Date.now() - DAY)) {
      until = periodEnd.toISOString();
    } else {
      until = addMonthsIso(start, interval === 'year' ? 12 : 1);
    }
    const untilMs = Date.parse(until);

    tx.set(
      ref,
      {
        isPremium: true,
        premiumUntil: until,
        premiumUntilMs: Number.isFinite(untilMs) ? untilMs : null,
        premiumPlan: planId,
        premiumInterval: interval,
        premiumStatus: 'active',
        premiumStartedAt:
          typeof existing.premiumStartedAt === 'string' && existing.premiumStartedAt
            ? existing.premiumStartedAt
            : new Date().toISOString(),
        premiumRenewalCancelledAt: null,
        premiumLastOrderId: order.id,
      },
      { merge: true },
    );
  });
}

/** Applies a boost to the event. Stacks on an active boost of the same placement. Keyed by order id. */
async function grantBoost(order: OrderRow): Promise<void> {
  const tier = BOOST_TIERS[order.metadata?.tierId as BoostTierId];
  if (!tier || !order.target_id) throw new Error(`Unknown boost tier on order ${order.id}`);

  const fs = firestoreAdmin();
  const eventRef = fs.doc(`events/${order.target_id}`);
  const boostRef = fs.doc(`boosts/${order.id}`);

  await fs.runTransaction(async tx => {
    if ((await tx.get(boostRef)).exists) return;
    const event = (await tx.get(eventRef)).data();
    if (!event) throw new Error('Event no longer exists');

    const current = event.promotion;
    const stackFrom =
      current?.status === 'active' && current.placement === tier.placement && new Date(current.endsAt).getTime() > Date.now()
        ? new Date(current.endsAt).getTime()
        : Date.now();
    const next = {
      status: 'active',
      placement: tier.placement,
      tier: order.metadata?.tierId,
      orderId: order.id,
      uid: order.buyer_id,
      startsAt: new Date().toISOString(),
      endsAt: new Date(stackFrom + tier.days * DAY).toISOString(),
    };
    tx.update(eventRef, { promotion: next });
    tx.set(boostRef, {
      eventId: order.target_id,
      uid: order.buyer_id,
      tierId: order.metadata?.tierId,
      amount: order.total_cents,
      orderId: order.id,
      startsAt: next.startsAt,
      expiresAt: next.endsAt,
      createdAt: new Date().toISOString(),
    });
  });
}

async function insertOrder(row: Record<string, unknown>): Promise<void> {
  const { error } = await supabaseAdmin().from('orders').insert(row);
  if (error) throw error;
}

async function insertOrderItems(orderId: string, lines: Array<Record<string, unknown>>): Promise<void> {
  if (lines.length === 0) return;
  const { error } = await supabaseAdmin()
    .from('order_items')
    .insert(lines.map(l => ({ order_id: orderId, ...l })));
  if (error) throw error;
}

/**
 * The signed-in creator's platform balance: what they can withdraw now, what is still on hold, and
 * their recent sales and withdrawals. Amounts are in minor units.
 */
export async function getCreatorBalance(authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  try {
    const db = supabaseAdmin();
    const [balanceRes, payoutRes, earningRes, accountRes] = await Promise.all([
      db.rpc('creator_balance_for', { p_creator: uid }),
      db
        .from('creator_payouts')
        .select('id, amount_cents, currency, status, failure_reason, created_at, paid_at')
        .eq('creator_id', uid)
        .order('created_at', { ascending: false })
        .limit(20),
      db
        .from('creator_ledger')
        .select('id, amount_cents, currency, created_at, available_at, order_id')
        .eq('creator_id', uid)
        .eq('kind', 'sale')
        .order('created_at', { ascending: false })
        .limit(20),
      db
        .from('creator_accounts')
        .select('provider, bank_code, account_name, account_last4, payouts_enabled, transfer_recipient_code')
        .eq('user_id', uid)
        .maybeSingle(),
    ]);
    if (balanceRes.error) throw balanceRes.error;
    if (payoutRes.error) throw payoutRes.error;
    if (earningRes.error) throw earningRes.error;
    if (accountRes.error) throw accountRes.error;

    // Naira is the payout currency. USD balances from the legacy Stripe adapter stay visible but
    // are not withdrawable through this deployment.
    const payoutsPaused = PAYOUTS_COMING_SOON;
    const balances = (balanceRes.data ?? []).map((r: any) => ({
      currency: String(r.currency),
      // A refund covered by still-clearing sales can make the raw available figure negative. Show
      // zero rather than a negative wallet; the payout RPC still enforces the true balance.
      availableCents: Math.max(0, Number(r.available_cents ?? 0)),
      pendingCents: Math.max(0, Number(r.pending_cents ?? 0)),
      lifetimeCents: Number(r.lifetime_cents ?? 0),
      withdrawable: !payoutsPaused && String(r.currency).toUpperCase() === 'NGN',
    }));
    // Naira led every Paystack sale, so it headlines the balance. USD covers older Stripe sales.
    const headlineCurrency = pickHeadlineCurrency(
      balances.map((b: { currency: string }) => b.currency),
    );
    const row = balances.find((b: { currency: string }) => b.currency === headlineCurrency);

    // "Recent sales" used to be an amount and the word "Sale". Join the ledger rows with the order,
    // the buyer and what was bought so a creator can tell a product sale from a membership renewal.
    const ledgerRows = (earningRes.data ?? []) as Array<Record<string, any>>;
    const orderIds = [...new Set(ledgerRows.map((r: any) => r.order_id).filter(Boolean))];
    const orderMap = new Map<string, any>();
    const buyerMap = new Map<string, any>();
    const productMap = new Map<string, any>();

    if (orderIds.length > 0) {
      const { data: orders, error: ordersError } = await db
        .from('orders')
        .select(
          'id, buyer_id, seller_id, status, currency, total_cents, fee_cents, seller_cents, kind, target_id, provider, provider_transaction_id, metadata, paid_at, created_at',
        )
        .in('id', orderIds);
      if (ordersError) throw ordersError;
      for (const order of orders ?? []) orderMap.set(order.id, order);

      const buyerIds = [...new Set((orders ?? []).map((o: any) => o.buyer_id).filter(Boolean))];
      if (buyerIds.length > 0) {
        const { data: buyers, error: buyersError } = await db
          .from('users')
          .select('id, username, display_name, photo_url')
          .in('id', buyerIds);
        if (buyersError) throw buyersError;
        for (const buyer of buyers ?? []) buyerMap.set(buyer.id, buyer);
      }

      const productIds = [
        ...new Set(
          (orders ?? [])
            .filter((o: any) => o.kind === 'product' && o.target_id)
            .map((o: any) => o.target_id),
        ),
      ];
      if (productIds.length > 0) {
        const { data: products, error: productsError } = await db
          .from('products')
          .select('id, title')
          .in('id', productIds);
        if (productsError) throw productsError;
        for (const product of products ?? []) productMap.set(product.id, product);
      }
    }

    const titleCache = new Map<string, string>();
    const targetTitle = async (order: any): Promise<string> => {
      if (!order) return 'Sale';
      if (order.kind === 'product') {
        return productMap.get(order.target_id)?.title ?? 'Product';
      }
      if (order.kind === 'community_membership') {
        const key = `c:${order.target_id}`;
        if (!titleCache.has(key)) {
          const snap = await firestoreAdmin().doc(`communities/${order.target_id}`).get().catch(() => null);
          titleCache.set(key, String(snap?.exists ? snap.data()?.name ?? 'Community' : 'Community'));
        }
        return `${titleCache.get(key)} membership`;
      }
      if (order.kind === 'event_ticket' || order.kind === 'event_boost') {
        const key = `e:${order.target_id}`;
        if (!titleCache.has(key)) {
          const snap = await firestoreAdmin().doc(`events/${order.target_id}`).get().catch(() => null);
          titleCache.set(key, String(snap?.exists ? snap.data()?.title ?? 'Event' : 'Event'));
        }
        return titleCache.get(key)!;
      }
      if (order.kind === 'product_boost') return 'Product promotion';
      return 'Sale';
    };

    const earnings = await Promise.all(
      ledgerRows.map(async earning => {
        const order = earning.order_id ? orderMap.get(earning.order_id) : null;
        const buyer = order?.buyer_id ? buyerMap.get(order.buyer_id) : null;
        return {
          ...earning,
          orderId: order?.id ?? earning.order_id ?? null,
          orderKind: order?.kind ?? null,
          description: await targetTitle(order),
          buyerName: buyer?.display_name ?? buyer?.username ?? null,
          buyerUsername: buyer?.username ?? null,
          buyerPhotoUrl: buyer?.photo_url ?? null,
          grossCents: order?.total_cents ?? null,
          feeCents: order?.fee_cents ?? null,
          netCents: order?.seller_cents ?? Number(earning.amount_cents ?? 0),
          paymentStatus: order?.status ?? null,
          provider: order?.provider ?? null,
          providerTransactionId: order?.provider_transaction_id ?? null,
          paidAt: order?.paid_at ?? null,
        };
      }),
    );

    return {
      status: 200,
      body: {
        // NGN when the creator has naira earnings, otherwise USD or the first available currency.
        currency: headlineCurrency,
        availableCents: row?.availableCents ?? 0,
        pendingCents: row?.pendingCents ?? 0,
        lifetimeCents: row?.lifetimeCents ?? 0,
        balances,
        withdrawableCurrencies: PAYOUTS_COMING_SOON ? [] : ['NGN'],
        payoutsComingSoon: PAYOUTS_COMING_SOON,
        holdDays: payoutHoldDays(),
        minWithdrawalCents: MIN_WITHDRAWAL_CENTS.NGN,
        payoutAccount: accountRes.data
          ? {
              provider: accountRes.data.provider,
              bankCode: accountRes.data.bank_code,
              accountName: accountRes.data.account_name,
              accountLast4: accountRes.data.account_last4,
              payoutsEnabled: !!accountRes.data.payouts_enabled,
              ready: accountRes.data.provider === 'paystack' && !!accountRes.data.transfer_recipient_code,
            }
          : null,
        payouts: payoutRes.data ?? [],
        earnings,
      },
    };
  } catch (e) {
    if (isMissingRpc(e)) return fail(503, 'Creator balances are not set up yet. Apply the latest database migration.');
    return failure(e);
  }
}

/**
 * Withdraws from the creator's Kith balance to their Paystack bank account. The balance is reserved
 * in Postgres before the transfer, so two requests can't spend the same funds. A transfer that
 * Paystack accepts but has not completed yet stays `pending` and is settled by the transfer webhook.
 */
export async function requestWithdrawal(body: any, authorization?: string): Promise<PaymentResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');
  if (!caller.emailVerified) return fail(403, 'Verify your email address before requesting a payout');
  const uid = caller.uid;
  if (PAYOUTS_COMING_SOON) return fail(503, PAYOUTS_COMING_SOON_MESSAGE);

  const currency = (typeof body?.currency === 'string' ? body.currency.toUpperCase() : 'NGN') as 'NGN' | 'USD';
  if (currency !== 'NGN') return fail(400, 'Payouts are available in naira only right now');

  const amountCents = Number(body?.amountCents);
  if (!Number.isInteger(amountCents) || amountCents <= 0) return fail(400, 'Enter a valid amount');
  const minimum = MIN_WITHDRAWAL_CENTS[currency];
  if (amountCents < minimum) {
    return fail(400, `The minimum withdrawal is ${moneyLabel(minimum, currency)}`);
  }

  const db = supabaseAdmin();
  try {
    const { data: account, error: accountError } = await db
      .from('creator_accounts')
      .select('provider, payouts_enabled, transfer_recipient_code')
      .eq('user_id', uid)
      .maybeSingle();
    if (accountError) throw accountError;
    if (!account || account.provider !== 'paystack' || !account.payouts_enabled) {
      throw new CheckoutError(400, 'Add your bank details before withdrawing');
    }
    if (!account.transfer_recipient_code) {
      throw new CheckoutError(400, 'Re-enter your bank details to finish payout setup');
    }

    const { data: balances, error: balanceError } = await db.rpc('creator_balance_for', { p_creator: uid });
    if (balanceError) throw balanceError;
    const available = Number((balances ?? []).find((r: any) => r.currency === currency)?.available_cents ?? 0);
    if (available < amountCents) {
      throw new CheckoutError(400, `You can withdraw up to ${moneyLabel(Math.max(available, 0), currency)} right now`);
    }

    const { data: payoutId, error: reserveError } = await db.rpc('request_creator_payout', {
      p_creator: uid,
      p_amount_cents: amountCents,
      p_currency: currency,
    });
    if (reserveError) {
      if (/insufficient balance/i.test(reserveError.message)) {
        throw new CheckoutError(400, 'That amount is more than your available balance');
      }
      throw reserveError;
    }

    let transfer: paystack.PaystackTransfer;
    try {
      transfer = await paystack.initiateTransfer({
        recipientCode: account.transfer_recipient_code,
        amountMinor: amountCents,
        reference: String(payoutId),
        reason: 'Kith creator payout',
      });
    } catch (e) {
      // The transfer never happened, so release the reserved balance.
      const reason = e instanceof Error ? e.message : 'Transfer failed';
      const { error: settleError } = await db.rpc('settle_creator_payout', {
        p_payout_id: payoutId,
        p_status: 'failed',
        p_failure_reason: reason,
      });
      if (settleError) console.error('Could not release failed payout', payoutId, settleError);
      try {
        await notifyPayoutUpdate({
          payoutId: String(payoutId),
          status: 'failed',
          creatorId: uid,
          amountCents,
          currency,
          failureReason: reason,
        });
      } catch (emailError) {
        console.warn('Payout failure email skipped:', emailError);
      }
      throw e;
    }

    const providerStatus = String(transfer.status ?? '').toLowerCase();
    if (providerStatus === 'failed' || providerStatus === 'reversed') {
      const reason = 'Paystack could not complete the transfer';
      const { error: settleError } = await db.rpc('settle_creator_payout', {
        p_payout_id: payoutId,
        p_status: 'failed',
        p_failure_reason: reason,
      });
      if (settleError) console.error('Could not release failed payout', payoutId, settleError);
      try {
        await notifyPayoutUpdate({
          payoutId: String(payoutId),
          status: 'failed',
          creatorId: uid,
          amountCents,
          currency,
          failureReason: reason,
        });
      } catch (emailError) {
        console.warn('Payout failure email skipped:', emailError);
      }
      throw new CheckoutError(502, 'Paystack could not complete the transfer. Try again in a moment.');
    }

    if (providerStatus === 'success') {
      // The money moved. If this write fails, the transfer webhook settles it later; never reverse
      // the balance here, or the seller would be credited twice.
      const { error: settleError } = await db.rpc('settle_creator_payout', {
        p_payout_id: payoutId,
        p_status: 'paid',
        p_transfer_id: transfer.transfer_code,
      });
      if (settleError) console.error('Could not settle payout', payoutId, settleError);
      try {
        await notifyPayoutUpdate({
          payoutId: String(payoutId),
          status: 'paid',
          creatorId: uid,
          amountCents,
          currency,
        });
      } catch (emailError) {
        console.warn('Payout paid email skipped:', emailError);
      }
      return {
        status: 200,
        body: { payoutId, status: 'paid', amountCents, currency },
      };
    }

    // Pending or awaiting OTP approval: keep the reserved balance and let the webhook finish it.
    const { error: referenceError } = await db
      .from('creator_payouts')
      .update({ provider_transfer_id: transfer.transfer_code })
      .eq('id', payoutId);
    if (referenceError) console.error('Could not store transfer reference', payoutId, referenceError);

    try {
      await notifyPayoutUpdate({
        payoutId: String(payoutId),
        status: 'pending',
        creatorId: uid,
        amountCents,
        currency,
      });
    } catch (emailError) {
      console.warn('Payout pending email skipped:', emailError);
    }

    return {
      status: 202,
      body: {
        payoutId,
        status: providerStatus === 'otp' ? 'awaiting_approval' : 'pending',
        amountCents,
        currency,
        message:
          providerStatus === 'otp'
            ? 'Paystack needs to approve this transfer. It will arrive once approved.'
            : 'Your transfer is on its way. It usually arrives within a few minutes.',
      },
    };
  } catch (e) {
    if (isMissingRpc(e)) return fail(503, 'Payouts are not set up yet. Apply the latest database migration.');
    return failure(e);
  }
}

/**
 * Saves the creator's Nigerian bank account. Creates a Paystack subaccount (kept for future split
 * payments) and a transfer recipient (used to withdraw), then stores only the account name and last
 * four digits. Re-submitting is allowed and replaces the destination.
 */
export async function createPayoutAccount(body: any, authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');
  if (PAYOUTS_COMING_SOON) return fail(503, PAYOUTS_COMING_SOON_MESSAGE);
  const bankCode = typeof body?.bankCode === 'string' ? body.bankCode.trim() : '';
  const accountNumber = typeof body?.accountNumber === 'string' ? body.accountNumber.trim() : '';
  if (!/^\d{2,10}$/.test(bankCode) || !/^\d{10}$/.test(accountNumber)) {
    return fail(400, 'Enter a valid bank and 10-digit account number');
  }

  const db = supabaseAdmin();
  try {
    const { data: existing, error: existingError } = await db
      .from('creator_accounts')
      .select('provider, provider_account_id, transfer_recipient_code')
      .eq('user_id', uid)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing && existing.provider !== 'paystack') {
      return fail(409, 'Your payout account uses a different provider. Contact support to change it.');
    }

    const { data: user, error: userError } = await db
      .from('users')
      .select('display_name, username')
      .eq('id', uid)
      .maybeSingle();
    if (userError) throw userError;

    const resolved = await paystack.resolveBankAccount(accountNumber, bankCode);
    const businessName = user?.display_name || user?.username || resolved.account_name;

    let providerAccountId = existing?.provider_account_id ?? null;
    if (!providerAccountId) {
      const subaccount = await paystack.createSubaccount({
        businessName,
        bankCode,
        accountNumber,
        percentageCharge: platformFeeBps() / 100,
      });
      providerAccountId = subaccount.subaccount_code;
    }

    const recipient = await paystack.createTransferRecipient({
      name: resolved.account_name || businessName,
      accountNumber,
      bankCode,
      description: `Kith creator payout · ${uid.slice(0, 12)}`,
    });

    const row = {
      user_id: uid,
      provider: 'paystack',
      provider_account_id: providerAccountId,
      country: 'NG',
      bank_code: bankCode,
      account_name: resolved.account_name,
      account_last4: accountNumber.slice(-4),
      transfer_recipient_code: recipient.recipient_code,
      details_submitted: true,
      charges_enabled: true,
      payouts_enabled: true,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await db
      .from('creator_accounts')
      .upsert(row, { onConflict: 'user_id' })
      .select('bank_code, account_name, account_last4, provider, payouts_enabled, transfer_recipient_code')
      .single();
    if (error) throw error;
    try {
      await sendPayoutAccountChangedEmail(uid, {
        accountName: resolved.account_name,
        accountLast4: accountNumber.slice(-4),
      });
    } catch (emailError) {
      console.warn('Payout account security email skipped:', emailError);
    }
    return { status: 200, body: { payoutAccount: toPayoutSummary(data) } };
  } catch (e) {
    if (isMissingColumn(e)) return fail(503, 'Payout setup is not ready yet. Apply the latest database migration.');
    return failure(e);
  }
}

function moneyLabel(minor: number, currency: string): string {
  const amount = (Number.isFinite(minor) ? minor : 0) / 100;
  const digits = Number.isInteger(amount) ? 0 : 2;
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(digits)}`;
  }
}

function toPayoutSummary(row: {
  bank_code: string | null;
  account_name: string | null;
  account_last4: string | null;
  provider?: string;
  payouts_enabled?: boolean;
  transfer_recipient_code?: string | null;
}) {
  return {
    bankCode: row.bank_code,
    accountName: row.account_name,
    accountLast4: row.account_last4,
    provider: row.provider ?? 'paystack',
    payoutsEnabled: row.payouts_enabled ?? true,
    ready: !!(row.transfer_recipient_code ?? row.account_last4),
  };
}


/**
 * Splits a buyer-facing refund across the creator's share. The platform keeps its fee, so a partial
 * refund debits the creator proportionally. A refund of everything still remaining uses the exact
 * remaining creator share, which avoids rounding drift on the last instalment.
 */
export function refundCreatorDebit(
  creatorAmountCents: number,
  unitPriceCents: number,
  amountCents: number,
  remainingCents: number,
): number {
  if (creatorAmountCents <= 0 || unitPriceCents <= 0 || amountCents <= 0) return 0;
  if (amountCents >= remainingCents) return creatorAmountCents;
  return Math.min(creatorAmountCents, Math.floor((creatorAmountCents * amountCents) / unitPriceCents));
}

const REFUND_REASONS = new Set([
  'damaged',
  'not_as_described',
  'not_received',
  'duplicate',
  'changed_mind',
  'other',
]);

/**
 * Refunds one item, or every item in an order when the signed-in creator owns all of them. The
 * creator share is reserved and debited atomically before Paystack is called; a provider failure
 * releases it. Partial refunds are supported per item.
 */
export async function createRefund(body: any, authorization?: string): Promise<PaymentResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  const orderId = typeof body?.orderId === 'string' ? body.orderId : '';
  const orderItemId = typeof body?.orderItemId === 'string' ? body.orderItemId : null;
  if (!UUID_RE.test(orderId)) return fail(400, 'Choose an order to refund');
  if (orderItemId && !UUID_RE.test(orderItemId)) return fail(400, 'Choose an item to refund');

  const reason = REFUND_REASONS.has(body?.reason) ? String(body.reason) : 'other';
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 400) : '';
  const requested =
    body?.amountCents === undefined || body?.amountCents === null ? null : Number(body.amountCents);
  if (requested !== null && (!Number.isInteger(requested) || requested <= 0)) {
    return fail(400, 'Enter a valid refund amount');
  }
  if (!orderItemId && requested !== null) {
    return fail(400, 'Choose an item to refund a partial amount');
  }

  try {
    const db = supabaseAdmin();
    const { data: order, error: orderError } = await db
      .from('orders')
      .select('id, buyer_id, status, currency, total_cents, provider, provider_transaction_id')
      .eq('id', orderId)
      .maybeSingle();
    if (orderError) throw orderError;
    if (!order) return fail(404, 'Order not found');
    if (order.provider !== 'paystack') {
      return fail(400, 'Refunds are available for Paystack payments only right now');
    }
    if (order.status !== 'paid' && order.status !== 'partially_refunded') {
      return fail(400, 'Only paid orders can be refunded');
    }

    let itemQuery = db
      .from('order_items')
      .select('id, order_id, product_id, creator_id, unit_price_cents, platform_fee_cents, creator_amount_cents, currency')
      .eq('order_id', orderId);
    if (orderItemId) itemQuery = itemQuery.eq('id', orderItemId);
    const { data: items, error: itemsError } = await itemQuery;
    if (itemsError) throw itemsError;
    if (!items || items.length === 0) return fail(404, 'Order item not found');

    // A full-order refund is only allowed when the creator owns every line. Otherwise the caller
    // must pick the item they actually sold.
    if (!orderItemId && items.some(item => item.creator_id !== uid)) {
      return fail(403, 'This order includes items from another creator. Refund your item instead.');
    }
    if (orderItemId && items[0].creator_id !== uid) {
      return fail(403, 'You can only refund your own sales');
    }

    const refunds: Array<{
      id: string;
      orderItemId: string;
      amountCents: number;
      creatorAmountCents: number;
      status: string;
      providerRefundId: string | null;
      productId: string;
    }> = [];

    for (const item of items) {
      const { data: previous, error: previousError } = await db
        .from('order_refunds')
        .select('amount_cents, creator_amount_cents, status')
        .eq('order_item_id', item.id)
        .in('status', ['pending', 'succeeded']);
      if (previousError) throw previousError;

      const refunded = (previous ?? []).reduce((sum, row) => sum + Number(row.amount_cents ?? 0), 0);
      const creatorRefunded = (previous ?? []).reduce(
        (sum, row) => sum + Number(row.creator_amount_cents ?? 0),
        0,
      );
      const remaining = item.unit_price_cents - refunded;
      if (remaining <= 0) {
        if (orderItemId) return fail(400, 'This item has already been fully refunded');
        continue;
      }

      const amount = requested === null ? remaining : requested;
      if (amount > remaining) {
        return fail(400, `You can refund up to ${moneyLabel(remaining, order.currency)} on this item`);
      }
      const creatorRemaining = Math.max(0, item.creator_amount_cents - creatorRefunded);
      const creatorDebit = refundCreatorDebit(
        creatorRemaining,
        item.unit_price_cents,
        amount,
        remaining,
      );

      const { data: refundId, error: reserveError } = await db.rpc('request_creator_refund', {
        p_creator: uid,
        p_order: orderId,
        p_item: item.id,
        p_amount_cents: amount,
        p_creator_amount_cents: creatorDebit,
        p_reason: reason,
        p_note: note,
      });
      if (reserveError) {
        if (/insufficient available balance/i.test(reserveError.message)) {
          throw new CheckoutError(
            400,
            'Your available balance cannot cover this refund yet. Refund again once your earnings clear.',
          );
        }
        if (/already been fully refunded/i.test(reserveError.message)) {
          throw new CheckoutError(400, 'This item has already been fully refunded');
        }
        throw reserveError;
      }

      let providerRefund: paystack.PaystackRefund;
      try {
        providerRefund = await paystack.refundTransaction({
          transaction: order.provider_transaction_id || order.id,
          amountMinor: amount,
          merchantNote: `Kith refund · ${reason}`,
          customerNote: note || undefined,
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Paystack could not process the refund';
        await db.rpc('fail_creator_refund', { p_refund_id: refundId, p_reason: message });
        try {
          await notifyRefundUpdate({ refundId: String(refundId), status: 'failed' });
        } catch (emailError) {
          console.warn('Refund failure email skipped:', emailError);
        }
        throw e;
      }

      const providerStatus = String(providerRefund?.status ?? '').toLowerCase();
      const providerRefundId =
        providerRefund?.id !== undefined && providerRefund?.id !== null
          ? String(providerRefund.id)
          : null;

      if (providerStatus === 'failed' || providerStatus === 'reversed') {
        await db.rpc('fail_creator_refund', {
          p_refund_id: refundId,
          p_reason: 'Paystack rejected the refund',
        });
        try {
          await notifyRefundUpdate({ refundId: String(refundId), status: 'failed' });
        } catch (emailError) {
          console.warn('Refund failure email skipped:', emailError);
        }
        throw new CheckoutError(502, 'Paystack could not process the refund. Try again in a moment.');
      }

      // Accepted refunds are settled immediately so the buyer's access and the order status update.
      // A later `refund.failed` webhook reverses the ledger entry if Paystack cannot complete it.
      const { error: settleError } = await db.rpc('settle_creator_refund', {
        p_refund_id: refundId,
        p_provider_refund_id: providerRefundId,
      });
      if (settleError) throw settleError;

      try {
        await notifyRefundUpdate({ refundId: String(refundId), status: 'completed' });
      } catch (emailError) {
        console.warn('Refund completion email skipped:', emailError);
      }

      refunds.push({
        id: String(refundId),
        orderItemId: item.id,
        amountCents: amount,
        creatorAmountCents: creatorDebit,
        status: 'succeeded',
        providerRefundId,
        productId: item.product_id,
      });
    }

    const { data: updatedOrder } = await db.from('orders').select('status').eq('id', orderId).maybeSingle();
    return {
      status: 200,
      body: {
        refunds,
        refundedCents: refunds.reduce((sum, r) => sum + r.amountCents, 0),
        orderStatus: updatedOrder?.status ?? order.status,
      },
    };
  } catch (e) {
    return failure(e);
  }
}

/**
 * Internal hooks for unit tests. Server-only: importing this module gives access to order
 * fulfilment, so it must never be bundled into the browser app.
 */
export const __testing = {
  fulfilOrder,
  grantOrder,
  priceTarget,
  parseCommunityFee,
  payoutHoldDays,
  refundCreatorDebit,
  resolvePremiumPlanId,
  premiumPlanOptions,
};
