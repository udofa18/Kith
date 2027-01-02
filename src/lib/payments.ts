import { auth } from '../firebase';

export interface Bank {
  name: string;
  code: string;
}

export type PaymentProviderId = 'stripe' | 'paystack' | 'bachs';
export type CheckoutCurrency = 'NGN' | 'USD';

export interface CheckoutProvider {
  id: PaymentProviderId;
  label: string;
  currencies: CheckoutCurrency[];
  enabled: boolean;
}

export interface ComingSoonProvider {
  id: PaymentProviderId;
  label: string;
}

export interface CheckoutOptions {
  kind: CheckoutKind;
  targetId: string;
  title: string;
  /** Authoritative amount in minor units (kobo for NGN, cents for USD). */
  amountMinor: number;
  /** Seller's list amount before the platform fee, for a price breakdown. */
  listAmountMinor?: number;
  /** Platform fee in minor units, for display only. */
  feeMinor?: number;
  /** Who absorbs the platform fee. */
  feePayer?: 'seller' | 'buyer';
  currency: CheckoutCurrency;
  free: boolean;
  /** The server's configured default. May not be able to charge this currency. */
  provider: PaymentProviderId;
  /** Providers that can charge this currency right now. */
  providers: CheckoutProvider[];
  /** Implemented providers that are intentionally paused and shown as "coming soon". */
  comingSoonProviders: ComingSoonProvider[];
  /** Kept for compatibility; sellers no longer need a payout account to sell. */
  sellerReady: boolean;
}

const ORDER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when a URL value looks like an internal order id. Paystack also returns `reference`. */
export function isOrderId(value: string | null | undefined): value is string {
  return typeof value === 'string' && ORDER_ID_RE.test(value);
}

export interface CheckoutResult {
  free?: boolean;
  orderId: string;
  authorizationUrl?: string;
  provider?: PaymentProviderId;
  currency?: CheckoutCurrency;
  amountMinor?: number;
  /** Embedded Bachs checkout (Elements) fields. `clientSecret` is only used in memory. */
  checkoutId?: string;
  clientSecret?: string;
  checkoutOrigin?: string;
  expiresAt?: string | null;
  returnPath?: string;
  /** Send Love guest receipt key (also lets the checkout page resume a guest session). */
  loveToken?: string;
}

/**
 * Where the browser should go after `startCheckout`/`beginCheckout`:
 * - hosted providers (Paystack / Stripe) return their `authorizationUrl`;
 * - embedded Bachs returns Kith's own `/checkout/:orderId` page (never a provider URL).
 */
export function checkoutUrlFor(result: CheckoutResult): string | null {
  if (result.authorizationUrl) return result.authorizationUrl;
  if (result.provider === 'bachs' || result.checkoutId) {
    const query = result.loveToken ? `?token=${encodeURIComponent(result.loveToken)}` : '';
    return `/checkout/${encodeURIComponent(result.orderId)}${query}`;
  }
  return null;
}

export interface OrderStatus {
  orderId: string;
  kind: CheckoutKind;
  status: 'pending' | 'paid' | 'failed' | 'refunded' | 'partially_refunded';
  paidAt: string | null;
  provider?: PaymentProviderId;
  currency?: CheckoutCurrency;
  amountMinor?: number;
}

export class PaymentError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function request<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
  const user = auth.currentUser;
  const headers: Record<string, string> = {};
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new PaymentError(data.error || 'Something went wrong', res.status);
  return data as T;
}

export async function listBanks(): Promise<Bank[]> {
  const data = await request<{ banks: Bank[] }>('/api/payments/banks');
  return data.banks;
}

export interface PayoutAccount {
  bankCode: string | null;
  bankName?: string | null;
  accountName: string | null;
  accountLast4: string | null;
  provider?: string;
  payoutsEnabled?: boolean;
  payoutDestinationId?: string | null;
  payoutsStatus?: string | null;
  ready?: boolean;
}

export async function savePayoutAccount(bankCode: string, accountNumber: string): Promise<PayoutAccount> {
  const data = await request<{ payoutAccount: PayoutAccount }>('/api/payments/payout-account', {
    method: 'POST',
    body: { bankCode, accountNumber },
  });
  return data.payoutAccount;
}

export type CheckoutKind =
  | 'product'
  | 'event_ticket'
  | 'event_boost'
  | 'product_boost'
  | 'community_membership'
  | 'platform_subscription'
  | 'love_contribution';

/**
 * The server prices the target itself. The browser only sends what is being bought (and a boost
 * tier id), plus an optional provider chosen from `getCheckoutOptions`.
 */
export function startCheckout(
  kind: CheckoutKind,
  targetId: string,
  tierId?: string,
  provider?: PaymentProviderId,
): Promise<CheckoutResult> {
  return request<CheckoutResult>('/api/payments/checkout', {
    method: 'POST',
    body: { kind, targetId, tierId, provider },
  });
}

/**
 * Authoritative currency, amount and provider capabilities for a checkout target. Call this before
 * showing provider choices; never derive the amount or currency from product/event data in the browser.
 */
export function getCheckoutOptions(
  kind: CheckoutKind,
  targetId: string,
  tierId?: string,
): Promise<CheckoutOptions> {
  return request<CheckoutOptions>('/api/payments/checkout-options', {
    method: 'POST',
    body: { kind, targetId, tierId },
  });
}

/**
 * For flows with a single call-to-action (boost tiers, promotions): ask the server what can charge
 * this order and start checkout with the deployment default when it supports the currency, otherwise
 * the only available provider. The server still validates the chosen provider again.
 */
export async function beginCheckout(
  kind: CheckoutKind,
  targetId: string,
  tierId?: string,
): Promise<CheckoutResult> {
  const options = await getCheckoutOptions(kind, targetId, tierId);
  if (options.free) return startCheckout(kind, targetId, tierId);
  const preferred =
    options.providers.find(provider => provider.id === options.provider) ?? options.providers[0];
  if (!preferred) {
    throw new PaymentError(
      `Checkout isn't available in ${options.currency} on this deployment yet.`,
      400,
    );
  }
  return startCheckout(kind, targetId, tierId, preferred.id);
}

export interface ConnectStatus {
  connected: boolean;
  provider?: string;
  country?: string;
  chargesEnabled?: boolean;
  payoutsEnabled?: boolean;
  transfersEnabled?: boolean;
  detailsSubmitted?: boolean;
  requirementsStatus?: 'currently_due' | 'eventually_due' | 'past_due' | null;
  payoutsStatus?: string | null;
  payoutsStatusReason?: string | null;
  requirementsOutstanding?: unknown;
  destinationId?: string | null;
  ready?: boolean;
}

/** Starts (or resumes) Bachs payout onboarding and returns the hosted URL to visit. */
export async function startConnectOnboarding(country: string): Promise<string> {
  const data = await request<{ url: string }>('/api/payments/connect-onboard', { method: 'POST', body: { country } });
  return data.url;
}

export function getConnectStatus(): Promise<ConnectStatus> {
  return request<ConnectStatus>('/api/payments/connect-status');
}

export interface CreatorPayout {
  id: string;
  amount_cents: number;
  fee_cents?: number | null;
  currency: string;
  status: 'pending' | 'paid' | 'failed';
  failure_reason: string | null;
  created_at: string;
  paid_at: string | null;
}

export interface CreatorEarning {
  id: string;
  amount_cents: number;
  currency: string;
  created_at: string;
  available_at: string;
  order_id: string | null;
  /** Descriptive fields joined from the order and buyer. */
  orderId?: string | null;
  orderKind?: string | null;
  description?: string | null;
  buyerName?: string | null;
  buyerUsername?: string | null;
  buyerPhotoUrl?: string | null;
  grossCents?: number | null;
  feeCents?: number | null;
  netCents?: number | null;
  paymentStatus?: string | null;
  provider?: string | null;
  providerTransactionId?: string | null;
  paidAt?: string | null;
}

export interface CurrencyBalance {
  currency: string;
  /** Withdrawable now. */
  availableCents: number;
  /** Still inside the refund hold window. */
  pendingCents: number;
  /** Total credited from sales. */
  lifetimeCents: number;
  /** Only NGN can be withdrawn through Paystack today. */
  withdrawable: boolean;
}

export interface PayoutAccountInfo {
  provider: string;
  bankCode: string | null;
  bankName?: string | null;
  accountName: string | null;
  accountLast4: string | null;
  payoutsEnabled: boolean;
  payoutsStatus?: string | null;
  payoutsStatusReason?: string | null;
  payoutDestinationId?: string | null;
  ready: boolean;
}

export interface BalanceResponse {
  /** Headline currency: NGN when the creator has naira earnings, otherwise USD. */
  currency: string;
  /** Withdrawable now. */
  availableCents: number;
  /** Still inside the refund hold window. */
  pendingCents: number;
  /** Total credited from sales. */
  lifetimeCents: number;
  balances?: CurrencyBalance[];
  withdrawableCurrencies?: string[];
  /** True while payouts are paused. Balances and history stay visible. */
  payoutsComingSoon?: boolean;
  holdDays: number;
  minWithdrawalCents: number;
  /** Bachs payout fee (minor units) deducted from the requested amount for the headline currency. */
  payoutFeeCents?: number;
  payoutAccount?: PayoutAccountInfo | null;
  payouts: CreatorPayout[];
  earnings: CreatorEarning[];
}

/** The signed-in creator's platform balance and recent activity. */
export async function getCreatorBalance(): Promise<BalanceResponse> {
  const data = await request<BalanceResponse>('/api/payments/balance');
  if (!data || typeof data.currency !== 'string' || typeof data.availableCents !== 'number') {
    throw new PaymentError('Your balance is not available right now', 502);
  }
  return data;
}

/** Moves money from the Kith balance to the creator's verified Bachs payout destination. */
export function requestWithdrawal(amountCents: number, currency: CheckoutCurrency = 'NGN'): Promise<{
  payoutId: string;
  status: string;
  amountCents: number;
  currency: string;
  feeCents?: number;
  message?: string;
}> {
  return request<{
    payoutId: string;
    status: string;
    amountCents: number;
    currency: string;
    feeCents?: number;
    message?: string;
  }>('/api/payments/withdraw', { method: 'POST', body: { amountCents, currency } });
}

export type RefundReason =
  | 'damaged'
  | 'not_as_described'
  | 'not_received'
  | 'duplicate'
  | 'changed_mind'
  | 'other';

export interface RefundResult {
  refunds: Array<{
    id: string;
    orderItemId: string;
    amountCents: number;
    creatorAmountCents: number;
    status: string;
    providerRefundId: string | null;
    productId: string;
  }>;
  refundedCents: number;
  orderStatus: OrderStatus['status'];
}

/**
 * Refunds one order item, or the whole order when the creator owns every item.
 * Omit `orderItemId` for a full-order refund and `amountCents` for the remaining amount.
 */
export function requestRefund(input: {
  orderId: string;
  orderItemId?: string;
  amountCents?: number;
  reason?: RefundReason;
  note?: string;
}): Promise<RefundResult> {
  return request<RefundResult>('/api/payments/refund', { method: 'POST', body: input });
}

export function getOrderStatus(orderId: string): Promise<OrderStatus> {
  return request<OrderStatus>(`/api/payments/order?id=${encodeURIComponent(orderId)}`);
}

/** Server-owned view of an embedded Bachs checkout attempt. The client secret never appears in a URL. */
export interface EmbeddedCheckoutSession {
  orderId: string;
  kind: CheckoutKind;
  title: string;
  status: OrderStatus['status'];
  paidAt: string | null;
  provider?: PaymentProviderId;
  currency?: CheckoutCurrency;
  amountMinor?: number;
  returnPath: string;
  checkoutId?: string;
  checkoutOrigin?: string;
  clientSecret?: string;
  sessionStatus?: string | null;
  expiresAt?: string | null;
  reference?: string;
}

export function getCheckoutSession(input: {
  orderId: string;
  checkoutId?: string;
  token?: string;
}): Promise<EmbeddedCheckoutSession> {
  const params = new URLSearchParams({ orderId: input.orderId });
  if (input.checkoutId) params.set('checkoutId', input.checkoutId);
  if (input.token) params.set('token', input.token);
  return request<EmbeddedCheckoutSession>(`/api/payments/checkout-session?${params.toString()}`);
}

/** Creates a fresh embedded attempt for the same pending order after the previous session expired. */
export function restartCheckoutSession(input: {
  orderId: string;
  token?: string;
}): Promise<EmbeddedCheckoutSession> {
  return request<EmbeddedCheckoutSession>('/api/payments/checkout-session', {
    method: 'POST',
    body: input,
  });
}

/**
 * Stops a community's monthly renewal for the signed-in member.
 * `period_end` (default) keeps the access they already paid for; `now` removes it immediately.
 * One-time memberships and free communities return `{ cancelled: false }`.
 */
export function cancelCommunityMembership(
  communityId: string,
  mode: 'period_end' | 'now' = 'period_end',
): Promise<{ cancelled: boolean; mode?: string; accessUntil?: string | null; graceUntil?: string | null }> {
  return request<{ cancelled: boolean; mode?: string; accessUntil?: string | null; graceUntil?: string | null }>(
    '/api/payments/cancel-membership',
    {
      method: 'POST',
      body: { communityId, mode },
    },
  );
}

// ---------------------------------------------------------------------------
// Community memberships: owner reporting and buyer billing
// ---------------------------------------------------------------------------

export type MembershipState = 'active' | 'non-renewing' | 'grace' | 'expired' | 'pending';

export interface PaidMemberRow {
  memberId: string;
  name: string;
  username: string | null;
  photoUrl: string | null;
  status: string;
  state: MembershipState;
  interval: string;
  currency: string;
  amountCents: number;
  periodStart: string | null;
  periodEnd: string | null;
  accessUntil: string | null;
  lastPaidAt: string | null;
  orderId: string | null;
  provider: string;
  providerTransactionId: string | null;
  providerSubscriptionId: string | null;
  feeCents: number | null;
  netCents: number | null;
}

export interface CommunityPaidMembersResponse {
  communityId: string;
  communityName: string;
  summary: {
    totalMembers: number;
    activeCount: number;
    nonRenewingCount: number;
    graceCount: number;
    expiredCount: number;
    attentionCount: number;
    expiringThisWeek: number;
    mrrCents: number;
    currency: string;
  };
  members: PaidMemberRow[];
}

/** Owner/admin only. Server-side because subscription tables are not client-readable. */
export function getCommunityPaidMembers(communityId: string): Promise<CommunityPaidMembersResponse> {
  return request<CommunityPaidMembersResponse>(
    `/api/payments/community/subscriptions?communityId=${encodeURIComponent(communityId)}`,
  );
}

export interface MembershipSummary {
  communityId: string;
  communityName: string;
  status: string;
  state: MembershipState;
  interval: string;
  currency: string;
  amountCents: number;
  currentPeriodEnd: string | null;
  accessUntil: string | null;
  canCancelRenewal: boolean;
  providerSubscriptionId: string | null;
  lastPaidAt: string | null;
  lastOrderId: string | null;
}

export interface MembershipReceipt {
  orderId: string;
  communityId: string;
  communityName: string;
  amountCents: number;
  feeCents: number;
  netCents: number;
  currency: string;
  paidAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  provider: string;
  providerTransactionId: string | null;
  status: string;
}

export interface MyMembershipsResponse {
  memberships: MembershipSummary[];
  receipts: MembershipReceipt[];
}

/** The signed-in member's memberships and every membership payment they have made. */
export function getMyMemberships(): Promise<MyMembershipsResponse> {
  return request<MyMembershipsResponse>('/api/payments/community/billing');
}

// ---------------------------------------------------------------------------
// Kith Premium
// ---------------------------------------------------------------------------

export type PremiumInterval = 'month' | 'year';

export interface PremiumPlanOption {
  id: string;
  label: string;
  currency: CheckoutCurrency;
  amountMinor: number;
  interval: PremiumInterval;
}

export interface PremiumSubscription {
  planId: string;
  status: string;
  state: MembershipState;
  interval: PremiumInterval;
  currency: string;
  amountCents: number;
  currentPeriodEnd: string | null;
  accessUntil: string | null;
  canCancelRenewal: boolean;
  providerSubscriptionId: string | null;
  lastPaidAt: string | null;
  lastOrderId: string | null;
}

export interface PremiumReceipt {
  orderId: string;
  planId: string | null;
  amountCents: number;
  currency: string;
  paidAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  provider: string;
  providerTransactionId: string | null;
  status: string;
}

export interface MyPremiumResponse {
  /** Fixed server-owned plan options. Amounts are authoritative. */
  plans: PremiumPlanOption[];
  premium: PremiumSubscription | null;
  receipts: PremiumReceipt[];
  entitlement: {
    isPremium: boolean;
    premiumUntil: string | null;
    premiumStyle: string | null;
  };
}

/** The signed-in buyer's Kith Premium plan, fixed plan options and payment history. */
export function getMyPremium(): Promise<MyPremiumResponse> {
  return request<MyPremiumResponse>('/api/payments/premium');
}

/** Starts one Premium plan. The server prices `planId`; the browser never sends an amount. */
export async function startPremiumCheckout(planId: string): Promise<CheckoutResult> {
  const result = await beginCheckout('platform_subscription', 'kith-premium', planId);
  return result;
}

/** Stops auto-renewal. `period_end` keeps the paid period; `now` gives it up immediately. */
export function cancelPlatformSubscription(
  mode: 'period_end' | 'now' = 'period_end',
): Promise<{ cancelled: boolean; mode?: string; accessUntil?: string | null; graceUntil?: string | null }> {
  return request<{ cancelled: boolean; mode?: string; accessUntil?: string | null; graceUntil?: string | null }>(
    '/api/payments/cancel-premium',
    {
      method: 'POST',
      body: { mode },
    },
  );
}

export interface Receipt {
  orderId: string;
  kind: string;
  title: string;
  status: string;
  currency: string;
  amountCents: number;
  feeCents: number;
  sellerCents: number;
  paidAt: string | null;
  createdAt: string | null;
  provider: string;
  providerTransactionId: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  buyer: { id: string; name: string; username: string | null };
  seller: { id: string; name: string; username: string | null } | null;
}

/** Buyer or seller only. */
export async function getReceipt(orderId: string): Promise<Receipt> {
  const data = await request<{ receipt: Receipt }>(
    `/api/payments/receipt?orderId=${encodeURIComponent(orderId)}`,
  );
  return data.receipt;
}

/** Opens a short-lived signed download link. Only works for owners and completed purchases. */
export async function downloadProduct(productId: string): Promise<void> {
  const data = await request<{ url: string; fileName: string }>(
    `/api/payments/download?productId=${encodeURIComponent(productId)}`,
  );
  const link = document.createElement('a');
  link.href = data.url;
  link.download = data.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Default currency for new listings. Kith prices in naira; USD remains available per listing. */
export const PAYMENT_CURRENCY: CheckoutCurrency = 'NGN';
export const DEFAULT_CURRENCY = PAYMENT_CURRENCY;

/**
 * Mirrors the server's default `PLATFORM_FEE_BPS` (1000 = 10%). Display only: checkout always uses
 * the amount the server returns. Keep this in step if the deployment changes the fee.
 */
export const PLATFORM_FEE_PERCENT = 10;

/** Platform fee in minor units, matching `computeFee` on the server (round half up). */
export function computePlatformFeeCents(amountMinor: number): number {
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) return 0;
  const basisPoints = Math.round(PLATFORM_FEE_PERCENT * 100);
  // Integer arithmetic mirrors the server's BigInt `computeFee` and avoids float drift.
  return Math.floor((Math.round(amountMinor) * basisPoints + 5_000) / 10_000);
}

/**
 * Converts a major-unit price typed by a seller (dollars/naira) to integer minor units.
 * Parses the decimal text so 19.99 never becomes 1998.9999999999998.
 */
export function toMinorUnits(amount: string | number, currency?: CheckoutCurrency): number {
  const text = typeof amount === 'number' ? String(amount) : amount.trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new PaymentError('Enter a price with up to two decimal places', 400);
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor < 0) {
    throw new PaymentError('Enter a valid price', 400);
  }
  if (currency !== undefined && currency !== 'NGN' && currency !== 'USD') {
    throw new PaymentError('Unsupported currency', 400);
  }
  return minor;
}

export function formatPrice(minor: number, currency?: string | null): string {
  // Never let missing or malformed data crash a page with "Currency code is required".
  const code =
    typeof currency === 'string' && /^[A-Za-z]{3}$/.test(currency.trim())
      ? currency.trim().toUpperCase()
      : PAYMENT_CURRENCY;
  const amount = (Number.isFinite(minor) ? minor : 0) / 100;
  // Whole amounts read cleaner without trailing ".00" — most naira prices are whole.
  const digits = Number.isInteger(amount) ? 0 : 2;
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency: code,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(digits)}`;
  }
}

/** Events store their price in major units (e.g. 5000 = ₦5,000). Returns 'Free' for free events. */
export function formatEventPrice(event: { isPaid?: boolean; price?: number; currency?: string }): string {
  if (!event.isPaid || !(Number(event.price) > 0)) return 'Free';
  return formatPrice(Math.round(Number(event.price) * 100), event.currency === 'USD' ? 'USD' : 'NGN');
}
